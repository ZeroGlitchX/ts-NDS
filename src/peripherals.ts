import { merge, type CpuIo } from "./devices.js";
import { keyInput, extKeyInput, type Point } from "./inputState.js";
import type { CpuId, Width } from "./ipc.js";
import { Firmware, Spi } from "./spi.js";
import { Rtc } from "./rtc.js";

export interface InputSample {
    held: number;
    pen?: Point;
    closed: boolean;
}

export class Peripherals {
    readonly spi: Spi;
    readonly rtc: Rtc;
    private keys = 0;
    private lid = false;
    private readonly keyControl = { 9: 0, 7: 0 };
    private readonly keyMatch = { 9: false, 7: false };
    private rcnt = 0;
    private power = 1;
    private wifiWait = 0;
    private txRequest = 0;
    private sleep = false;
    readonly post = { 9: 0, 7: 0 };
    slept = 0;

    constructor(private readonly io: Record<CpuId, CpuIo>, firmware?: Uint8Array, rtcSeconds?: number) {
        this.spi = new Spi(io[7], new Firmware(firmware));
        this.rtc = new Rtc(() => {
            if ((this.rcnt & 0xc100) === 0x8100) io[7].raise(7);
        }, rtcSeconds);
    }

    private checkKeys(id: CpuId) {
        const control = this.keyControl[id], mask = control & 1023;
        const hit = !!(control & 0x4000) && !!mask &&
            (control & 0x8000 ? (this.keys & mask) === mask : !!(this.keys & mask));
        if (hit && !this.keyMatch[id]) this.io[id].raise(12);
        this.keyMatch[id] = hit;
    }

    input({ held, pen, closed }: InputSample) {
        if (pen && (!Number.isInteger(pen.x) || !Number.isInteger(pen.y) ||
            pen.x < 0 || pen.x >= 256 || pen.y < 0 || pen.y >= 192)) throw new RangeError("Pen must be on the lower LCD");
        this.keys = held & 4095;
        this.spi.pen = pen && { ...pen };
        this.checkKeys(9);
        this.checkKeys(7);
        if (this.lid && !closed) this.io[7].raise(22);
        this.lid = closed;
        this.checkWake();
    }

    // POWCNT2 gates the internal speakers, not the channel or capture timers.
    get speakers() { return !!(this.power & 1) && (this.spi.power[0] & 3) === 1; }
    get sleeping() { return this.sleep; }
    enterSleep() {
        this.sleep = true;
        this.checkWake();
    }

    private checkWake() {
        const arm7 = this.io[7];
        if (arm7.ie & arm7.flags & 0x501080) this.sleep = false;
    }

    // Sleep suspends both cores and their device clocks. Only the independent
    // RTC and the timestamp of the next host input advance during this period.
    sleepUntil(now: number, limit: number) {
        const end = Math.min(limit, this.rtc.deadline);
        this.slept += end - now;
        this.rtc.advance(end);
        this.checkWake();
    }

    waitControl(offset: number, width: Width, value?: number) {
        if (!(this.power & 2)) return 0;
        if (value !== undefined) this.wifiWait = merge(this.wifiWait, offset, width, value) & 0x3f0000;
        return this.wifiWait;
    }

    // A single NTR with no wireless peer. Startup code sets/clears request
    // bits even in single-player games. Never fabricate a transfer or IRQ.
    wireless(offset: number, width: Width, value?: number) {
        if (!(this.power & 2)) return 0;
        const reg = offset & 0xffff;
        if (width === 16) {
            if (reg === 0x80ac && value !== undefined) this.txRequest &= ~value;
            else if (reg === 0x80ae && value !== undefined) this.txRequest |= value & 15;
            else if (reg === 0x80b0 && value === undefined) return this.txRequest | 0x10;
            else throw new Error("Unsupported Wi-Fi register 0x" + reg.toString(16));
            return 0;
        }
        throw new Error("Unsupported Wi-Fi access at 0x" + reg.toString(16));
    }

    access(id: CpuId, offset: number, width: Width, tick: number, value?: number) {
        const reg = offset & ~3;
        if (reg === 0x130) {
            if (value !== undefined) {
                this.keyControl[id] = (merge(this.keyControl[id] << 16, offset, width, value) >>> 16) & 0xc3ff;
                this.checkKeys(id);
            }
            return keyInput(this.keys) | this.keyControl[id] << 16;
        }
        if (reg === 0x300) {
            if (value !== undefined) {
                const next = merge(this.post[id], offset, width, value);
                if (id === 9) this.post[9] = (this.post[9] & 1) | (next & 3);
                else {
                    this.post[7] |= next & 1;
                    switch ((next >>> 14) & 3) {
                        case 1: throw new Error("Unsupported HALTCNT GBA mode");
                        case 2: this.io[7].halted = true; break;
                        case 3: this.enterSleep(); break;
                    }
                }
            }
            return this.post[id];
        }
        if (reg === 0x134) {
            if (value !== undefined) this.rcnt = merge(this.rcnt, offset, width, value) & 0xc1ff;
            return this.rcnt | extKeyInput(this.keys, this.spi.penDown, this.lid) << 16;
        }
        if (reg === 0x138) return this.rtc.access(offset === reg ? value : undefined);
        if (reg === 0x1c0) return this.spi.access(offset, width, tick, value);
        if (reg === 0x304) {
            if (value !== undefined) this.power = merge(this.power, offset, width, value) & 3;
            return this.power;
        }
        throw new Error("Unsupported peripheral port 0x" + offset.toString(16));
    }
}
