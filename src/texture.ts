import type { Vram } from "./vram.js";

function coordinate(value: number, size: number, flags: number) {
    if (!(flags & 1)) return Math.max(0, Math.min(size - 1, value));
    if ((flags & 4) && (value & size)) value = ~value;
    return value & (size - 1);
}

function interpolate(a: number, b: number, weight: number) {
    const redBlue = ((a & 0x7c1f) * weight + (b & 0x7c1f) * (8 - weight)) >> 3;
    const green = ((a & 992) * weight + (b & 992) * (8 - weight)) >> 3;
    return (redBlue & 0x7c1f) | (green & 992);
}

// Input in texels. Return RGB555 and a separate 5-bit alpha in bits 16–20.
export function texel(vram: Vram, param: number, palette: number, u: number, v: number) {
    const data = vram.texture, colors = vram.textureColors;
    const format = (param >>> 26) & 7, base = (param & 65535) * 8;
    const width = 8 << ((param >>> 20) & 7), height = 8 << ((param >>> 23) & 7);
    const x = coordinate(u, width, param >>> 16), y = coordinate(v, height, param >>> 17);
    const pos = x + y * width;
    if (format === 7) {
        const c = data.half(base + pos * 2);
        return (c & 32767) | (c & 32768 ? 31 << 16 : 0);
    }
    if (format === 5) {
        const block = base + (y >> 2) * width + (x & ~3);
        const index = (data.byte(block + (y & 3)) >> ((x & 3) * 2)) & 3;
        // Slot 1 holds two bytes of palette metadata per block in slots 0 and 2.
        const info = data.half(0x20000 + ((block & 0x40000) >>> 2) + ((block & 0x1ffff) >>> 1));
        const start = palette * 16 + (info & 0x3fff) * 4, mode = info >>> 14;
        if (index === 3 && mode < 2) return 0;
        const color = index >= 2 && (mode & 1)
            ? interpolate(colors.half(start), colors.half(start + 2), mode === 1 ? 4 : index === 2 ? 5 : 3)
            : colors.half(start + 2 * index);
        return (color & 32767) | 31 << 16;
    }
    let index: number, alpha = 31;
    if (format === 1 || format === 6) {
        const value = data.byte(base + pos);
        index = value & (format === 1 ? 31 : 7);
        alpha = format === 1 ? (value >>> 5) * 4 + (value >>> 6) : value >>> 3;
    } else {
        const bits = 1 << (format - 1);
        index = (data.byte(base + ((pos * bits) >>> 3)) >>> ((pos * bits) & 7)) & ((1 << bits) - 1);
        if (!index && (param & 0x20000000)) return 0;
    }
    const address = palette * (format === 2 ? 8 : 16) + index * 2;
    return (colors.half(address) & 32767) | alpha << 16;
}
