import { Gx } from "./gx.js";
import { merge, type CpuIo } from "./devices.js";
import { blend, brightness, Engine2D, rgb555, rgb666 } from "./engine2d.js";
import type { CpuId, Width } from "./ipc.js";
import { Vram } from "./vram.js";

export const lineTicks = 355 * 12, frameTicks = lineTicks * 263;
const blank9 = 1606 * 2, blank7 = 1613 * 2;
const heights = [128, 64, 128, 192];

export class Video {
    readonly gx: Gx;
    readonly vram = new Vram();
    readonly engines = [new Engine2D(this.vram, 0), new Engine2D(this.vram, 1)];
    readonly upper = new Uint32Array(256 * 192);
    readonly lower = new Uint32Array(256 * 192);
    private readonly status = { 9: 4, 7: 4 };
    private power = 0x203;
    private capture = 0;
    private capturing = false;
    private readonly fifo = new Uint16Array(16);
    private readonly fifoLine = new Uint16Array(256);
    private fifoRead = 0;
    private fifoWrite = 0;
    private fifoTick = Infinity;
    private start = 0;
    private edge = blank9;
    private nextLine?: number;
    line = 0;
    frame = 0;

    constructor(private readonly io: Record<CpuId, CpuIo>) {
        this.gx = new Gx(this.vram, io[9]);
    }

    get lcdDeadline() { return Math.min(this.edge, this.fifoTick); }
    get deadline() { return Math.min(this.lcdDeadline, this.gx.deadline); }

    private enabled(id: number) { return !!(this.power & (id ? 0x200 : 2)); }

    memory(cpu: CpuId, address: number, width: Width, value?: number) {
        if (address >>> 24 === 6) return this.vram.access(cpu, address, width, value);
        const id = (address >> 10) & 1;
        if (cpu === 7 || !this.enabled(id)) return 0;
        const engine = this.engines[id];
        const view = address >>> 24 === 5 ? engine.palette : engine.oam;
        const offset = address & 1023;
        if (value !== undefined) {
            if (width === 32) view.setUint32(offset, value, true);
            if (width === 16) view.setUint16(offset, value, true);
            return 0;
        }
        return width === 32 ? view.getUint32(offset, true) :
            width === 16 ? view.getUint16(offset, true) : view.getUint8(offset);
    }

    private match(cpu: CpuId, irq: boolean) {
        const s = this.status[cpu], compare = (s >>> 8) | ((s & 128) << 1);
        this.status[cpu] = (s & ~4) | (compare === this.line ? 4 : 0);
        if (irq && compare === this.line && (s & 32)) this.io[cpu].raise(2);
    }

    access(cpu: CpuId, offset: number, width: Width, tick: number, value?: number) {
        const reg = offset & ~3;
        if (reg === 4) {
            if (value !== undefined) {
                const old = this.status[cpu];
                const next = merge(old | this.line << 16, offset, width, value);
                this.status[cpu] = (old & 7) | (next & 0xffb8);
                this.match(cpu, false);
                // Synchronization writes take effect at the following line boundary.
                if (offset === 6 || width === 32) this.nextLine = (next >>> 16) & 511;
            }
            return this.status[cpu] | this.line << 16;
        }
        if (reg === 0x304) {
            if (value !== undefined) {
                this.power = merge(this.power, offset, width, value) & 0x820f;
                this.gx.power(this.power);
            }
            return this.power;
        }
        if (reg === 0x64) {
            if (value !== undefined) {
                this.capture = merge(this.capture, offset, width, value) & 0xef3f1f1f;
                if (!(this.capture >>> 31)) this.capturing = false;
                if (!tick && !this.start) this.beginLine();
            }
            return this.capture;
        }
        if (reg === 0x68) {
            if (value !== undefined && width !== 8) {
                // Only the high halfword commits a pair to the 16-pixel ring.
                if (!(offset & 2)) this.fifo[this.fifoWrite] = value;
                if (width === 32 || (offset & 2)) {
                    this.fifo[this.fifoWrite + 1] = width === 32 ? value >>> 16 : value;
                    this.fifoWrite = (this.fifoWrite + 2) & 15;
                }
            }
            return 0;
        }
        const id = offset >>> 12, local = offset & 0xfff;
        if (!this.enabled(id) && local >= 8 && local < 0x60) value = undefined;
        const word = this.engines[id].access(local, width, value);
        if (!tick && !this.start && !reg && value !== undefined) this.beginLine();
        return word;
    }

    private beginLine() {
        if (!this.line) {
            this.capturing = !!(this.capture >>> 31);
            for (const engine of this.engines) engine.beginFrame();
        }
        const fromFifo = this.capturing && (this.capture & 0x02000000) && (this.capture & 0x60000000);
        if (this.line < 192 && (fromFifo || ((this.engines[0].display >>> 16) & 3) === 3)) {
            this.fifoTick = this.start;
        } else this.fifoTick = Infinity;
    }

    // One four-word request per eight pixels. Display and capture share the same stream.
    private drain() {
        const end = (this.fifoTick - this.start) / 12;
        if (end) {
            for (let i = 0; i < 8; i++) this.fifoLine[end - 8 + i] = this.fifo[this.fifoRead + i];
            this.fifoRead ^= 8;
        }
        if (end === 256) this.fifoTick = Infinity;
        else {
            this.io[9].triggerDma(4);
            this.fifoTick += 8 * 12;
        }
    }

    private captureLine(display: number) {
        const c = this.capture, size = (c >>> 20) & 3;
        if (this.line >= heights[size]) return;
        const width = size ? 256 : 128, source = (c >>> 29) & 3;
        const wa = Math.min(c & 31, 16), wb = Math.min((c >>> 8) & 31, 16);
        const dst = ((c >>> 16) & 3) << 17, src = ((display >>> 18) & 3) << 17;
        const write = ((c >>> 18) & 3) * 0x8000 + this.line * width * 2;
        const read = (((display >>> 16) & 3) === 2 ? 0 : (c >>> 26) & 3) * 0x8000 + this.line * 512;
        const lcd = this.vram.lcd;
        for (let x = 0; x < width; x++) {
            // Capture taps engine A before LCD routing and master brightness.
            const raw = this.power & 4 ? this.gx.renderer.color[this.line * 256 + x] : 0;
            const a = c & 0x01000000 ? rgb555(raw) | (raw >>> 18 ? 0x8000 : 0)
                : rgb555(this.engines[0].line[x]) | 0x8000;
            let result = a;
            if (source) {
                const b = c & 0x02000000 ? this.fifoLine[x] : lcd.half(src + ((read + x * 2) & 0x1ffff));
                if (source === 1) result = b;
                else {
                    const eva = a & 0x8000 ? wa : 0, evb = b & 0x8000 ? wb : 0;
                    result = rgb555(blend(rgb666(a), rgb666(b), eva, evb)) | (eva || evb ? 0x8000 : 0);
                }
            }
            lcd.write(dst + ((write + x * 2) & 0x1ffff), 16, result);
        }
    }

    private render(id: number, screen: Uint32Array) {
        const engine = this.engines[id], display = engine.display;
        const mode = (display >>> 16) & 3, row = this.line * 256;
        if (!(this.power & 1) || !this.enabled(id) || (display & 128)) {
            screen.fill(0x3ffff, row, row + 256);
            return;
        }
        if (mode === 1 || (!id && this.capturing)) engine.draw(this.line, !id && (this.power & 4) ? this.gx.renderer.color : undefined);
        const base = ((display >>> 18) & 3) * 0x20000 + row * 2;
        const master = engine.master, amount = Math.min(16, master & 31), effect = master >>> 14;
        if (!mode) screen.fill(0x3ffff, row, row + 256);
        else if (mode === 1 && !amount) screen.set(engine.line, row);
        else {
            for (let x = 0; x < 256; x++) {
                const color = mode === 1 ? engine.line[x] :
                    rgb666(mode === 2 ? this.vram.lcd.half(base + 2 * x) : this.fifoLine[x]);
                screen[row + x] = effect === 1 || effect === 2 ? brightness(color, amount, effect === 1) : color;
            }
        }
        if (!id && this.capturing) this.captureLine(display);
    }

    private blank(cpu: CpuId) {
        this.status[cpu] |= 2;
        if (this.status[cpu] & 16) this.io[cpu].raise(1);
    }

    private newLine() {
        this.start += lineTicks;
        this.line = this.nextLine ?? this.line + 1;
        this.nextLine = undefined;
        if (this.line >= 263) {
            this.line = 0;
            this.frame++;
        }
        if (this.line === 192) {
            this.fifoRead = this.fifoWrite = 0;
            this.gx.vblank(this.start);
        }
        if (this.line === 192 && this.capturing) {
            this.capture &= 0x7fffffff;
            this.capturing = false;
        }
        for (const cpu of [9, 7] as const) {
            this.status[cpu] &= ~3;
            if (this.line >= 192 && this.line < 262) this.status[cpu] |= 1;
            if (this.line === 192) {
                if (this.status[cpu] & 8) this.io[cpu].raise(0);
                this.io[cpu].triggerDma(1);
            }
            this.match(cpu, true);
        }
        if (this.line >= 2 && this.line < 194) this.io[9].triggerDma(3);
        if (this.line === 194) {
            for (const channel of this.io[9].dma) channel.stop(3);
        }
        this.beginLine();
        this.edge = this.start + blank9;
    }

    advance(tick: number) {
        while (this.deadline <= tick) {
            if (this.gx.deadline === this.deadline) this.gx.advance(this.gx.deadline);
            else if (this.fifoTick < this.edge) this.drain();
            else if (this.edge === this.start + blank9) {
                if (this.line < 192) {
                    const swap = this.power & 0x8000;
                    this.render(0, swap ? this.upper : this.lower);
                    this.render(1, swap ? this.lower : this.upper);
                    this.io[9].triggerDma(2);
                }
                this.blank(9);
                this.edge = this.start + blank7;
            } else if (this.edge === this.start + blank7) {
                this.blank(7);
                this.edge = this.start + lineTicks;
            } else this.newLine();
        }
    }
}
