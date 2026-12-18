import { merge } from "./devices.js";
import type { Polygon, Vertex } from "./geometry.js";
import type { Width } from "./ipc.js";
import type { Vram } from "./vram.js";
import { texel } from "./texture.js";

const pixels = 256 * 192, rgb = 0x3ffff;
const expand = (x: number) => x ? x * 2 + 1 : 0;
const depth24 = (z: number) => z === 32767 ? 0xffffff : z * 512;
const modulate = (a: number, b: number) => ((a + 1) * (b + 1) - 1) >> 6;

export function color3d(c: number) {
    return expand(c & 31) | expand((c >>> 5) & 31) << 6 | expand((c >>> 10) & 31) << 12;
}

// Round channels separately to avoid carries across the packed color.
function mix(a: number, b: number, wa: number, wb: number, shift: number) {
    const r = ((a & 63) * wa + (b & 63) * wb) >> shift;
    const g = ((a & 4032) * wa + (b & 4032) * wb) >> shift;
    const blue = ((a & 258048) * wa + (b & 258048) * wb) >> shift;
    return r | (g & 4032) | (blue & 258048);
}

export function blend3d(a: number, b: number, alpha: number) {
    return mix(a, b, alpha + 1, 31 - alpha, 5);
}

function edge(a: Vertex, b: Vertex, x: number, y: number) {
    return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
}
function inclusive(a: Vertex, b: Vertex) { return a.y > b.y || (a.y === b.y && a.x < b.x); }

// Software color buffer. RGB666 and alpha5 share a word. Keep opaque and
// translucent IDs separate so a strip cannot blend over itself twice.
export class Renderer {
    readonly color = new Uint32Array(pixels);
    readonly depth = new Uint32Array(pixels);
    readonly id = new Uint8Array(pixels);
    readonly translucent = new Uint8Array(pixels);
    private readonly flags = new Uint8Array(pixels);
    private readonly registers = new DataView(new ArrayBuffer(0xa0));
    private control = 0;
    private alphaRef = 0;
    private wBuffer = false;
    private clearId = 0;
    private clearDepth = 0;
    private readonly toon = new Uint32Array(32);
    private readonly edges = new Uint32Array(8);

    // Geometry.swap gives the display an immutable list. Until the next
    // swap its pixels can only change through registers or VRAM mappings.
    #displayed?: Polygon[];
    #displayMode = 0;
    #textureRevision = -1;
    #paletteRevision = -1;

    constructor(private readonly vram: Vram) {}

    access(offset: number, width: Width, value?: number) {
        const reg = offset & ~3;
        if (reg === 0x60) {
            if (value !== undefined) {
                const word = merge(this.control, offset, width, value);
                if (this.control !== (word & 0x4fff)) this.#displayed = undefined;
                this.control = word & 0x4fff;
            }
            return this.control;
        }
        if (value !== undefined && reg >= 0x320 && reg < 0x3c0) {
            const i = reg - 0x320;
            const old = this.registers.getUint32(i, true), next = merge(old, offset, width, value);
            if (old !== next) this.#displayed = undefined;
            this.registers.setUint32(i, next, true);
        }
        return 0;
    }

    private clear() {
        const r = this.registers, clear = r.getUint32(0x30, true);
        this.clearId = (clear >>> 24) & 63;
        this.clearDepth = depth24(r.getUint16(0x34, true) & 32767);
        this.alphaRef = this.control & 4 ? r.getUint8(0x20) & 31 : 0;
        for (let i = 0; i < 32; i++) this.toon[i] = color3d(r.getUint16(0x60 + i * 2, true));
        for (let i = 0; i < 8; i++) this.edges[i] = color3d(r.getUint16(0x10 + i * 2, true));
        this.id.fill(this.clearId);
        this.translucent.fill(255);
        if (this.control & 0x4000) {
            const x = r.getUint8(0x36), y = r.getUint8(0x37);
            for (let i = 0; i < pixels; i++) {
                const at = ((((i >> 8) + y) & 255) * 256 + ((i + x) & 255)) * 2;
                const color = this.vram.texture.half(0x40000 + at), z = this.vram.texture.half(0x60000 + at);
                this.color[i] = color3d(color) | (color & 32768 ? 31 << 18 : 0);
                this.depth[i] = depth24(z & 32767);
                this.flags[i] = z >>> 15;
            }
        } else {
            this.color.fill(color3d(clear) | ((clear >>> 16) & 31) << 18);
            this.depth.fill(this.clearDepth);
            this.flags.fill((clear >> 15) & 1);
        }
    }

    // VRAM is stable for one synchronous draw. Cache expanded samples
    // across polygons, including compressed textures and transparent pixels.
    readonly #textures = new Uint32Array(128 * 128);
    readonly #keys = new Uint32Array(128 * 128);
    readonly #samples = new Uint32Array(128 * 128);

    private sample(p: Polygon, s: number, t: number) {
        const at = (s & 127) | ((t & 127) << 7);
        // The low seven coordinate bits select the slot. The remaining
        // nine bits of each signed coordinate and the 13-bit palette fit here.
        const key = p.palette | ((s & 0xff80) << 6) | ((t & 0xff80) << 15);
        if (this.#textures[at] !== (p.texture >>> 0) || this.#keys[at] !== key) {
            const tex = texel(this.vram, p.texture, p.palette, s, t);
            this.#textures[at] = p.texture;
            this.#keys[at] = key;
            this.#samples[at] = color3d(tex) | (tex >>> 16) << 18;
        }
        return this.#samples[at];
    }

    private shade(p: Polygon, vertex: number, s: number, t: number) {
        const mode = (p.attr >>> 4) & 3;
        const format = this.control & 1 ? (p.texture >>> 26) & 7 : 0;
        const tex = format ? this.sample(p, s, t) : 0x7fffff;
        const c = tex & rgb, a = tex >>> 18;
        let alpha = ((p.attr >>> 16) & 31) || 31;
        if (mode === 1) {
            const color = !format || !a ? vertex : a === 31 ? c : mix(c, vertex, a, 31 - a, 5);
            return color | alpha << 18;
        }
        alpha = ((a + 1) * (alpha + 1) - 1) >> 5;
        if (mode !== 2 && vertex === rgb) return c | alpha << 18;
        const highlight = mode === 2 && (this.control & 2);
        const toon = this.toon[(vertex & 63) >>> 1];
        if (mode === 2) vertex = highlight ? (vertex & 63) * 4161 : toon;
        let color = 0;
        for (let i = 0; i <= 12; i += 6) {
            let intensity = modulate((vertex >>> i) & 63, (c >>> i) & 63);
            if (highlight) intensity = Math.min(63, intensity + ((toon >>> i) & 63));
            color |= intensity << i;
        }
        return color | alpha << 18;
    }

    private pixel(p: Polygon, i: number, z: number, vertex: number, s: number, t: number, border: boolean) {
        const attr = p.attr, id = (attr >>> 24) & 63, oldZ = this.depth[i];
        const pass = attr & 0x4000 ? Math.abs(z - oldZ) <= (this.wBuffer ? 255 : 512) : z < oldZ;
        if ((attr & 48) === 48) {
            if (!id) {
                if (!pass) this.flags[i] |= 4;
                return;
            }
            if (!(this.flags[i] & 4) || id === this.id[i]) return;
            this.flags[i] &= ~4;
        }
        if (!pass) return;
        const fg = this.shade(p, vertex, s, t), alpha = fg >>> 18;
        if (alpha <= this.alphaRef) return;
        const fog = (attr >>> 15) & 1;
        if (alpha === 31) {
            this.id[i] = id;
            this.translucent[i] = 255;
            this.flags[i] = fog | (border ? 2 : 0);
            this.color[i] = fg;
            this.depth[i] = z;
        } else {
            if (this.translucent[i] === id) return;
            this.translucent[i] = id;
            const bg = this.color[i], oldAlpha = bg >>> 18;
            this.color[i] = oldAlpha && (this.control & 8)
                ? blend3d(fg, bg, alpha) | Math.max(alpha, oldAlpha) << 18 : fg;
            if (attr & 0x800) this.depth[i] = z;
            if (!fog) this.flags[i] &= ~1;
        }
    }

    private line(p: Polygon, a: Vertex, b: Vertex) {
        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 16));
        for (let k = 0; k <= steps; k++) {
            const f = k / steps;
            const x = Math.floor((a.x + (b.x - a.x) * f) / 16), y = Math.floor((a.y + (b.y - a.y) * f) / 16);
            if (x < 0 || x > 255 || y < 0 || y > 191) continue;
            const z = this.wBuffer ? a.w + (b.w - a.w) * f : a.z + (b.z - a.z) * f;
            this.pixel(p, y * 256 + x, Math.trunc(z), a.r | a.g << 6 | a.b << 12, a.s >> 4, a.t >> 4, true);
        }
    }

    private triangle(p: Polygon, a: Vertex, b: Vertex, c: Vertex, first: boolean, last: boolean) {
        let area = edge(a, b, c.x, c.y);
        if (area === 0) return;
        if (area < 0) {
            [b, c] = [c, b];
            [first, last] = [last, first];
            area = -area;
        }
        const x0 = Math.max(0, Math.min(a.x, b.x, c.x) >> 4), x1 = Math.min(255, Math.max(a.x, b.x, c.x) >> 4);
        const y0 = Math.max(0, Math.min(a.y, b.y, c.y) >> 4), y1 = Math.min(191, Math.max(a.y, b.y, c.y) >> 4);
        const ab = inclusive(a, b) ? 0 : 1, bc = inclusive(b, c) ? 0 : 1, ca = inclusive(c, a) ? 0 : 1;
        const borderWidth = (u: Vertex, v: Vertex) => 16 * Math.max(Math.abs(u.x - v.x), Math.abs(u.y - v.y));
        const nearAB = first ? borderWidth(a,b) : 0, nearBC = borderWidth(b,c), nearCA = last ? borderWidth(c,a) : 0;
        const ia = 1 / a.w, ib = 1 / b.w, ic = 1 / c.w;
        const du = (b.y - c.y) * 16, dv = (c.y - a.y) * 16, dw = -du - dv;
        const normalDepth = !(p.attr & 0x4000) && (p.attr & 48) !== 48;
        const textured = (this.control & 1) && ((p.texture >>> 26) & 7);
        // Identical RGB inputs have identical quotients. Still interpolate
        // the first channel even for white, which can round down to 62.
        const gray = a.r === a.g && a.g === a.b && b.r === b.g && b.g === b.b && c.r === c.g && c.g === c.b;
        for (let y = y0; y <= y1; y++) {
            // Each edge is linear across a scanline. Intersect its integer
            // half-plane with the row, including the top/left tie rule.
            const py = y * 16 + 8;
            const u0 = edge(b,c,8,py), v0 = edge(c,a,8,py), w0 = area - u0 - v0;
            let left = x0, right = x1;
            if (du > 0) left = Math.max(left, Math.ceil((bc - u0) / du));
            else if (du < 0) right = Math.min(right, Math.floor((bc - u0) / du));
            else if (u0 < bc) continue;
            if (dv > 0) left = Math.max(left, Math.ceil((ca - v0) / dv));
            else if (dv < 0) right = Math.min(right, Math.floor((ca - v0) / dv));
            else if (v0 < ca) continue;
            if (dw > 0) left = Math.max(left, Math.ceil((ab - w0) / dw));
            else if (dw < 0) right = Math.min(right, Math.floor((ab - w0) / dw));
            else if (w0 < ab) continue;
            let u = u0 + du * left, v = v0 + dv * left;
            for (let x = left; x <= right; x++, u += du, v += dv) {
                const w = area - u - v;
                const border = u < nearBC || v < nearCA || w < nearAB;
                if (!(p.attr & 0x1f0000) && !border) continue;
                // Z is screen-linear. Attributes and W use perspective weights.
                const q = u * ia, r = v * ib, h = w * ic, sum = q + r + h;
                const z = this.wBuffer ? Math.min(0xffffff, Math.floor(area / sum)) :
                    Math.floor((a.z * u + b.z * v + c.z * w) / area);
                if (normalDepth && z >= this.depth[y * 256 + x]) continue;
                const red = Math.floor((a.r * q + b.r * r + c.r * h) / sum);
                const green = gray ? red : Math.floor((a.g * q + b.g * r + c.g * h) / sum);
                const blue = gray ? red : Math.floor((a.b * q + b.b * r + c.b * h) / sum);
                const s = textured ? Math.floor((a.s * q + b.s * r + c.s * h) / (sum * 16)) : 0;
                const t = textured ? Math.floor((a.t * q + b.t * r + c.t * h) / (sum * 16)) : 0;
                this.pixel(p, y * 256 + x, z, red | green << 6 | blue << 12, s, t, border);
            }
        }
    }

    private edgeAt(i: number, other: number) {
        const id = other < 0 ? this.clearId : this.id[other];
        const depth = other < 0 ? this.clearDepth : this.depth[other];
        return this.id[i] !== id && this.depth[i] < depth;
    }

    private finish() {
        const r = this.registers, offset = r.getUint16(0x3c, true) & 32767;
        const step = 1024 >>> ((this.control >>> 8) & 15);
        const fog = color3d(r.getUint16(0x38, true)), alpha = r.getUint8(0x3a) & 31;
        for (let i = 0; i < pixels; i++) {
            const flags = this.flags[i];
            if ((this.control & 32) && (flags & 2) && (
                this.edgeAt(i, i < 256 ? -1 : i - 256) || this.edgeAt(i, i >= pixels - 256 ? -1 : i + 256) ||
                this.edgeAt(i, i % 256 ? i - 1 : -1) || this.edgeAt(i, i % 256 === 255 ? -1 : i + 1))) {
                this.color[i] = this.edges[this.id[i] >> 3] | 31 << 18;
            }
            if (!(this.control & 128) || !(flags & 1)) continue;
            const distance = this.depth[i] / 512 - offset;
            const f = step ? Math.min(31, Math.max(0, distance / step - 1)) : distance > 0 ? 31 : 0;
            const n = Math.floor(f);
            const a = r.getUint8(0x40 + n) & 127, b = r.getUint8(0x40 + Math.min(31, n + 1)) & 127;
            let d = Math.floor(a + (b - a) * (f - n));
            if (d === 127) d = 128;
            const old = this.color[i], c = this.control & 64 ? old & rgb : mix(fog, old, d, 128 - d, 7);
            this.color[i] = c | (((old >>> 18) * (128 - d) + alpha * d) >> 7) << 18;
        }
    }

    display(polygons: Polygon[], mode: number) {
        const { texture, textureColors } = this.vram;
        if (this.#displayed === polygons && this.#displayMode === mode &&
            this.#textureRevision === texture.revision && this.#paletteRevision === textureColors.revision) return;
        this.draw(polygons, mode);
        this.#displayed = polygons;
        this.#displayMode = mode;
        this.#textureRevision = texture.revision;
        this.#paletteRevision = textureColors.revision;
    }

    draw(polygons: Polygon[], mode: number) {
        this.#displayed = undefined;
        this.#textures.fill(0);
        this.wBuffer = !!(mode & 2);
        this.clear();
        // Stable order resolves ties. Manual sorting preserves submission order
        // for translucent surfaces, after the opaque pass.
        const list = polygons.slice().sort((a, b) => Number(a.translucent) - Number(b.translucent) ||
            (a.translucent && (mode & 1) ? 0 : a.maxY - b.maxY || a.minY - b.minY));
        for (const p of list) {
            const vs = p.vertices;
            if (vs.every(v => !edge(vs[0], vs[1], v.x, v.y))) {
                for (let i = 0; i < vs.length; i++) this.line(p, vs[i], vs[(i + 1) % vs.length]);
                continue;
            }
            for (let i = 1; i < vs.length - 1; i++) {
                this.triangle(p, vs[0], vs[i], vs[i + 1], i === 1, i === vs.length - 2);
            }
        }
        if (this.control & 0xa0) this.finish();
    }
}
