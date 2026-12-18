import { merge, type CpuIo } from "./devices.js";
import { Geometry, type Polygon } from "./geometry.js";
import type { Width } from "./ipc.js";
import { Renderer } from "./renderer.js";
import type { Vram } from "./vram.js";

// Parameter words and nominal bus cycles from GBATEK's geometry command table.
const parameters = new Int8Array(256).fill(-1), cycles = new Uint16Array(256);
function commands(first: number, lengths: number[], costs: number[]) {
    parameters.set(lengths, first);
    cycles.set(costs, first);
}
commands(0x10, [1,0,1,1,1,0,16,12,16,12,9,3,3], [1,17,36,17,36,19,34,30,35,31,28,22,22]);
commands(0x20, [1,1,1,2,1,1,1,1,1,1,1,1], [1,9,1,9,8,8,8,8,8,1,1,1]);
commands(0x30, [1,1,1,1,32], [4,4,6,1,32]);
commands(0x40, [1,0], [1,1]);
commands(0x50, [1], [392]);
commands(0x60, [1], [1]);
commands(0x70, [3,2,1], [103,9,5]);

const capacity = 260;
export class Gx {
    readonly geometry = new Geometry();
    readonly renderer: Renderer;
    private readonly commands = new Uint8Array(capacity);
    private readonly data = new Int32Array(capacity);
    private readonly params = new Int32Array(32);
    private packed = 0;
    private remaining = 0;
    private cursor = 0;
    private head = 0;
    private size = 0;
    private pipe = 0;
    private executing = 0;
    private testCount = 0;
    private stackCount = 0;
    private irq = 0;
    private on = false;
    private render = false;
    private waiting = false;
    private mode = 0;
    private displayed = false;
    submitted: Polygon[] = [];
    deadline = Infinity;

    constructor(vram: Vram, private readonly io: CpuIo) {
        this.renderer = new Renderer(vram);
    }

    power(power: number) {
        this.on = !!(power & 8);
        this.render = !!(power & 4);
        this.signals();
    }

    private signals() {
        const count = this.size - this.pipe;
        this.io.geometryRequest = this.on && count < 128;
        this.io.geometryIrq = this.on && ((this.irq === 1 && count < 128) || (this.irq === 2 && !count));
        if (this.io.geometryIrq) this.io.raise(21);
    }

    private push(op: number, word: number) {
        const index = (this.head + this.size) % capacity;
        this.commands[index] = op;
        this.data[index] = word;
        if (this.size === this.pipe && this.pipe < 4) this.pipe++;
        this.size++;
        if (op >= 0x70) this.testCount++;
        if (op === 0x11 || op === 0x12) this.stackCount++;
    }

    // Unpack before enqueueing. Check room for the whole write first, so
    // retrying a stalled STR/STM or DMA never repeats a parameter or a PUSH.
    private enqueue(reg: number, value: number, tick: number) {
        if (reg >= 0x440) {
            const op = (reg - 0x400) >> 2;
            if (parameters[op] < 0) throw new Error("Unknown geometry port 0x" + reg.toString(16));
            if (this.size - this.pipe >= 256) return false;
            this.push(op, value);
        } else {
            let packed = this.packed, left = this.remaining;
            const parameter = !!left, op = packed & 255;
            if (!parameter) packed = value >>> 0;
            else if (!--left) packed >>>= 8;
            let zeroes = 0, immediate = 0;
            while (packed && !left) {
                const next = packed & 255;
                if (next) {
                    left = parameters[next];
                    if (left < 0) throw new Error("Unknown packed geometry command 0x" + next.toString(16));
                    if (left) break;
                    immediate |= next << (zeroes++ * 8);
                }
                packed >>>= 8;
            }
            if (this.size - this.pipe + Number(parameter) + zeroes > 256) return false;
            if (parameter) this.push(op, value);
            for (let n = 0; n < zeroes; n++) this.push((immediate >>> (n * 8)) & 255, 0);
            this.packed = packed;
            this.remaining = left;
        }
        if (this.size && this.deadline === Infinity && !this.waiting) this.deadline = tick + 2;
        this.signals();
        return true;
    }

    private consume(tick: number) {
        const op = this.commands[this.head];
        this.params[this.cursor++] = this.data[this.head];
        this.head = (this.head + 1) % capacity;
        this.size--;
        this.pipe--;
        if (this.pipe < 3) this.pipe = Math.min(this.size, this.pipe + 2);
        this.signals();
        if (this.cursor < parameters[op]) {
            this.deadline = this.size ? tick + 2 : Infinity;
            return;
        }
        this.cursor = 0;
        if (op === 0x50) {
            this.waiting = true;
            this.deadline = Infinity;
            return;
        }
        let cost = cycles[op];
        if (op >= 0x18 && op <= 0x1c && op !== 0x1b && this.geometry.matrices.mode === 2) cost += 30;
        if (op === 0x21) {
            const mask = this.geometry.attr & 15;
            const lights = (mask & 1) + (mask >> 1 & 1) + (mask >> 2 & 1) + (mask >> 3);
            cost += Math.max(0, lights - 1);
        }
        this.executing = op;
        this.deadline = tick + 2 * (cost - Math.max(1, parameters[op]));
    }

    advance(until: number) {
        while (this.deadline !== Infinity && this.deadline <= until) {
            const tick = this.deadline, op = this.executing;
            if (!op) this.consume(tick);
            else {
                if (op !== 0x50) this.geometry.execute(op, this.params);
                if (op >= 0x70) this.testCount -= parameters[op];
                if (op === 0x11 || op === 0x12) this.stackCount--;
                this.executing = 0;
                this.deadline = this.size ? tick + 2 : Infinity;
            }
        }
    }

    vblank(tick: number) {
        if (this.waiting) {
            this.mode = this.params[0];
            this.submitted = this.geometry.swap();
            this.displayed = true;
            this.waiting = false;
            this.executing = 0x50;
            this.deadline = tick + 2 * cycles[0x50];
        }
        if (this.render && this.displayed) this.renderer.display(this.submitted, this.mode);
    }

    // Undefined signals back-pressure to the ARM9 bus. All other accesses
    // return a full little-endian register word for the caller to slice.
    access(offset: number, width: Width, tick: number, value?: number) {
        const reg = offset & ~3, g = this.geometry, m = g.matrices;
        if (reg < 0x400) {
            if (!this.render && reg !== 0x60) value = undefined;
            if (reg === 0x60 && value !== undefined && (merge(0, offset, width, value) & 0x2000)) g.overflow = false;
            return this.renderer.access(offset, width, value) | (reg === 0x60 && g.overflow ? 0x2000 : 0);
        }
        if (!this.on) value = undefined;
        if (reg < 0x600) {
            if (value !== undefined && width === 32 && !this.enqueue(reg, value, tick)) return undefined;
            return 0;
        }
        if (reg === 0x600) {
            if (value !== undefined) {
                this.irq = merge(this.irq << 30, offset, width, value) >>> 30;
                if (merge(0, offset, width, value) & 0x8000) m.acknowledge();
                this.signals();
            }
            const count = this.size - this.pipe;
            const busy = this.size || this.executing || this.waiting || this.cursor;
            return (this.testCount ? 1 : 0) | (g.boxInside ? 2 : 0) | m.status | (this.stackCount ? 0x4000 : 0) |
                count << 16 | (count < 128 ? 1 << 25 : 0) | (!count ? 1 << 26 : 0) |
                (busy ? 1 << 27 : 0) | this.irq << 30;
        }
        if (reg === 0x604) return g.polygons.length | g.vertices << 16;
        if (reg === 0x610 && value !== undefined) g.oneDot = merge(g.oneDot, offset, width, value) & 32767;
        if (reg >= 0x620 && reg < 0x630) return g.position[(reg - 0x620) >> 2];
        if (reg === 0x630) return (g.vector[0] & 65535) | g.vector[1] << 16;
        if (reg === 0x634) return g.vector[2] & 65535;
        if (reg >= 0x640 && reg < 0x680) return m.clip[(reg - 0x640) >> 2];
        if (reg >= 0x680 && reg < 0x6a4) {
            const i = (reg - 0x680) >> 2;
            return m.direction[i + Math.floor(i / 3)];
        }
        return 0;
    }
}
