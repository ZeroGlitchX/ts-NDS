import { Backup } from "./backup.js";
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
    readonly flash: Backup;
    readonly settings: Uint8Array;
    readonly x: (pixel: number) => number;
    readonly y: (pixel: number) => number;

    constructor(image?: Uint8Array) {
        let record: Uint8Array;
        if (image && image.length !== 0x40000 && image.length !== 0x80000) {
            throw new Error("Expected a 256 or 512 KiB DS firmware image");
        }
        // Scratch writes never touch the supplied image or a cartridge save.
        this.flash = new Backup(image?.length ?? 0x40000, image);
        if (image) {
            const bytes = this.flash.bytes;
            const base = (image[0x20] | image[0x21] << 8) * 8;
            if (base < 0x100 || base > image.length - 512) throw new Error("Invalid firmware settings address");
            const records = [base, base + 256].map(p => bytes.subarray(p, p + 256)).filter(r =>
                crc16(r.subarray(0, 0x70)) === (r[0x72] | r[0x73] << 8));
            if (!records.length) throw new Error("Both firmware settings CRCs are invalid");
            const [a, b] = records;
            record = b && ((b[0x70] - a[0x70]) & 127) === 1 ? b : a;
        } else {
            record = defaultSettings();
            this.flash.bytes.set([0xc0, 0x7f], 0x20);
            for (const at of [0x3fe00, 0x3ff00]) this.flash.bytes.set(record.subarray(0, 0x74), at);
        }
        this.settings = record.slice(0, 0x70);
        const view = new DataView(this.settings.buffer);
        this.x = calibration(view, 0);
        this.y = calibration(view, 1);
    }

    read(address: number) { return this.flash.bytes[address & (this.flash.size - 1)]; }
    get capacityCode() { return Math.log2(this.flash.size); }
}

export class Spi {
    private control = 0;
    private response = 0;
    private pending = 0;
    private selected = -1;
    private index = 0;
    private command = 0;
    private shift = 0;
    private penEnabled = true;
    pen?: Point;
    microphone?: MicrophoneSource;
    readonly power = new Uint8Array([0x0d, 0, 1, 0]);
    deadline = Infinity;

    constructor(private readonly io: CpuIo, readonly firmware: Firmware) {}
    get penDown() { return this.penEnabled ? this.pen : undefined; }
    get off() { return !!(this.power[0] & 0x40); }

    private deselect(tick: number) {
        if (this.selected === 1) this.firmware.flash.deselect(tick);
        this.selected = -1;
        this.index = this.shift = 0;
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
        if (this.selected === 1) {
            const reply = this.firmware.flash.exchange(value);
            return this.index++ ? reply : 0;
        }
        if (!this.index++) {
            this.command = value;
            return 0;
        }
        const i = this.command & 3;
        if (this.command & 128) return this.power[i];
        if (i !== 1) this.power[i] = value & [0x7f, 0, 1, 3][i];
        return 0;
    }

    access(offset: number, width: Width, tick: number, value?: number) {
        if (value !== undefined && this.deadline === Infinity) {
            const next = merge(this.control, offset, width, value);
            const device = (next >>> 8) & 3;
            this.control = next & 0xff03;
            if (this.selected !== device || !(next & 0x8000)) this.deselect(tick);
            if ((offset === 0x1c2 || width === 32) && (next & 0x8000)) {
                if (device === 3) throw new Error("Unsupported ARM7 SPI device 3");
                this.selected = device;
                this.pending = next >>> 16;
                if (device === 1 && !this.index && ![1, 2, 3, 4, 5, 6, 0x0a, 0x0b, 0x9f, 0xdb].includes(this.pending & 255)) {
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
        if (!(this.control & 0x800)) this.deselect(tick);
        if (this.control & 0x4000) this.io.raise(23);
    }
}
