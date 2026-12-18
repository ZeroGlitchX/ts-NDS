import { microphoneAdc, type MicrophoneSource } from "./sound.js";
import { crc16 } from "./card.js";
import { merge, type CpuIo } from "./devices.js";
import type { Point } from "./inputState.js";
import type { Width } from "./ipc.js";

// Two calibration points in the user settings record, in raw ADC and LCD units.
function calibration(view: DataView, axis: number) {
    const a = view.getUint16(0x58 + axis * 2, true), b = view.getUint16(0x5e + axis * 2, true);
    const p = view.getUint8(0x5c + axis), q = view.getUint8(0x62 + axis);
    if (a > 4095 || b > 4095 || a === b || p === q || (axis && (p >= 192 || q >= 192))) {
        throw new Error("Invalid touch calibration");
    }
    return (pixel: number) => Math.max(0, Math.min(4095, Math.round(a + (pixel - p) * (b - a) / (q - p))));
}

function defaultSettings() {
    const record = new Uint8Array(256);
    const view = new DataView(record.buffer);
    record[0] = 5;
    for (const [offset, x, y] of [[0x58, 16, 16], [0x5e, 240, 176]]) {
        view.setUint16(offset, 64 + x * 15, true);
        view.setUint16(offset + 2, 128 + y * 20, true);
        record.set([x, y], offset + 4);
    }
    record[0x64] = 1;
    view.setUint16(0x72, crc16(record.subarray(0, 0x70)), true);
    return record;
}

export class Firmware {
    private readonly bytes?: Uint8Array;
    private readonly record: Uint8Array;
    readonly settings: Uint8Array;
    readonly x: (pixel: number) => number;
    readonly y: (pixel: number) => number;

    constructor(image?: Uint8Array) {
        let record: Uint8Array;
        if (image) {
            if (image.length !== 0x40000 && image.length !== 0x80000) {
                throw new Error("Expected a 256 or 512 KiB DS firmware image");
            }
            const bytes = this.bytes = new Uint8Array(image);
            const base = (image[0x20] | image[0x21] << 8) * 8;
            if (base < 0x100 || base > image.length - 512) throw new Error("Invalid firmware settings address");
            const records = [base, base + 256].map(p => bytes.subarray(p, p + 256)).filter(r =>
                crc16(r.subarray(0, 0x70)) === (r[0x72] | r[0x73] << 8));
            if (!records.length) throw new Error("Both firmware settings CRCs are invalid");
            const [a, b] = records;
            record = b && ((b[0x70] - a[0x70]) & 127) === 1 ? b : a;
        } else record = defaultSettings();
        this.record = record;
        this.settings = record.slice(0, 0x70);
        const view = new DataView(this.settings.buffer);
        this.x = calibration(view, 0);
        this.y = calibration(view, 1);
    }

    read(address: number) {
        if (this.bytes) return this.bytes[address & (this.bytes.length - 1)];
        const at = address & 0x3ffff;
        if (at === 0x20) return 0xc0; // 0x3fe00 / 8
        if (at === 0x21) return 0x7f;
        if (at >= 0x3fe00 && (at & 255) < 0x74) return this.record[at & 255];
        return 0xff;
    }

    get capacityCode() { return this.bytes?.length === 0x80000 ? 0x13 : 0x12; }
}

export class Spi {
    private control = 0;
    private response = 0;
    private pending = 0;
    private selected = -1;
    private index = 0;
    private command = 0;
    private address = 0;
    private shift = 0;
    private penEnabled = true;
    pen?: Point;
    microphone?: MicrophoneSource;
    readonly power = new Uint8Array([0x0d, 0, 1, 0]);
    deadline = Infinity;

    constructor(private readonly io: CpuIo, readonly firmware: Firmware) {}
    get penDown() { return this.penEnabled ? this.pen : undefined; }
    get off() { return !!(this.power[0] & 0x40); }

    private deselect() {
        this.selected = -1;
        this.index = this.shift = this.address = 0;
    }

    private touch(value: number, tick: number) {
        const response = this.shift >>> 8;
        this.shift = (this.shift << 8) & 0xffff;
        if (value & 128) {
            const channel = (value >>> 4) & 7;
            const pen = this.pen;
            let sample = 0;
            if (channel === 5) sample = pen ? this.firmware.x(pen.x) : 0;
            if (channel === 1) sample = pen ? this.firmware.y(pen.y) : 4095;
            if (channel === 3) sample = pen ? 1024 : 0;
            if (channel === 4) sample = pen ? 2048 : 4095;
            if (channel === 6) {
                const input = this.power[2] & 1 ? this.microphone?.(tick) ?? 0 : 0;
                sample = microphoneAdc(input, this.power[3]);
            }
            // One leading null bit, then the ADC result, with DOUT shifted MSB first.
            this.shift = (sample & (value & 8 ? 0xff0 : 0xfff)) << 3;
            this.penEnabled = !(value & 1);
        }
        return response;
    }

    private exchange(value: number, tick: number) {
        if (this.selected === 2) return this.touch(value, tick);
        if (!this.index++) {
            this.command = value;
            return 0;
        }
        if (this.selected === 0) {
            const i = this.command & 3;
            if (this.command & 128) return this.power[i];
            if (i !== 1) this.power[i] = value & [0x7f, 0, 1, 3][i];
            return 0;
        }
        if (this.command === 5) return 0; // Read-only flash, never programming.
        if (this.command === 0x9f) return [0x20, 0x40, this.firmware.capacityCode][this.index - 2] ?? 0xff;
        if (this.index <= 4) {
            this.address = (this.address << 8) | value;
            return 0;
        }
        if (this.command === 0x0b && this.index === 5) return 0;
        return this.firmware.read(this.address++);
    }

    access(offset: number, width: Width, tick: number, value?: number) {
        if (value !== undefined && this.deadline === Infinity) {
            const next = merge(this.control, offset, width, value);
            const device = (next >>> 8) & 3;
            this.control = next & 0xff03;
            if (this.selected !== device || !(next & 0x8000)) this.deselect();
            if ((offset === 0x1c2 || width === 32) && (next & 0x8000)) {
                if (device === 3) throw new Error("Unsupported ARM7 SPI device 3");
                this.selected = device;
                this.pending = next >>> 16;
                if (device === 1 && !this.index && ![3, 5, 0x0b, 0x9f].includes(this.pending & 255)) {
                    throw new Error("Unsupported firmware SPI command 0x" + (this.pending & 255).toString(16));
                }
                this.deadline = tick + ((this.control & 0x400 ? 256 : 128) << (this.control & 3));
            }
        }
        return this.control | (this.deadline < Infinity ? 128 : 0) | this.response << 16;
    }

    advance(tick: number) {
        if (tick < this.deadline) return;
        const edge = this.deadline;
        this.deadline = Infinity;
        this.response = this.exchange(this.pending & 255, edge);
        if (this.control & 0x400) this.response |= this.exchange(this.pending >>> 8, edge) << 8;
        if (!(this.control & 0x800)) this.deselect();
        if (this.control & 0x4000) this.io.raise(23);
    }
}
