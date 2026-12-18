import type { CpuId, Width } from "./ipc.js";

// Registers are little endian. Merge only the strobed lanes, including on W1C writes.
function lanes(offset: number, width: Width) {
    return (0xffffffff >>> (32 - width)) << ((offset & 3) * 8);
}

export function merge(old: number, offset: number, width: Width, value: number) {
    const mask = lanes(offset, width);
    return ((old & ~mask) | ((value << ((offset & 3) * 8)) & mask)) >>> 0;
}

const periods = [2, 128, 512, 2048];

class Timer {
    reload = 0;
    control = 0;
    counter = 0;
    private last = 0;

    private get period() { return periods[this.control & 3]; }
    get deadline() {
        if ((this.control & 0x84) !== 0x80) return Infinity;
        return this.last + (0x10000 - this.counter) * this.period;
    }

    write(index: number, offset: number, width: Width, value: number, tick: number) {
        const next = merge(this.reload | (this.control << 16), offset, width, value);
        this.reload = next & 0xffff;
        const old = this.control;
        this.control = (next >>> 16) & (index ? 0xc7 : 0xc3);
        if ((this.control ^ old) & 0x87) this.last = tick;
        if ((this.control & 0x80) && !(old & 0x80)) this.counter = this.reload;
    }

    // Propagate the actual number of overflows, even across long idle intervals.
    advance(tick: number, carries: number) {
        if (!(this.control & 0x80)) return 0;
        const chain = !!(this.control & 4);
        const increments = chain ? carries : Math.floor((tick - this.last) / this.period);
        if (!chain) this.last += increments * this.period;
        this.counter += increments;
        if (this.counter < 0x10000) return 0;
        const excess = this.counter - 0x10000, span = 0x10000 - this.reload;
        this.counter = this.reload + excess % span;
        return 1 + Math.floor(excess / span);
    }
}

export class Dma {
    source = 0;
    destination = 0;
    control = 0;
    private src = 0;
    private dst = 0;
    private remaining = 0;
    private burst = 0;
    data: number | undefined;

    constructor(private readonly cpu: CpuId, readonly index: number) {}

    private get srcMask() { return this.cpu === 7 && this.index === 0 ? 0x07ffffff : 0x0fffffff; }
    private get dstMask() { return this.cpu === 7 && this.index !== 3 ? 0x07ffffff : 0x0fffffff; }
    private get countMask() { return this.cpu === 9 ? 0x1fffff : this.index === 3 ? 0xffff : 0x3fff; }
    private get trigger() { return (this.control >>> (this.cpu === 9 ? 27 : 28)) & (this.cpu === 9 ? 7 : 3); }
    get width(): Width { return this.control & (1 << 26) ? 32 : 16; }
    get active() { return this.remaining > 0 && (this.trigger !== 7 || this.burst > 0); }
    get address() { return (this.data === undefined ? this.src : this.dst) & -(this.width / 8); }

    read(register: number) {
        return register === 0 ? this.source : register === 1 ? this.destination : this.control;
    }

    write(register: number, offset: number, width: Width, value: number) {
        const next = merge(this.read(register), offset, width, value);
        if (register === 0) this.source = next & this.srcMask;
        else if (register === 1) this.destination = next & this.dstMask;
        else {
            const wasEnabled = this.control >>> 31;
            this.control = this.cpu === 9 ? next : (next & (0xf7e00000 | this.countMask)) >>> 0;
            if (!(this.control >>> 31)) {
                this.remaining = 0;
                this.data = undefined;
            } else if (!wasEnabled) {
                this.src = this.source;
                this.dst = this.destination;
                this.start(0);
            }
        }
    }

    start(event: number) {
        if (this.active || !(this.control >>> 31) || this.trigger !== event) return;
        // Geometry requests are bursts of up to 112 words. Keep the
        // transfer count and both pointers during the gap between bursts.
        if (event === 7) this.burst = 112;
        if (!this.remaining) this.remaining = (this.control & this.countMask) || (this.countMask + 1);
    }

    stop(event: number) {
        if (this.trigger === event) this.write(2, 0, 32, this.control & 0x7fffffff);
    }

    finishWrite() {
        this.data = undefined;
        const bytes = this.width / 8, dstMode = (this.control >>> 21) & 3, srcMode = (this.control >>> 23) & 3;
        this.src = (this.src + (srcMode === 2 ? 0 : srcMode === 1 ? -bytes : bytes)) & this.srcMask;
        this.dst = (this.dst + (dstMode === 2 ? 0 : dstMode === 1 ? -bytes : bytes)) & this.dstMask;
        if (this.trigger === 7) this.burst--;
        if (--this.remaining) return false;
        if (this.trigger && (this.control & (1 << 25))) {
            if (dstMode === 3) this.dst = this.destination;
        } else this.control &= 0x7fffffff;
        return !!(this.control & (1 << 30));
    }
}

// One instance per processor. IE gates wake independently of CPSR.I.
export class CpuIo {
    ime = 0;
    ie = 0;
    flags = 0;
    halted = false;
    waitMask = 0;
    geometryRequest = false;
    geometryIrq = false;
    readonly dma: Dma[];
    readonly timers = [new Timer(), new Timer(), new Timer(), new Timer()];
    readonly fill = new Uint32Array(4);
    deadline = Infinity;

    constructor(readonly id: CpuId) {
        this.dma = Array.from({ length: 4 }, (_, i) => new Dma(id, i));
    }

    get irq() { return !!(this.ime && (this.ie & this.flags)); }
    get wake() { return this.id === 9 ? this.irq : !!(this.ie & this.flags); }
    raise(bit: number) { this.flags |= 1 << bit; }

    get activeDma() {
        for (const channel of this.dma) {
            if (this.geometryRequest && !channel.active) channel.start(7);
            if (channel.active) return channel;
        }
        return undefined;
    }

    triggerDma(event: number) {
        for (const channel of this.dma) channel.start(event);
    }

    advance(tick: number) {
        let carries = 0;
        this.deadline = Infinity;
        for (let i = 0; i < 4; i++) {
            const timer = this.timers[i];
            carries = timer.advance(tick, carries);
            if (carries && (timer.control & 0x40)) this.raise(3 + i);
            this.deadline = Math.min(this.deadline, timer.deadline);
        }
    }

    access(offset: number, width: Width, tick: number, value?: number) {
        const reg = offset & ~3;
        if (reg >= 0xb0 && reg < 0xe0) {
            const n = (reg - 0xb0) / 4;
            const dma = this.dma[Math.floor(n / 3)];
            if (value !== undefined) dma.write(n % 3, offset, width, value);
            return dma.read(n % 3);
        }
        if (reg >= 0xe0 && reg < 0xf0 && this.id === 9) {
            const i = (reg - 0xe0) >> 2;
            if (value !== undefined) this.fill[i] = merge(this.fill[i], offset, width, value);
            return this.fill[i];
        }
        // Read-only compatibility model for the unused space between DMAFILL and TM0.
        if (this.id === 9 && reg >= 0xf0 && reg < 0x100 && value === undefined) return 0;
        if (reg >= 0x100 && reg < 0x110) {
            const i = (reg - 0x100) >> 2, timer = this.timers[i];
            this.advance(tick);
            if (value !== undefined) {
                timer.write(i, offset, width, value, tick);
                this.advance(tick);
            }
            return timer.counter | (timer.control << 16);
        }
        switch (reg) {
            case 0x208:
                if (value !== undefined) this.ime = merge(this.ime, offset, width, value) & 1;
                return this.ime;
            case 0x210:
                if (value !== undefined) this.ie = merge(this.ie, offset, width, value) &
                    (this.id === 9 ? 0x003f3f7f : 0x01df3fff);
                return this.ie;
            case 0x214:
                if (value !== undefined) this.flags &= ~merge(0, offset, width, value);
                if (this.geometryIrq) this.raise(21);
                return this.flags;
        }
        throw new Error("Unmapped ARM" + this.id + " I/O offset 0x" + offset.toString(16));
    }
}

// Both units latch a new deadline on every input write. Results remain stable until completion.
export class MathUnit {
    private readonly words = new Uint32Array(16);
    private divEnd = Infinity;
    private sqrtEnd = Infinity;
    get deadline() { return Math.min(this.divEnd, this.sqrtEnd); }

    access(offset: number, width: Width, tick: number, value?: number) {
        const i = (offset - 0x280) >> 2, w = this.words;
        this.advance(tick);
        if (value !== undefined) {
            const next = merge(w[i], offset, width, value);
            if (i === 0 || (i >= 4 && i <= 7)) {
                if (i !== 0) w[i] = next;
                w[0] = 0x8000 | ((i === 0 ? next : w[0]) & 3) | (w[6] || w[7] ? 0 : 0x4000);
                this.divEnd = tick + (w[0] & 3 ? 68 : 36);
            } else if (i === 12 || i >= 14) {
                if (i !== 12) w[i] = next;
                w[12] = 0x8000 | ((i === 12 ? next : w[12]) & 1);
                this.sqrtEnd = tick + 26;
            }
        }
        return w[i];
    }

    private operand(i: number, wide: boolean) {
        return wide ? (BigInt(this.words[i + 1] | 0) << 32n) | BigInt(this.words[i]) : BigInt(this.words[i] | 0);
    }

    private result(i: number, value: bigint) {
        this.words[i] = Number(value & 0xffffffffn);
        this.words[i + 1] = Number(value >> 32n);
    }

    advance(tick: number) {
        const w = this.words;
        if (tick >= this.divEnd) {
            const mode = w[0] & 3, n = this.operand(4, !!mode), d = this.operand(6, mode === 2);
            let q = d ? n / d : n < 0n ? 1n : -1n;
            // 32-bit DIV0 inverts the sign extension. BigInt already gives +2^31 for INT_MIN/-1.
            if (!d && !mode) q ^= 0xffffffff00000000n;
            this.result(8, q);
            this.result(10, d ? n % d : n);
            w[0] &= ~0x8000;
            this.divEnd = Infinity;
        }
        if (tick >= this.sqrtEnd) {
            const n = BigInt.asUintN(w[12] & 1 ? 64 : 32, this.operand(14, !!(w[12] & 1)));
            let root = 0n;
            for (let bit = 1n << 31n; bit; bit >>= 1n) {
                const candidate = root | bit;
                if (candidate * candidate <= n) root = candidate;
            }
            w[13] = Number(root);
            w[12] &= ~0x8000;
            this.sqrtEnd = Infinity;
        }
    }
}
