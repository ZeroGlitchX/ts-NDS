import { hex, type Bus } from "./bus.js";
import type { CpuId } from "./ipc.js";

const negative = 0x80000000, zero = 0x40000000, carry = 0x20000000;

// Shared ARM-state subset. Each processor owns its own register file and clock.
export class Arm {
    readonly r = new Uint32Array(15);
    cpsr = 0xd3; // Supervisor, ARM state, IRQ and FIQ masked for the direct-entry probe.
    opcode = 0;
    tick = 0;

    constructor(readonly id: CpuId, public pc: number) {}

    private operand(n: number) {
        return n === 15 ? (this.pc + 8) >>> 0 : this.r[n];
    }

    private execute(bus: Bus) {
        const op = this.opcode;
        const next = (this.pc + 4) >>> 0;
        const condition = op >>> 28;
        if (condition !== 14) {
            if (condition > 1) throw new Error("Unsupported ARM condition");
            if ((condition === 0) !== !!(this.cpsr & zero)) return next; // EQ / NE
        }

        // B with sign-extended imm24, relative to the architectural PC.
        if ((op & 0x0f000000) === 0x0a000000) return (this.pc + 8 + ((op << 8) >> 6)) >>> 0;

        const rn = (op >>> 16) & 15, rd = (op >>> 12) & 15;
        if (rd === 15) throw new Error("Unsupported ARM write or transfer of PC");

        // Immediate data processing. A zero rotate preserves the old shifter carry.
        if ((op & 0x0e000000) === 0x02000000) {
            const rotate = ((op >>> 8) & 15) * 2, byte = op & 255;
            const immediate = (byte >>> rotate) | (byte << (32 - rotate));
            switch ((op >>> 20) & 31) {
                case 0x1a: // MOV
                    if (rn !== 0) break;
                    this.r[rd] = immediate;
                    return next;
                case 0x08: // ADD
                    this.r[rd] = this.operand(rn) + immediate;
                    return next;
                case 0x11: { // TST
                    if (rd !== 0) break;
                    const result = this.operand(rn) & immediate;
                    const c = rotate ? (immediate >>> 2) & carry : this.cpsr & carry;
                    this.cpsr = ((this.cpsr & ~(negative | zero | carry)) |
                        (result & negative) | (result === 0 ? zero : 0) | c) >>> 0;
                    return next;
                }
            }
        }

        // Pre-indexed immediate offsets, no writeback. Halfword immediates are split.
        const half = (op & 0x0f6000f0) === 0x014000b0;
        if (half || (op & 0x0f600000) === 0x05000000) {
            const offset = half ? ((op >>> 4) & 0xf0) | (op & 15) : op & 0xfff;
            const address = (this.operand(rn) + (op & 0x800000 ? offset : -offset)) >>> 0;
            const width = half ? 16 : 32;
            if (op & 0x100000) this.r[rd] = bus.read(this, address, width);
            else bus.write(this, address, width, this.r[rd]);
            return next;
        }
        throw new Error("Unsupported ARM opcode");
    }

    step(bus: Bus) {
        let fetched = false;
        try {
            this.opcode = bus.fetch(this);
            fetched = true;
            this.pc = this.execute(bus);
            this.tick += this.id === 9 ? 1 : 2;
        } catch (error) {
            const where = `ARM${this.id} tick ${this.tick} PC ${hex(this.pc)}`;
            const op = fetched ? " opcode " + hex(this.opcode) : " fetch";
            throw new Error(`${where}${op} — ${(error as Error).message}`, { cause: error });
        }
    }
}
