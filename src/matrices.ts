// Row vectors and signed 20.12 matrices. Truncate once per dot product.
// Common operands fit exactly in a double. Preserve the low bits of large
// products as well, including when high terms cancel each other.
export function dot(m: Int32Array, i: number, x: number, y: number, z: number, w: number) {
    const a = x * m[i], b = y * m[i + 4], c = z * m[i + 8], d = w * m[i + 12];
    if (Math.abs(a) + Math.abs(b) + Math.abs(c) + Math.abs(d) < 2 ** 53) {
        return Math.floor((a + b + c + d) / 4096) | 0;
    }
    const sum = BigInt(x) * BigInt(m[i]) + BigInt(y) * BigInt(m[i + 4]) +
        BigInt(z) * BigInt(m[i + 8]) + BigInt(w) * BigInt(m[i + 12]);
    return Number(BigInt.asIntN(32, sum >> 12n));
}

function identity() {
    const m = new Int32Array(16);
    m[0] = m[5] = m[10] = m[15] = 4096;
    return m;
}

function product(a: Int32Array, b: Int32Array) {
    const result = new Int32Array(16);
    for (let r = 0; r < 16; r += 4) {
        for (let i = 0; i < 4; i++) result[r + i] = dot(b, i, a[r], a[r + 1], a[r + 2], a[r + 3]);
    }
    return result;
}

export class Matrices {
    private readonly current = [identity(), identity(), identity(), identity()];
    private readonly stacks = [1, 32, 32, 1].map(size => Array.from({length: size}, identity));
    private readonly level = new Uint8Array(4);
    private combined?: Int32Array;
    private error = false;
    mode = 0;

    get status() { return (this.level[1] & 31) << 8 | this.level[0] << 13 | (this.error ? 0x8000 : 0); }
    get clip() { return this.combined ??= product(this.current[1], this.current[0]); }
    get direction() { return this.current[2]; }
    get texture() { return this.current[3]; }

    acknowledge() {
        this.error = false;
        this.level[0] = this.level[3] = 0;
    }

    private stack(op: number, param: number) {
        const index = this.mode === 2 ? 1 : this.mode;
        const pair = index === 1, mask = pair ? 63 : 1;
        let address = this.level[index];
        if (op === 0x11) this.level[index] = (address + 1) & mask;
        else if (op === 0x12) {
            address = (address - (pair ? (param << 26) >> 26 : 1)) & mask;
            this.level[index] = address;
        } else address = pair ? param & 31 : 0;
        if (address >= (pair ? 31 : 1)) this.error = true;
        address &= mask >>> 1;
        // Position and direction always push, store and restore together.
        for (let i = index; i <= (pair ? 2 : index); i++) {
            if (op === 0x11 || op === 0x13) this.stacks[i][address].set(this.current[i]);
            else this.current[i].set(this.stacks[i][address]);
        }
    }

    execute(op: number, p: Int32Array) {
        if (op === 0x10) {
            this.mode = p[0] & 3;
            return;
        }
        if (this.mode !== 3) this.combined = undefined;
        if (op <= 0x14) return this.stack(op, p[0]);
        const m = identity();
        if (op === 0x16 || op === 0x18) m.set(p.subarray(0, 16));
        if (op === 0x17 || op === 0x19 || op === 0x1a) {
            const count = op === 0x1a ? 9 : 12;
            for (let i = 0; i < count; i++) m[i + Math.floor(i / 3)] = p[i];
        }
        if (op === 0x1b) for (let i = 0; i < 3; i++) m[i * 5] = p[i];
        if (op === 0x1c) m.set(p.subarray(0, 3), 12);
        const first = this.mode === 2 ? 1 : this.mode;
        for (let i = first; i <= (op === 0x1b ? first : this.mode); i++) {
            if (op <= 0x17) this.current[i].set(m);
            else this.current[i] = product(m, this.current[i]);
        }
    }
}
