import { Matrices, dot } from "./matrices.js";

export interface Vertex {
    x: number; y: number; z: number; w: number;
    s: number; t: number; r: number; g: number; b: number;
}
export interface Polygon {
    vertices: Vertex[];
    attr: number;
    texture: number;
    palette: number;
    minY: number;
    maxY: number;
    translucent: boolean;
}

const short = (x: number) => (x << 16) >> 16;
const ten = (x: number) => (x << 22) >> 22;
const component = (c: number) => c ? c * 2 + 1 : 0;
const channel = (c: number, i: number) => (c >>> (i * 5)) & 31;
const planes = ["z", "y", "x"] as const;

function intersect(a: Vertex, b: Vertex, da: number, db: number): Vertex {
    const f = da / (da - db);
    const mix = (x: number, y: number) => Math.trunc(x + (y - x) * f);
    return { x: mix(a.x,b.x), y: mix(a.y,b.y), z: mix(a.z,b.z), w: mix(a.w,b.w),
        s: mix(a.s,b.s), t: mix(a.t,b.t), r: mix(a.r,b.r), g: mix(a.g,b.g), b: mix(a.b,b.b) };
}

function inside(v: Vertex) {
    const { x, y, z, w } = v;
    return w > 0 && z <= w && z >= -w && y <= w && y >= -w && x <= w && x >= -w;
}

// Clip before perspective division. Carry attributes through new vertices.
function clip(input: Vertex[], far: boolean) {
    // No intersections or W filtering needed. submit projects into a new
    // array before the primitive assembler reuses its strip.
    if (input.every(inside)) return input;
    for (const axis of planes) {
        for (let sign = 1; sign >= -1; sign -= 2) {
            if (!input.some(v => v[axis] * sign > v.w)) continue;
            if (!far && axis === "z" && sign === 1) return [];
            const next: Vertex[] = [];
            let a = input[input.length - 1], da = a.w - sign * a[axis];
            for (const b of input) {
                const db = b.w - sign * b[axis];
                if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
                    const edge = intersect(a, b, da, db);
                    edge[axis] = sign * edge.w;
                    next.push(edge);
                }
                if (db >= 0) next.push(b);
                a = b;
                da = db;
            }
            if (!next.length) return [];
            input = next;
        }
    }
    return input.filter(v => v.w > 0);
}

export class Geometry {
    readonly matrices = new Matrices();
    readonly position = new Int32Array(4);
    readonly vector = new Int16Array(3);
    private readonly lights = Array.from({length: 4}, () => new Int32Array(3));
    private readonly colors = new Uint16Array(4);
    private readonly shininess = new Uint8Array(128);
    private readonly coords = new Int16Array(3);
    private readonly strip: Vertex[] = [];
    private readonly shared = new Set<Vertex>();
    private odd = false;
    private primitive = -1;
    private color = 0x7fff;
    private diffuse = 0;
    private specular = 0;
    private palette = 0;
    private texture = 0;
    private rawS = 0;
    private rawT = 0;
    private s = 0;
    private t = 0;
    private viewport = 0xbfff0000;
    private pending = 0;
    attr = 0;
    boxInside = false;
    oneDot = 0;
    overflow = false;
    vertices = 0;
    polygons: Polygon[] = [];

    swap() {
        const list = this.polygons;
        this.polygons = [];
        this.vertices = 0;
        this.strip.length = 0;
        this.shared.clear();
        return list;
    }

    private transformVector(param: number, result: Int32Array) {
        for (let i = 0; i < 3; i++) {
            result[i] = dot(this.matrices.direction, i, ten(param), ten(param >> 10), ten(param >> 20), 0);
        }
    }

    private normal(value: number) {
        if ((this.texture >>> 30) === 2) {
            this.texCoords(ten(value) * 8, ten(value >> 10) * 8, ten(value >> 20) * 8);
        }
        const n = new Int32Array(3);
        this.transformVector(value, n);
        const rgb = [0, 0, 0];
        for (let i = 0; i < 3; i++) rgb[i] = channel(this.specular >>> 16, i);
        for (let i = 0; i < 4; i++) {
            if (!(this.attr & (1 << i))) continue;
            const l = this.lights[i];
            const cosine = -(l[0] * n[0] + l[1] * n[1] + l[2] * n[2]) / 262144;
            const diffuse = Math.max(0, cosine);
            const half = Math.max(0, (cosine + n[2] / 512) / 2);
            let shine = Math.min(1, half * half);
            if (this.specular & 0x8000) shine = this.shininess[Math.min(127, Math.floor(128 * shine))] / 256;
            for (let j = 0; j < 3; j++) {
                const level = channel(this.diffuse >>> 16, j) + channel(this.diffuse, j) * diffuse +
                    channel(this.specular, j) * shine;
                rgb[j] += Math.floor(level * channel(this.colors[i], j) / 32);
            }
        }
        this.color = Math.min(31, rgb[0]) | Math.min(31, rgb[1]) << 5 | Math.min(31, rgb[2]) << 10;
    }

    private texCoords(x: number, y: number, z: number) {
        const m = this.matrices.texture;
        this.s = short(this.rawS + (dot(m, 0, x, y, z, 0) >> 8));
        this.t = short(this.rawT + (dot(m, 1, x, y, z, 0) >> 8));
    }

    private transform(x: number, y: number, z: number): Vertex {
        const m = this.matrices.clip;
        return {
            x: dot(m, 0, x, y, z, 4096), y: dot(m, 1, x, y, z, 4096),
            z: dot(m, 2, x, y, z, 4096), w: dot(m, 3, x, y, z, 4096),
            r: component(this.color & 31), g: component((this.color >> 5) & 31),
            b: component((this.color >> 10) & 31), s: this.s, t: this.t
        };
    }

    private project(v: Vertex) {
        const viewport = this.viewport, x = viewport & 255, y = (viewport >>> 8) & 255;
        const width = (((viewport >>> 16) - x) & 255) + 1, height = (((viewport >>> 24) - y) & 255) + 1;
        // Screen coordinates keep four subpixel bits. The DS viewport has
        // its origin at the bottom left, in contrast to LCD row addresses.
        return { ...v,
            x: x * 16 + Math.floor((v.x + v.w) * width * 8 / v.w),
            y: (192 - y - height) * 16 + Math.floor((v.w - v.y) * height * 8 / v.w),
            z: Math.max(0, Math.min(0xffffff, (Math.trunc(v.z * 16384 / v.w) + 16383) * 512))
        };
    }

    private submit(raw: Vertex[]) {
        const clipped = clip(raw, !!(this.attr & 0x1000));
        if (clipped.length < 3) return;
        const vertices = clipped.map(v => this.project(v));
        let area = 0, minY = Infinity, maxY = -Infinity;
        for (let i = 0; i < vertices.length; i++) {
            const a = vertices[i], b = vertices[(i + 1) % vertices.length];
            area += a.x * b.y - b.x * a.y;
            minY = Math.min(minY, a.y);
            maxY = Math.max(maxY, a.y);
        }
        if (area && !(this.attr & (area < 0 ? 128 : 64))) return;
        if (!area && !(this.attr & 0x2000) && vertices.every(v =>
            (v.x >> 4) === (vertices[0].x >> 4) && (v.y >> 4) === (vertices[0].y >> 4) && v.w > this.oneDot * 512)) return;
        const cut = clipped !== raw && clipped.some(v => !raw.includes(v));
        if (cut) this.shared.clear();
        let added = 0;
        for (const v of clipped) if (!this.shared.has(v)) added++;
        if (this.vertices + added > 6144 || this.polygons.length >= 2048) {
            this.overflow = true;
            return;
        }
        this.vertices += added;
        if (this.primitive >= 2 && !cut) {
            this.shared.clear();
            for (const v of clipped) this.shared.add(v);
        }
        const alpha = (this.attr >>> 16) & 31, format = (this.texture >>> 26) & 7;
        const translucent = (alpha > 0 && alpha < 31) ||
            ((format === 1 || format === 6) && ((this.attr >>> 4) & 3) !== 1);
        this.polygons.push({ vertices, attr: this.attr, texture: this.texture, palette: this.palette,
            minY, maxY, translucent });
    }

    private vertex(op: number, a: number, b: number) {
        const v = this.coords;
        if (op === 0x23) { v[0] = a; v[1] = a >> 16; v[2] = b; }
        else if (op === 0x24 || op === 0x28) {
            for (let i = 0; i < 3; i++) {
                const value = ten(a >> (10 * i));
                v[i] = op === 0x24 ? value * 64 : v[i] + value;
            }
        } else {
            v[op === 0x27 ? 1 : 0] = a;
            v[op === 0x25 ? 1 : 2] = a >> 16;
        }
        if (this.primitive < 0) return;
        if ((this.texture >>> 30) === 3) this.texCoords(v[0], v[1], v[2]);
        const s = this.strip;
        s.push(this.transform(v[0], v[1], v[2]));
        if (s.length < 3 + (this.primitive & 1)) return;
        if (this.primitive === 2) {
            this.submit(this.odd ? [s[1], s[0], s[2]] : s);
            this.odd = !this.odd;
            s.shift();
        } else if (this.primitive === 3) {
            this.submit([s[0], s[1], s[3], s[2]]);
            s.splice(0, 2);
        } else {
            this.submit(s);
            s.length = 0;
        }
    }

    private box(p: Int32Array) {
        const corner = Array.from({length: 8}, (_, i) => this.transform(
            short(p[0] + (i & 1 ? p[1] >> 16 : 0)),
            short((p[0] >> 16) + (i & 2 ? p[2] : 0)),
            short(p[1] + (i & 4 ? p[2] >> 16 : 0))));
        const faces = [[0,1,3,2],[4,5,7,6],[0,1,5,4],[2,3,7,6],[0,2,6,4],[1,3,7,5]];
        this.boxInside = faces.some(face => clip(face.map(i => corner[i]), true).length > 0);
    }

    execute(op: number, p: Int32Array) {
        const a = p[0];
        if (op < 0x20) return this.matrices.execute(op, p);
        if (op >= 0x23 && op <= 0x28) return this.vertex(op, a, p[1]);
        switch (op) {
            case 0x20: this.color = a & 0x7fff; break;
            case 0x21: this.normal(a); break;
            case 0x22:
                this.s = this.rawS = short(a);
                this.t = this.rawT = a >> 16;
                if ((this.texture >>> 30) === 1) {
                    const m = this.matrices.texture;
                    this.s = short(dot(m, 0, this.rawS, this.rawT, 1, 1));
                    this.t = short(dot(m, 1, this.rawS, this.rawT, 1, 1));
                }
                break;
            case 0x29: this.pending = a; break;
            case 0x2a: this.texture = a; break;
            case 0x2b: this.palette = a & 8191; break;
            case 0x30: this.diffuse = a; if (a & 0x8000) this.color = a & 32767; break;
            case 0x31: this.specular = a; break;
            case 0x32: this.transformVector(a, this.lights[a >>> 30]); break;
            case 0x33: this.colors[a >>> 30] = a; break;
            case 0x34:
                for (let i = 0; i < 128; i++) this.shininess[i] = p[i >> 2] >> (8 * (i & 3));
                break;
            case 0x40:
                this.primitive = a & 3;
                this.odd = false;
                this.strip.length = 0;
                this.shared.clear();
                this.attr = this.pending;
                break;
            case 0x41: this.primitive = -1; break;
            case 0x60: this.viewport = a; break;
            case 0x70: this.box(p); break;
            case 0x71: {
                // POS_TEST also updates the source used by partial vertex commands.
                this.coords.set([a, a >> 16, p[1]]);
                const v = this.transform(this.coords[0], this.coords[1], this.coords[2]);
                this.position.set([v.x, v.y, v.z, v.w]);
                break;
            }
            case 0x72:
                for (let i = 0; i < 3; i++) {
                    const n = dot(this.matrices.direction, i, ten(a) * 8, ten(a >> 10) * 8, ten(a >> 20) * 8, 0);
                    this.vector[i] = (n << 19) >> 19; // signed with 12 fractional bits and no integer bits
                }
                break;
        }
    }
}
