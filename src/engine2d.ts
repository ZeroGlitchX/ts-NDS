import { merge } from "./devices.js";
import type { Width } from "./ipc.js";
import { Objects, pixel } from "./objects.js";
import type { VideoWindow, Vram } from "./vram.js";

// One bit per BG. Modes 3–5 substitute extended affine layers for regular ones.
const text =     [15, 7, 3, 7, 3, 3, 0, 0];
const affine =   [ 0, 8,12, 0, 4, 0, 0, 0];
const extended = [ 0, 0, 0, 8, 8,12, 0, 0];
const bitmapWidths = [128, 256, 512, 512];
const bitmapHeights = [128, 256, 256, 512];

function inside(range: number, pos: number) {
    const start = range >>> 8, end = range & 255;
    return start <= end ? pos >= start && pos < end : pos >= start || pos < end;
}
function signed28(n: number) { return (n << 4) >> 4; }

// Resolve priority in the original 15-bit source format. The effect and LCD
// stages use six bits per component. Only capture truncates back to five.
export function rgb666(color: number) {
    return ((color & 31) << 1) | ((color & 992) << 2) | ((color & 31744) << 3);
}

export function rgb555(color: number) {
    return ((color >>> 1) & 31) | ((color >>> 2) & 992) | ((color >>> 3) & 31744);
}

export function blend(a: number, b: number, wa: number, wb: number) {
    const r = Math.min(63, ((a & 63) * wa + (b & 63) * wb) >> 4);
    const g = Math.min(63, ((a & 4032) * wa + (b & 4032) * wb) >> 10);
    const blue = Math.min(63, ((a & 258048) * wa + (b & 258048) * wb) >> 16);
    return r | g << 6 | blue << 12;
}

export function brightness(color: number, amount: number, lighter: boolean) {
    const delta = lighter ? 0x3ffff - color : color;
    const change = (((delta & 63) * amount) >> 4)
        | ((((delta & 4032) * amount) >> 4) & 4032)
        | ((((delta & 258048) * amount) >> 4) & 258048);
    return lighter ? color + change : color - change;
}

export class Engine2D {
    readonly line = new Uint32Array(256);
    readonly palette = new DataView(new ArrayBuffer(1024));
    readonly oam = new DataView(new ArrayBuffer(1024));
    private readonly regs = new DataView(new ArrayBuffer(0x70));
    private readonly refs = new Int32Array(4);
    private readonly objects: Objects;
    private readonly tiles: VideoWindow;
    private readonly colors: VideoWindow;

    constructor(vram: Vram, private readonly id: 0 | 1) {
        this.tiles = vram.bg[id];
        this.colors = vram.bgColors[id];
        this.objects = new Objects(vram.obj[id], vram.objColors[id], this.palette, this.oam);
        // Identity matrices in the direct-entry profile.
        for (const offset of [0x20, 0x26, 0x30, 0x36]) this.regs.setUint16(offset, 256, true);
    }

    get display() { return this.regs.getUint32(0, true); }
    get master() { return this.regs.getUint16(0x6c, true); }

    access(offset: number, width: Width, value?: number) {
        const reg = offset & ~3;
        if (value !== undefined) {
            let next = merge(this.regs.getUint32(reg, true), offset, width, value);
            if (!reg && this.id) next &= 0xc0b1fff7;
            if (reg >= 0x10 && reg < 0x20) next &= 0x01ff01ff;
            if (reg === 0x48) next &= 0x3f3f3f3f;
            if (reg === 0x4c) next &= 0xffff;
            if (reg === 0x50) next &= 0x1f1f3fff;
            if (reg === 0x54) next &= 31;
            if (reg === 0x6c) next &= 0xc01f;
            this.regs.setUint32(reg, next, true);
            if (reg >= 0x20 && reg < 0x40 && (reg & 8)) {
                this.refs[((reg & 16) >> 3) + ((reg & 4) >> 2)] = signed28(next);
            }
        }
        if (reg === 0 || reg === 8 || reg === 12 || reg === 0x48 || reg === 0x50 || reg === 0x6c) {
            return this.regs.getUint32(reg, true);
        }
        return 0;
    }

    beginFrame() {
        for (let i = 0; i < 4; i++) {
            this.refs[i] = signed28(this.regs.getUint32(0x28 + (i >> 1) * 16 + (i & 1) * 4, true));
        }
    }

    private indexed(pen: number) {
        return pen ? this.palette.getUint16(pen * 2, true) & 0x7fff : -1;
    }

    private tile(bg: number, control: number, u: number, v: number, entry: number, wide: boolean) {
        const dot = ((entry & 0x800 ? ~v : v) & 7) * 8 + ((entry & 0x400 ? ~u : u) & 7);
        const base = ((this.display >>> 24) & 7) * 65536 + ((control & 60) << 12);
        if (!wide) {
            const pair = this.tiles.byte(base + (entry & 1023) * 32 + (dot >> 1));
            const pen = (pair >> ((dot & 1) * 4)) & 15;
            return pen ? this.indexed(pen + ((entry >>> 8) & 0xf0)) : -1;
        }
        const pen = this.tiles.byte(base + (entry & 1023) * 64 + dot);
        if (!pen || !(this.display & 0x40000000)) return this.indexed(pen);
        const slot = bg < 2 && (control & 0x2000) ? bg + 2 : bg;
        return this.colors.half(slot * 8192 + (entry >>> 12) * 512 + pen * 2) & 0x7fff;
    }

    private text(bg: number, control: number, x: number, y: number) {
        const wide = !!(control & 0x4000), tall = !!(control & 0x8000);
        const u = (x + this.regs.getUint16(0x10 + bg * 4, true)) & (wide ? 511 : 255);
        const v = (y + this.regs.getUint16(0x12 + bg * 4, true)) & (tall ? 511 : 255);
        const block = (u >> 8) + (v >> 8) * (wide ? 2 : 1);
        const map = ((this.display >>> 27) & 7) * 65536 + (((control >>> 8) & 31) + block) * 2048;
        const entry = this.tiles.half(map + ((v & 248) << 3) + ((u & 248) >> 2));
        return this.tile(bg, control, u, v, entry, !!(control & 128));
    }

    private transformed(bg: number, control: number, x: number, rewind: number, mode: number) {
        const i = (bg - 2) * 2, matrix = 0x20 + i * 8, r = this.regs;
        let u = signed28(this.refs[i] + r.getInt16(matrix, true) * x - r.getInt16(matrix + 2, true) * rewind) >> 8;
        let v = signed28(this.refs[i + 1] + r.getInt16(matrix + 4, true) * x - r.getInt16(matrix + 6, true) * rewind) >> 8;
        const size = control >>> 14, ext = extended[mode] & (1 << bg);
        const bitmap = ext && (control & 128);
        let w = 128 << size, h = w;
        if (mode === 6) {
            if (size > 1) return -1;
            w = 512 << size;
            h = 1024 >> size;
        } else if (bitmap) {
            w = bitmapWidths[size];
            h = bitmapHeights[size];
        }
        if (!(control & 0x2000) && (u < 0 || v < 0 || u >= w || v >= h)) return -1;
        u &= w - 1;
        v &= h - 1;
        if (mode === 6) return this.indexed(this.tiles.byte(v * w + u));
        if (bitmap) {
            const base = (control & 0x1f00) << 6, dot = v * w + u;
            if (!(control & 4)) return this.indexed(this.tiles.byte(base + dot));
            const color = this.tiles.half(base + dot * 2);
            return color & 0x8000 ? color & 0x7fff : -1;
        }
        const map = ((this.display >>> 27) & 7) * 65536 + ((control & 0x1f00) << 3);
        const pos = (v >> 3) * (w >> 3) + (u >> 3);
        const entry = ext ? this.tiles.half(map + pos * 2) : this.tiles.byte(map + pos);
        return this.tile(bg, control, u, v, entry, true);
    }

    private windowMask(x: number, y: number, display: number) {
        const r = this.regs;
        if ((display & 0x2000) && inside(r.getUint16(0x40, true), x) && inside(r.getUint16(0x44, true), y)) return r.getUint8(0x48);
        if ((display & 0x4000) && inside(r.getUint16(0x42, true), x) && inside(r.getUint16(0x46, true), y)) return r.getUint8(0x49);
        if ((display & 0x9000) === 0x9000 && this.objects.window[x]) return r.getUint8(0x4b);
        return r.getUint8(0x4a);
    }

    private effects(top: number, below: number, control: number) {
        const color = rgb666(top), effect = (control >> 6) & 3;
        const selected = control & (1 << ((top >> 16) & 7)), alpha = (top >>> 19) & 31;
        if ((alpha || (selected && effect === 1)) && below && (control & (0x100 << ((below >> 16) & 7)))) {
            if (alpha && alpha <= 16) return blend(color, rgb666(below), alpha, 16 - alpha);
            const weights = this.regs.getUint16(0x52, true);
            return blend(color, rgb666(below), Math.min(16, weights & 31), Math.min(16, weights >>> 8));
        }
        if (selected && effect >= 2) return brightness(color, Math.min(16, this.regs.getUint8(0x54)), effect === 2);
        return color;
    }

    draw(y: number) {
        const display = this.display, mode = display & 7, r = this.regs;
        const mosaic = r.getUint16(0x4c, true), mx = (mosaic & 15) + 1, my = ((mosaic >> 4) & 15) + 1;
        const backdrop = pixel(4, 5, this.palette.getUint16(0, true)), effects = r.getUint16(0x50, true);
        let enabled = text[mode] | affine[mode] | extended[mode] | 16;
        if (mode === 6 && !this.id) enabled |= 4;
        if (display & 8) enabled &= ~1; // Engine A's 3D input is transparent until Milestone 6.
        enabled &= display >>> 8;
        if (enabled & 16) this.objects.scan(y, display, mosaic);
        for (let x = 0; x < 256; x++) {
            const mask = display & 0xe000 ? this.windowMask(x, y, display) : 63;
            const layers = enabled & mask;
            const obj = layers & 16 ? this.objects.pixels[x] : 0;
            let top = obj || backdrop, below = obj ? backdrop : 0;
            for (let bits = layers & 15; bits; bits &= bits - 1) {
                const bg = 31 - Math.clz32(bits & -bits);
                const control = r.getUint16(8 + bg * 2, true);
                const sx = control & 64 ? x - x % mx : x, dy = control & 64 ? y % my : 0;
                const color = text[mode] & (1 << bg) ? this.text(bg, control, sx, y - dy)
                    : this.transformed(bg, control, sx, dy, mode);
                if (color < 0) continue;
                const p = pixel(control & 3, bg, color);
                if (p < top) {
                    below = top;
                    top = p;
                } else if (!below || p < below) below = p;
            }
            // A translucent OBJ can still blend inside an effects-disabled window.
            const control = mask & 32 ? effects : effects & 0x3f00;
            this.line[x] = control ? this.effects(top, below, control) : rgb666(top);
        }
        for (let i = 0; i < 4; i++) {
            const param = 0x22 + (i >> 1) * 16 + (i & 1) * 4;
            this.refs[i] = signed28(this.refs[i] + r.getInt16(param, true));
        }
    }
}
