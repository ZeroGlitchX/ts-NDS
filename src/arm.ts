import { resumeWait, service } from "./services.js";
import { busy, hex, type Bus } from "./bus.js";
import { ArmState, I, T, C, N, Z, V, Q, irq, fiq, supervisor, undef, abort, multiplyCycles, ror } from "./armState.js";
import { ProtectionFault } from "./cp15.js";
import type { CpuId } from "./ipc.js";

function passes(condition: number, status: number) {
    if (condition === 14) return true; // AL
    const negative = !!(status & N), zero = !!(status & Z);
    const carry = !!(status & C), overflow = !!(status & V);
    let pass: boolean;
    switch (condition >>> 1) {
        case 0: pass = zero; break;                         // EQ / NE
        case 1: pass = carry; break;                        // CS / CC
        case 2: pass = negative; break;                     // MI / PL
        case 3: pass = overflow; break;                     // VS / VC
        case 4: pass = carry && !zero; break;               // HI / LS
        case 5: pass = negative === overflow; break;        // GE / LT
        case 6: pass = !zero && negative === overflow; break; // GT / LE
        default: return false;                              // NV on ARMv4T
    }
    return condition & 1 ? !pass : pass;
}

// Transfer codes follow Thumb format 8. Both instruction sets share the bus paths.
const STR = 0, STRH = 1, STRB = 2, LDRSB = 3, LDR = 4, LDRH = 5, LDRB = 6, LDRSH = 7;

// The ARMv4T decoder and register banks are shared in design with ts-GBA.
// DS memory, privileged operations and the two clocks are independent.
export class Arm extends ArmState {
    readonly r = this.registers.subarray(0, 15);
    opcode = 0;
    tick = 0;
    fiqLine = false;
    private pending = false;
    private pendingBlock?: { base: number; address: number; index: number };
    private cycles = 0;

    constructor(id: CpuId, public pc: number, readonly bus: Bus) { super(id); }

    private internalCycle(n = 1) { this.cycles += n; }

    private exception(mode: number, vector: number, link: number) {
        this.bus.synchronize();
        this.enterException(mode, link);
        if (mode === fiq) this.status = (this.status | 0x40) >>> 0;
        const target = (this.id === 9 ? this.bus.cp15.vectors : 0) + vector;
        this.bus.exception(this, target, this.status);
        return target;
    }

    // A stalled data access keeps the fetched instruction. IRQs are sampled only
    // at instruction boundaries, including when resuming from HALT.
    #issuedAt = 0;
    get issuedAt() { return this.#issuedAt; }

    step(stop = 0) {
        this.#issuedAt = this.tick;
        let target: number | undefined, fetched = this.pending;
        const size = this.thumb ? 2 : 4;
        this.cycles = 1;
        try {
            if (!fetched && this.fiqLine && !(this.status & 0x40)) {
                target = this.exception(fiq, 0x1c, this.pc + 4);
            } else if (!fetched && this.bus.io[this.id].irq && !(this.status & I)) {
                target = this.exception(irq, 0x18, this.pc + 4);
            } else {
                if (!fetched) this.opcode = this.bus.fetch(this, this.thumb ? 16 : 32, this.mode === irq);
                fetched = true;
                this.registers[15] = this.pc + 2 * size;
                if (size === 2) target = this.executeThumb(this.opcode);
                else {
                    target = this.executeArm(this.opcode);
                    if (stop && this.id === 9 && this.pc < 0x03000000 && !this.pending && target === undefined) {
                        target = this.continueArm(stop);
                    }
                }
            }
        } catch (error) {
            if (error === busy) {
                this.pending = fetched;
                throw error;
            }
            if (!(error instanceof ProtectionFault)) {
                const where = `ARM${this.id} tick ${this.tick + this.bus.peripherals.slept} PC ${hex(this.pc)}`;
                const op = fetched ? " opcode " + hex(this.opcode) : " fetch";
                throw new Error(`${where}${op} — ${(error as Error).message}`, { cause: error });
            }
            target = this.exception(abort, fetched ? 0x10 : 0x0c, this.pc + (fetched ? 8 : 4));
        }
        this.pending = false;
        if (target === undefined) this.pc = (this.pc + size) >>> 0;
        else {
            this.pc = (target & (this.thumb ? ~1 : ~3)) >>> 0;
            this.internalCycle(2);
        }
        this.tick += this.cycles * (this.id === 9 ? 1 : 2);
    }

    // Stay in the verified ITCM block or I-cache line. Read the live view
    // so ITCM stores are visible and cached code stays stale until invalidated.
    // Stop at the first branch, external grant, I/O or scheduled edge.
    private continueArm(stop: number) {
        const bus = this.bus, pc = this.pc;
        const user = this.userMode, view = bus.cp15.instructionRam(pc, user);
        if (!view || (pc & 3) || bus.waiting) return;
        const mask = view.byteLength - 1, end = (pc | Math.min(mask, 511)) - 3;
        const little = !bus.cp15.bigEndian;
        while (this.pc < end && !bus.reschedule && !bus.grantedRam && this.tick + this.cycles < stop) {
            this.tick += this.cycles;
            this.#issuedAt = this.tick;
            this.cycles = 1;
            this.pc += 4;
            bus.cp15.writeThrough = false; // Same reset as a normal instruction fetch.
            const r = this.registers;
            r[15] = this.pc + 8;
            const op = this.opcode = view.getUint32(this.pc & mask, little);
            const type = op >>> 20, rd = (op >>> 12) & 15, rn = (op >>> 16) & 15;
            // Common unconditional integer and table operations. Leave all
            // flag writes, PC loads, writeback and other shifts to the decoder.
            if (rd !== 15) {
                if ((type === 0xe08 || type === 0xe04) && !(op & 0x70)) {
                    const shift = (op >>> 7) & 31, word = r[op & 15];
                    this.shiftCarry = shift ? (word >>> (32 - shift)) & 1 : this.carry;
                    r[rd] = r[rn] + (type === 0xe08 ? word << shift : -(word << shift));
                    continue;
                }
                if ((type === 0xe24 || type === 0xe28) && !(op & 0xf00)) {
                    this.shiftCarry = this.carry;
                    r[rd] = r[rn] + (type === 0xe28 ? op & 255 : -(op & 255));
                    continue;
                }
                if (type === 0xe7d && !(op & 0xff0)) {
                    const address = (r[rn] + r[op & 15]) >>> 0;
                    this.shiftCarry = this.carry;
                    r[rd] = bus.cp15.localByte(address, user) ?? bus.read(this, address, 8);
                    this.cycles++;
                    continue;
                }
            }
            const target = this.executeArm(op);
            if (target !== undefined) return target;
        }
        return undefined;
    }

    private exchange(target: number) {
        this.status = ((this.status & ~T) | ((target & 1) << 5)) >>> 0;
        return target;
    }

    private loadPc(target: number) {
        return this.id === 9 && this.bus.cp15.interwork ? this.exchange(target) : target;
    }

    private restore() {
        this.bus.synchronize();
        if (this.mode === irq && this.bus.io[this.id].waitMask && (this.spsr & 31) !== irq) resumeWait(this);
        this.setStatus(this.spsr);
    }

    private softwareInterrupt() {
        if (this.bus.services) {
            const number = this.thumb ? this.opcode & 255 : (this.opcode >>> 16) & 255;
            this.internalCycle(service(this, number));
            return undefined;
        }
        return this.exception(supervisor, 8, this.pc + (this.thumb ? 2 : 4));
    }

    private undefinedInstruction() {
        return this.exception(undef, 4, this.pc + (this.thumb ? 2 : 4));
    }

    private breakpoint() {
        return this.id === 9 ? this.exception(abort, 0x0c, this.pc + 4) : this.undefinedInstruction();
    }

    private transfer(kind: number, rd: number, address: number, user = false) {
        const r = this.registers, bus = this.bus;
        const source = r[rd] + (rd === 15 && this.id === 7 ? 4 : 0);
        const word = (address & ~3) >>> 0, half = (address & ~1) >>> 0;
        address >>>= 0;
        switch (kind) {
            case STR: bus.write(this, word, 32, source, user); return undefined;
            case STRH: bus.write(this, half, 16, source, user); return undefined;
            case STRB: bus.write(this, address, 8, source, user); return undefined;
            case LDRSB: r[rd] = (bus.read(this, address, 8, false, user) << 24) >> 24; break;
            case LDR: r[rd] = ror(bus.read(this, word, 32, false, user), (address & 3) * 8); break;
            case LDRH:
                r[rd] = bus.read(this, half, 16, false, user);
                if (this.id === 7 && (address & 1)) r[rd] = ror(r[rd], 8);
                break;
            case LDRB: r[rd] = bus.read(this, address, 8, false, user); break;
            case LDRSH:
                r[rd] = this.id === 7 && (address & 1) ? (bus.read(this, address, 8) << 24) >> 24 :
                    (bus.read(this, half, 16) << 16) >> 16;
                break;
        }
        this.internalCycle();
        return rd === 15 ? this.loadPc(r[15]) : undefined;
    }

    private coprocessor(op: number) {
        this.bus.synchronize();
        if (this.id !== 9 || this.userMode || (op & 0xe00f10) !== 0xf10) return this.undefinedInstruction();
        const crn = (op >>> 16) & 15, crm = op & 15, op2 = (op >>> 5) & 7, rd = (op >>> 12) & 15;
        if (op & 0x100000) {
            const value = this.bus.cp15.read(crn, crm, op2);
            if (value === undefined) return this.undefinedInstruction();
            if (rd === 15) this.status = ((this.status & 0x0fffffff) | (value & 0xf0000000)) >>> 0;
            else this.registers[rd] = value;
        } else if (!this.bus.cp15.write(crn, crm, op2, this.registers[rd])) return this.undefinedInstruction();
        return undefined;
    }

    private saturate(value: number) {
        if ((value | 0) === value) return value;
        this.status = (this.status | Q) >>> 0;
        return value < 0 ? -0x80000000 : 0x7fffffff;
    }

    private saturatingAlu(op: number) {
        const r = this.registers, a = r[op & 15] | 0, b = r[(op >>> 16) & 15] | 0;
        const operand = op & 0x400000 ? this.saturate(b * 2) : b;
        r[(op >>> 12) & 15] = this.saturate(op & 0x200000 ? a - operand : a + operand);
    }

    private dspMultiply(op: number) {
        const r = this.registers, hi = (op >>> 16) & 15, lo = (op >>> 12) & 15;
        const rm = r[op & 15], rs = r[(op >>> 8) & 15], kind = (op >>> 21) & 3;
        const x = op & 32 ? rm >> 16 : (rm << 16) >> 16;
        const y = op & 64 ? rs >> 16 : (rs << 16) >> 16;
        const product = kind === 1 ? Math.floor((rm | 0) * y / 65536) : x * y;
        if (kind === 2) { // SMLALxy
            const sum = r[lo] + product;
            r[lo] = sum;
            r[hi] += Math.floor(sum / 0x100000000);
        } else if (kind === 3 || (kind === 1 && (op & 32))) r[hi] = product; // SMULxy / SMULWy
        else { // SMLAxy / SMLAWy set sticky Q on overflow but wrap the result.
            const result = product + (r[lo] | 0);
            if ((result | 0) !== result) this.status = (this.status | Q) >>> 0;
            r[hi] = result;
        }
        this.internalCycle();
    }

    private single(op: number, half: boolean) {
        const rd = (op >>> 12) & 15, rn = (op >>> 16) & 15;
        const load = !!(op & 0x100000), pre = !!(op & 0x1000000);
        const r = this.registers;
        let kind, offset, pair = false;
        if (half) {
            const type = (op >>> 5) & 3;
            pair = !load && type > 1;
            if (!type || (pair && (this.id === 7 || (rd & 1) || rd === 14))) return this.undefinedInstruction();
            kind = !load ? STRH : type === 1 ? LDRH : type === 2 ? LDRSB : LDRSH;
            offset = op & 0x400000 ? ((op >>> 4) & 0xf0) | (op & 15) : r[op & 15];
        } else {
            if ((op & 0x2000010) === 0x2000010) return this.undefinedInstruction();
            kind = (load ? LDR : STR) | ((op & 0x400000) ? 2 : 0);
            offset = op & 0x2000000 ? this.shift(r[op & 15], (op >>> 5) & 3, (op >>> 7) & 31, false) : op & 0xfff;
        }
        const adjusted = r[rn] + (op & 0x800000 ? offset : -offset);
        const address = pre ? adjusted : r[rn];
        if (pair) {
            const operation = op & 32 ? STR : LDR;
            this.transfer(operation, rd, address);
            this.transfer(operation, rd + 1, address + 4);
            if (!pre || (op & 0x200000)) r[rn] = adjusted;
            return undefined;
        }
        const target = this.transfer(kind, rd, address, !half && !pre && !!(op & 0x200000));
        if ((!pre || (op & 0x200000)) && !(load && rn === rd)) r[rn] = adjusted;
        return target;
    }

    private block(list: number, rn: number, load: boolean, up: boolean, pre: boolean, writeback: boolean, s: boolean) {
        // A hit on the first cache line can load rn before the next line
        // stalls. Retain the address and resume at the first unfinished word.
        const resume = this.pendingBlock;
        this.pendingBlock = undefined;
        const r = this.registers, base = resume?.base ?? r[rn];
        let count = 0;
        for (let bits = list; bits; bits &= bits - 1) count++;
        // Both adjust by 16 words for an empty list. Only ARM7 transfers PC.
        if (!list && this.id === 7) list = 0x8000;
        const end = base + (up ? 4 : -4) * (count || 16);
        const returns = load && !!(list & 0x8000);
        const userBank = s && !returns;
        if (userBank) this.bus.synchronize();
        let address = resume?.address ?? ((up ? base : end) + (pre === up ? 4 : 0));
        let sequential = !!resume, i = resume?.index ?? 0;
        try {
            for (; i < 16; i++) {
                if (!(list & (1 << i))) continue;
                if (load) {
                    const value = this.bus.read(this, (address & ~3) >>> 0, 32);
                    if (userBank) this.writeUser(i, value);
                    else r[i] = value;
                } else {
                    let value = userBank ? this.readUser(i) : r[i];
                    if (this.id === 7) {
                        if (i === 15) value = r[15] + (this.thumb ? 2 : 4);
                        else if (i === rn && writeback && sequential) value = end;
                    }
                    this.bus.write(this, (address & ~3) >>> 0, 32, value);
                }
                sequential = true;
                address += 4;
            }
        } catch (error) {
            if (error === busy && sequential) this.pendingBlock = { base, address, index: i };
            throw error;
        }
        const baseLoaded = load && (list & (1 << rn));
        if (writeback && (!baseLoaded || (this.id === 9 && (count === 1 || list >>> (rn + 1))))) r[rn] = end;
        if (load) this.internalCycle();
        if (!returns) return undefined;
        if (!s) return this.loadPc(r[15]);
        this.restore();
        return r[15];
    }

    private swap(op: number) {
        const r = this.registers, rd = (op >>> 12) & 15;
        const address = r[(op >>> 16) & 15], source = r[op & 15];
        const byte = !!(op & 0x400000), target = byte ? address : (address & ~3) >>> 0;
        const data = this.bus.read(this, target, byte ? 8 : 32);
        this.bus.write(this, target, byte ? 8 : 32, source);
        r[rd] = byte ? data : ror(data, (address & 3) * 8);
        this.internalCycle();
    }

    private multiply(op: number, long: boolean) {
        const r = this.registers, hi = (op >>> 16) & 15, lo = (op >>> 12) & 15;
        const a = r[op & 15], b = r[(op >>> 8) & 15];
        const accumulate = !!(op & 0x200000), signed = !!(op & 0x400000);
        this.internalCycle(this.id === 9 ? 1 + Number(long) :
            multiplyCycles(b, !long || signed) + Number(long) + Number(accumulate));
        if (long) {
            let result = BigInt(signed ? a | 0 : a) * BigInt(signed ? b | 0 : b);
            if (accumulate) result += (BigInt(r[hi]) << 32n) | BigInt(r[lo]);
            r[hi] = Number(result >> 32n);
            r[lo] = Number(result & 0xffffffffn);
        } else r[hi] = Math.imul(a, b) + (accumulate ? r[lo] : 0);
        if (op & 0x100000) this.nz(r[hi], !r[hi] && (!long || !r[lo]));
    }

    private dataProcessing(op: number) {
        const r = this.registers, rd = (op >>> 12) & 15, rn = (op >>> 16) & 15;
        const code = (op >>> 21) & 15, test = code >= 8 && code <= 11;
        const flags = !!(op & 0x100000) && (test || rd !== 15);
        let a = r[rn], b;
        if (op & 0x2000000) {
            const rotation = (op >>> 7) & 30;
            b = ror(op & 0xff, rotation);
            this.shiftCarry = rotation ? b >>> 31 : this.carry;
        } else {
            const rm = op & 15, byRegister = !!(op & 16);
            const amount = byRegister ? r[(op >>> 8) & 15] & 255 : (op >>> 7) & 31;
            let source = r[rm];
            if (byRegister) {
                this.internalCycle();
                if (rm === 15) source = (source + 4) >>> 0;
                if (rn === 15) a = (a + 4) >>> 0;
            }
            b = this.shift(source, (op >>> 5) & 3, amount, byRegister);
        }
        let value: number;
        switch (code) {
            case 0: case 8: value = a & b; break; // AND / TST
            case 1: case 9: value = a ^ b; break; // EOR / TEQ
            case 2: case 10: value = this.add(a, ~b, 1, flags); break; // SUB / CMP
            case 3: value = this.add(b, ~a, 1, flags); break;
            case 4: case 11: value = this.add(a, b, 0, flags); break; // ADD / CMN
            case 5: value = this.add(a, b, this.carry, flags); break;
            case 6: value = this.add(a, ~b, this.carry, flags); break;
            case 7: value = this.add(b, ~a, this.carry, flags); break;
            case 12: value = a | b; break;
            case 13: value = b; break;
            case 14: value = a & ~b; break;
            default: value = ~b;
        }
        if (flags && (code < 2 || code === 8 || code === 9 || code >= 12)) this.logical(value, this.shiftCarry);
        if (test) {
            // ARM7 test encodings with Rd=PC transfer SPSR without branching.
            if (this.id === 7 && rd === 15) this.restore();
            return undefined;
        }
        if (rd === 15) {
            if (op & 0x100000) this.restore();
            return value;
        }
        r[rd] = value;
        return undefined;
    }

    private executeArm(op: number): number | undefined {
        const r = this.registers;
        if (this.id === 9 && op >>> 28 === 15) {
            if ((op & 0xe000000) === 0xa000000) { // BLX immediate
                r[14] = r[15] - 4;
                return this.exchange((r[15] + ((op << 8) >> 6) + ((op >>> 23) & 2)) | 1);
            }
            if ((op & 0xd70f000) === 0x550f000) return; // PLD hint
            return this.undefinedInstruction();
        }
        if (!passes(op >>> 28, this.status)) return;
        switch ((op >>> 25) & 7) {
            case 0: case 1: {
                if ((op & 0x0ffffff0) === 0x012fff10) return this.exchange(r[op & 15]);
                if (this.id === 9) {
                    if ((op & 0x0ffffff0) === 0x012fff30) {
                        const target = r[op & 15];
                        r[14] = r[15] - 4;
                        return this.exchange(target);
                    }
                    if ((op & 0x0fff0ff0) === 0x016f0f10) {
                        r[(op >>> 12) & 15] = Math.clz32(r[op & 15]);
                        return;
                    }
                    if ((op & 0x0ff000f0) === 0x01200070) return this.breakpoint();
                    if ((op & 0x0f900ff0) === 0x01000050) { this.saturatingAlu(op); return; }
                    if ((op & 0x0f900090) === 0x01000080) { this.dspMultiply(op); return; }
                }
                if ((op & 0x0fbf0fff) === 0x010f0000) {
                    r[(op >>> 12) & 15] = op & 0x400000 ? this.spsr : this.status;
                    return;
                }
                if ((op & 0x0fb0fff0) === 0x0120f000 || (op & 0x0fb0f000) === 0x0320f000) {
                    const value = op & 0x2000000 ? ror(op & 255, (op >>> 7) & 30) : r[op & 15];
                    this.bus.synchronize();
                    this.writePsr(!!(op & 0x400000), (op >>> 16) & 15, value);
                    return;
                }
                if ((op & 0x0fc000f0) === 0x00000090) { this.multiply(op, false); return; }
                if ((op & 0x0f8000f0) === 0x00800090) { this.multiply(op, true); return; }
                if ((op & 0x0fb00ff0) === 0x01000090) { this.swap(op); return; }
                if ((op & 0x02000090) === 0x90) return this.single(op, true);
                if ((op & 0x01900000) === 0x01000000) return this.undefinedInstruction();
                return this.dataProcessing(op);
            }
            case 2: case 3: return this.single(op, false);
            case 4:
                return this.block(op & 0xffff, (op >>> 16) & 15, !!(op & 0x100000), !!(op & 0x800000),
                    !!(op & 0x1000000), !!(op & 0x200000), !!(op & 0x400000));
            case 5:
                if (op & 0x1000000) r[14] = r[15] - 4;
                return r[15] + ((op << 8) >> 6);
            case 7:
                return op & 0x1000000 ? this.softwareInterrupt() : this.coprocessor(op);
            default: return this.undefinedInstruction();
        }
    }

    private thumbAlu(op: number) {
        const r = this.registers, rd = op & 7;
        const a = r[rd], b = r[(op >>> 3) & 7], code = (op >>> 6) & 15;
        switch (code) {
            case 0: r[rd] = this.nz(a & b); break;
            case 1: r[rd] = this.nz(a ^ b); break;
            case 2: case 3: case 4: case 7: {
                this.internalCycle();
                const value = this.shift(a, code === 7 ? 3 : code - 2, b & 255, true);
                r[rd] = this.logical(value, this.shiftCarry);
                break;
            }
            case 5: r[rd] = this.add(a, b, this.carry); break;
            case 6: r[rd] = this.add(a, ~b, this.carry); break;
            case 8: this.nz(a & b); break;
            case 9: r[rd] = this.add(0, ~b, 1); break;
            case 10: this.add(a, ~b, 1); break;
            case 11: this.add(a, b); break;
            case 12: r[rd] = this.nz(a | b); break;
            case 13:
                this.internalCycle(this.id === 9 ? 1 : multiplyCycles(a));
                r[rd] = this.nz(Math.imul(a, b));
                break;
            case 14: r[rd] = this.nz(a & ~b); break;
            case 15: r[rd] = this.nz(~b); break;
        }
    }

    private executeThumb(op: number): number | undefined {
        const r = this.registers, rd = op & 7, rs = (op >>> 3) & 7, rn = (op >>> 8) & 7;
        const imm = op & 255, offset = (op >>> 6) & 31;
        switch (op >>> 12) {
            case 0: case 1:
                if (op < 0x1800) {
                    const result = this.shift(r[rs], op >>> 11, offset, false);
                    r[rd] = this.logical(result, this.shiftCarry);
                } else {
                    const value = op & 0x400 ? offset & 7 : r[offset & 7];
                    r[rd] = op & 0x200 ? this.add(r[rs], ~value, 1) : this.add(r[rs], value);
                }
                return;
            case 2:
                if (op & 0x800) this.add(r[rn], ~imm, 1);
                else r[rn] = this.nz(imm);
                return;
            case 3:
                r[rn] = op & 0x800 ? this.add(r[rn], ~imm, 1) : this.add(r[rn], imm);
                return;
            case 4: {
                if (op & 0x800) return this.transfer(LDR, rn, (r[15] & ~3) + imm * 4);
                if (!(op & 0x400)) { this.thumbAlu(op); return; }
                const dst = rd | ((op >>> 4) & 8), src = (op >>> 3) & 15;
                switch ((op >>> 8) & 3) {
                    case 0: r[dst] += r[src]; break;
                    case 1: this.add(r[dst], ~r[src], 1); return;
                    case 2: r[dst] = r[src]; break;
                    case 3: {
                        const target = r[src];
                        if (op & 0x80) {
                            if (this.id === 7) return this.undefinedInstruction();
                            r[14] = (r[15] - 2) | 1;
                        }
                        return this.exchange(target);
                    }
                }
                return dst === 15 ? r[15] : undefined;
            }
            case 5: return this.transfer((op >>> 9) & 7, rd, r[rs] + r[offset & 7]);
            case 6: case 7:
                return this.transfer(((op >>> 9) & 4) | ((op >>> 11) & 2), rd, r[rs] + offset * (op & 0x1000 ? 1 : 4));
            case 8: return this.transfer(op & 0x800 ? LDRH : STRH, rd, r[rs] + offset * 2);
            case 9: return this.transfer(op & 0x800 ? LDR : STR, rn, r[13] + imm * 4);
            case 10:
                r[rn] = (op & 0x800 ? r[13] : r[15] & ~3) + imm * 4;
                return;
            case 11: {
                if ((op & 0xff00) === 0xbe00) return this.breakpoint();
                if ((op & 0xff00) === 0xb000) {
                    r[13] += (op & 0x7f) * (op & 0x80 ? -4 : 4);
                    return;
                }
                if ((op & 0xf600) !== 0xb400) return this.undefinedInstruction();
                const pop = !!(op & 0x800);
                const extra = op & 0x100 ? (pop ? 0x8000 : 0x4000) : 0;
                return this.block(imm | extra, 13, pop, pop, !pop, true, false);
            }
            case 12: return this.block(imm, rn, !!(op & 0x800), true, false, true, false);
            case 13: {
                const cond = (op >>> 8) & 15;
                if (cond === 15) return this.softwareInterrupt();
                if (cond === 14) return this.undefinedInstruction();
                return passes(cond, this.status) ? r[15] + ((imm << 24) >> 23) : undefined;
            }
            case 14:
                if (op & 0x800) { // Thumb BLX suffix
                    if (this.id === 7 || (op & 1)) return this.undefinedInstruction();
                    const target = r[14] + (op & 0x7ff) * 2;
                    r[14] = (r[15] - 2) | 1;
                    return this.exchange(target & ~3);
                }
                return r[15] + ((op << 21) >> 20);
            default: // BL prefix and suffix are separate instructions.
                if (!(op & 0x800)) {
                    r[14] = r[15] + ((op << 21) >> 9);
                    return;
                }
                const target = r[14] + (op & 0x7ff) * 2;
                r[14] = (r[15] - 2) | 1;
                return target;
        }
    }
}
