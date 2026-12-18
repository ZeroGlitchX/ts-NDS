import type { VideoWindow } from "./vram.js";

const widths  = [8, 16, 32, 64, 16, 32, 32, 64,  8,  8, 16, 32];
const heights = [8, 16, 32, 64,  8,  8, 16, 32, 16, 32, 32, 64];

// Ordered pixel keys. OBJ leads each priority group, followed by BG0..3.
// Bits 19–23 carry bitmap alpha (1..16) or the semi-transparent OBJ flag (17).
export function pixel(priority: number, layer: number, color: number, alpha = 0) {
    const rank = priority * 8 + (layer === 4 ? 0 : layer + 1);
    return (rank << 24) | (alpha << 19) | (layer << 16) | (color & 0x7fff);
}

export class Objects {
    readonly pixels = new Int32Array(256);
    readonly window = new Uint8Array(256);

    constructor(private readonly tiles: VideoWindow, private readonly extended: VideoWindow,
                private readonly palette: DataView, private readonly oam: DataView) {}

    scan(y: number, display: number, mosaic: number) {
        this.pixels.fill(0);
        this.window.fill(0);
        const linear = !!(display & 16), bitmapLinear = !!(display & 64);
        const oam = this.oam;
        for (let offset = 0; offset < 1024; offset += 8) {
            const a = oam.getUint16(offset, true), shape = a >>> 14, mode = (a >>> 10) & 3;
            const affine = !!(a & 0x100);
            if (shape === 3 || (!affine && (a & 0x200))) continue;
            const b = oam.getUint16(offset + 2, true), c = oam.getUint16(offset + 4, true);
            const index = shape * 4 + (b >>> 14), w = widths[index], h = heights[index];
            const scale = a & 0x200 ? 2 : 1;
            const row = (y - a) & 255, left = (b << 23) >> 23;
            if (row >= h * scale || left + w * scale <= 0) continue;
            const bank = c >>> 12, priority = (c >>> 10) & 3;
            if (mode === 3 && (!bank || (display & 96) === 96)) continue;
            const mx = a & 0x1000 ? ((mosaic >>> 8) & 15) + 1 : 1;
            const my = a & 0x1000 ? (mosaic >>> 12) + 1 : 1;
            const number = c & 1023, wide = !!(a & 0x2000);
            const boundary = linear ? 5 + ((display >>> 20) & 3) : 5;
            const stride = linear ? w * (wide ? 8 : 4) : 1024;
            const tileBase = (wide && !linear ? number & ~1 : number) << boundary;
            const mask = display & 32 ? 31 : 15;
            const bitmapBase = bitmapLinear ? number << (7 + ((display >>> 22) & 1))
                : (number & mask) * 16 + (number & ~mask) * 128;
            const pitch = bitmapLinear ? w : (mask + 1) * 8;
            let pa = 0, pb = 0, pc = 0, pd = 0;
            if (affine) {
                const base = ((b & 0x3e00) >>> 4) + 6;
                pa = oam.getInt16(base, true);
                pb = oam.getInt16(base + 8, true);
                pc = oam.getInt16(base + 16, true);
                pd = oam.getInt16(base + 24, true);
            }
            const stop = Math.min(256, left + w * scale);
            for (let x = Math.max(0, left); x < stop; x++) {
                // The DS resolves OBJ priority before OAM order. Only the winner blends with BG.
                if (mode !== 2 && this.pixels[x] && (this.pixels[x] >>> 27) <= priority) continue;
                let u = x - left - x % mx, v = row - y % my;
                if (affine) {
                    const dx = u - w * scale / 2, dy = v - h * scale / 2;
                    u = ((pa * dx + pb * dy) >> 8) + w / 2;
                    v = ((pc * dx + pd * dy) >> 8) + h / 2;
                } else {
                    if (b & 0x1000) u = w - 1 - u;
                    if (b & 0x2000) v = h - 1 - v;
                }
                if (u < 0 || v < 0 || u >= w || v >= h) continue;
                if (mode === 3) {
                    const color = this.tiles.half(bitmapBase + (v * pitch + u) * 2);
                    if (color & 0x8000) this.pixels[x] = pixel(priority, 4, color, bank + 1);
                    continue;
                }
                const address = tileBase + (v >> 3) * stride + (u >> 3) * (wide ? 64 : 32);
                const dot = (v & 7) * 8 + (u & 7);
                const pen = wide ? this.tiles.byte(address + dot)
                    : (this.tiles.byte(address + (dot >> 1)) >> ((u & 1) * 4)) & 15;
                if (!pen) continue;
                if (mode === 2) {
                    this.window[x] = 1;
                    continue;
                }
                const color = wide && (display & 0x80000000) ? this.extended.half(bank * 512 + pen * 2)
                    : this.palette.getUint16(512 + (wide ? pen : bank * 16 + pen) * 2, true);
                this.pixels[x] = pixel(priority, 4, color, mode === 1 ? 17 : 0);
            }
        }
    }
}
