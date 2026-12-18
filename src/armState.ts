export const N = 0x80000000, Z = 0x40000000, C = 0x20000000, V = 0x10000000;
export const Q = 0x08000000, I = 0x80, T = 0x20;
export const user = 0x10, fiq = 0x11, irq = 0x12, supervisor = 0x13, abort = 0x17, undef = 0x1b, system = 0x1f;

export function ror(value: number, shift: number) {
    return ((value >>> shift) | (value << (32 - shift))) >>> 0;
}

export function multiplyCycles(multiplier: number, signed = true) {
    const bits = signed && multiplier >>> 31 ? ~multiplier : multiplier;
    return bits >>> 24 ? 4 : bits >>> 16 ? 3 : bits >>> 8 ? 2 : 1;
}

function bank(mode: number) { return mode === system ? user : mode; }

// R0-R7 and R15 are shared. R8-R12 have a second bank only in FIQ.
// Keep the live bank in registers so ordinary ALU instructions never need a lookup.
export class ArmState {
    readonly registers = new Uint32Array(16);
    private readonly stacks = new Uint32Array(64);
    private readonly high = new Uint32Array(10);
    private readonly saved = new Uint32Array(32);
    protected status = 0xd3;
    protected shiftCarry = 0;

    get cpsr() { return this.status; }
    get thumb() { return !!(this.status & T); }
    protected get carry() { return (this.status >>> 29) & 1; }
    protected get mode() { return this.status & 31; }
    protected get spsr() { return bank(this.mode) === user ? this.status : this.saved[this.mode]; }

    constructor(readonly id: 9 | 7) {}

    set cpsr(value: number) { this.setStatus(value); }
    get userMode() { return this.mode === user; }

    protected setStatus(value: number) {
        const old = bank(this.mode), next = bank(value & 31);
        if (old !== next) {
            if (old === fiq || next === fiq) {
                for (let i = 0; i < 5; i++) {
                    this.high[(old === fiq ? 5 : 0) + i] = this.registers[i + 8];
                    this.registers[i + 8] = this.high[(next === fiq ? 5 : 0) + i];
                }
            }
            this.stacks[old * 2] = this.registers[13];
            this.stacks[old * 2 + 1] = this.registers[14];
            this.registers[13] = this.stacks[next * 2];
            this.registers[14] = this.stacks[next * 2 + 1];
        }
        this.status = value >>> 0;
    }

    protected writePsr(saved: boolean, fields: number, value: number) {
        let mask = fields & 8 ? (this.id === 9 ? 0xf8000000 : 0xf0000000) : 0;
        if ((fields & 1) && this.mode !== user) mask |= saved ? 0xff : 0xdf;
        if (saved) {
            if (bank(this.mode) !== user) this.saved[this.mode] = (this.spsr & ~mask) | (value & mask);
        } else this.setStatus((this.status & ~mask) | (value & mask));
    }

    protected readUser(reg: number) {
        if (reg >= 13 && reg < 15 && bank(this.mode) !== user) return this.stacks[user * 2 + reg - 13];
        if (reg >= 8 && reg <= 12 && this.mode === fiq) return this.high[reg - 8];
        return this.registers[reg];
    }

    protected writeUser(reg: number, value: number) {
        if (reg >= 13 && reg < 15 && bank(this.mode) !== user) this.stacks[user * 2 + reg - 13] = value;
        else if (reg >= 8 && reg <= 12 && this.mode === fiq) this.high[reg - 8] = value;
        else this.registers[reg] = value;
    }

    protected enterException(mode: number, link: number) {
        this.saved[mode] = this.status;
        this.setStatus((this.status & ~0x3f) | I | mode);
        this.registers[14] = link;
    }

    protected nz(value: number, zero = (value >>> 0) === 0) {
        this.status = ((this.status & ~(N | Z)) | (value & N) | (zero ? Z : 0)) >>> 0;
        return value >>> 0;
    }

    protected logical(value: number, carry: number) {
        this.status = (this.status & ~C) | (carry << 29);
        return this.nz(value);
    }

    // Subtraction uses a complemented right operand and the ARM no-borrow convention.
    protected add(left: number, right: number, carry = 0, flags = true) {
        const sum = (left >>> 0) + (right >>> 0) + carry;
        const result = sum >>> 0;
        if (flags) {
            const overflow = (left ^ result) & (right ^ result) & N;
            this.status = (this.status & ~(C | V)) | (sum > 0xffffffff ? C : 0) | (overflow ? V : 0);
            this.nz(result);
        }
        return result;
    }

    protected shift(value: number, type: number, amount: number, byRegister: boolean) {
        this.shiftCarry = this.carry;
        if (!amount) {
            if (byRegister || type === 0) return value;
            if (type === 3) { // RRX
                this.shiftCarry = value & 1;
                return ((value >>> 1) | (this.carry << 31)) >>> 0;
            }
            amount = 32;
        }
        switch (type) {
            case 0: // LSL
                this.shiftCarry = amount > 32 ? 0 : (value >>> (32 - amount)) & 1;
                return amount >= 32 ? 0 : (value << amount) >>> 0;
            case 1: // LSR
                this.shiftCarry = amount > 32 ? 0 : (value >>> (amount - 1)) & 1;
                return amount >= 32 ? 0 : value >>> amount;
            case 2: // ASR
                this.shiftCarry = (value >>> Math.min(31, amount - 1)) & 1;
                return (value >> Math.min(31, amount)) >>> 0;
            default:
                this.shiftCarry = (value >>> (amount - 1)) & 1;
                return ror(value, amount);
        }
    }
}
