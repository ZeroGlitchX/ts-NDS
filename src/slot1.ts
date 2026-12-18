import { Backup, saveSize } from "./backup.js";
import { merge, type CpuIo } from "./devices.js";
import type { CpuId, Width } from "./ipc.js";

// The direct-boot interface sees the card's decoded command/data stream.
// Keep the command byte order separate from the little-endian data port.
export class Slot1 {
    private image = new Uint8Array(0);
    private readonly command = new DataView(new ArrayBuffer(8));
    private readonly exmem = { 7: 0, 9: 0 };
    private aux = 0;
    private control = 0;
    private opcode = 0;
    private address = 0;
    private remaining = 0;
    private data = 0;
    private block = 0;
    private romDeadline = Infinity;
    private spiDeadline = Infinity;
    private pending = 0;
    private response = 0;
    backup = new Backup(0);

    get deadline() { return Math.min(this.romDeadline, this.spiDeadline, this.backup.deadline); }
    chipId = 0;

    constructor(private readonly io: Record<CpuId, CpuIo>) {}

    insert(image: Uint8Array, save?: Uint8Array) {
        this.backup = new Backup(saveSize(image) || save?.length || 0, save);
        this.image = new Uint8Array(image);
        // A synthetic manufacturer and size code for the direct-entry model.
        const size = Math.min(512, Math.max(1, (128 << Math.min(12, image[0x14])) >> 10));
        this.chipId = 0xc2 | ((size <= 128 ? size - 1 : 0x100 - size / 256) << 8);
    }

    get content() { return this.image; }

    get owner(): CpuId { return this.exmem[9] & 0x800 ? 7 : 9; }

    // The original DS has an empty second socket in this profile. EXMEMCNT
    // bit 7 selects its owner independently of the DS card in bit 11.
    emptySlot(cpu: CpuId, address: number, width: Width) {
        if (cpu !== (this.exmem[9] & 128 ? 7 : 9)) return 0;
        if (address >= 0x0a000000) return 0xffffffff >>> (32 - width);
        const half = (address >>> 1) & 0xffff;
        if (width === 8) return (half >>> ((address & 1) * 8)) & 255;
        return width === 16 ? half : (half | (half + 1) << 16) >>> 0;
    }

    private start(tick: number) {
        const op = this.command.getUint8(0);
        if (![0, 0x90, 0x9f, 0xb7, 0xb8].includes(op)) {
            throw new Error("Unsupported Slot-1 command 0x" + op.toString(16));
        }
        if (this.control & 0x40000000) throw new Error("Unsupported Slot-1 ROM write");
        this.opcode = op;
        this.address = op === 0xb7 ? this.command.getUint32(1, false) : 0;
        if (op === 0xb7 && this.address < 0x8000) this.address = 0x8000 | (this.address & 511);
        const code = (this.control >>> 24) & 7;
        this.remaining = code === 7 ? 4 : code ? 256 << code : 0;
        this.block = 0;
        this.control |= 0x80000000;
        this.romDeadline = tick + (8 + (this.control & 0x1fff) + (this.remaining ? 4 + this.gap : 0)) * this.period;
    }

    private get period() { return this.control & 0x08000000 ? 16 : 10; }
    private get gap() { return (this.control >>> 16) & 63; }

    private readByte() {
        const at = this.address;
        this.address = ((at & ~4095) | ((at + 1) & 4095)) >>> 0;
        return this.image[this.opcode === 0 ? at & 511 : at] ?? 0xff;
    }

    advance(tick: number) {
        this.backup.advance(tick);
        if (tick >= this.spiDeadline) {
            this.response = this.backup.exchange(this.pending);
            if (!(this.aux & 64)) this.backup.deselect(this.spiDeadline);
            this.spiDeadline = Infinity;
        }
        if (tick < this.romDeadline) return;
        this.romDeadline = Infinity;
        if (!this.remaining) return this.complete();
        if (this.opcode === 0x9f) this.data = 0xffffffff;
        else if (this.opcode === 0x90 || this.opcode === 0xb8) this.data = this.chipId;
        else this.data = (this.readByte() | this.readByte() << 8 | this.readByte() << 16 | this.readByte() << 24) >>> 0;
        this.control |= 0x800000;
        this.io[this.owner].triggerDma(this.owner === 9 ? 5 : 2);
    }

    private complete() {
        this.control &= 0x7fffffff;
        if (this.aux & 0x4000) this.io[this.owner].raise(19);
    }

    access(cpu: CpuId, offset: number, width: Width, tick: number, value?: number) {
        const reg = offset & ~3;
        if (reg === 0x204) {
            const old = this.owner;
            if (value !== undefined) {
                const mask = cpu === 9 ? 0xe8ff : 0x7f;
                this.exmem[cpu] = merge(this.exmem[cpu], offset, width, value) & mask;
                if (this.owner !== old && (this.control & 0x800000)) {
                    this.io[this.owner].triggerDma(this.owner === 9 ? 5 : 2);
                }
            }
            return (this.exmem[9] & 0xff80) | (this.exmem[cpu] & 127);
        }
        if (cpu !== this.owner) return 0;
        if (reg === 0x1a0) {
            if (value !== undefined && this.spiDeadline === Infinity) {
                const next = merge(this.aux, offset, width, value);
                this.aux = next & 0xe043;
                if ((this.aux & 0xa000) !== 0xa000) this.backup.deselect(tick);
                else if (offset === 0x1a2 || width === 32) {
                    this.pending = (next >>> 16) & 255;
                    this.spiDeadline = tick + (128 << (this.aux & 3));
                }
            }
            return this.aux | (this.spiDeadline < Infinity ? 128 : 0) | (this.response << 16);
        }
        if (reg === 0x1a4) {
            if (value !== undefined && !(this.control >>> 31)) {
                const next = merge(this.control, offset, width, value);
                this.control = (next & 0x7f7f7fff) | (this.control & 0x20000000);
                if ((next >>> 31) && (this.aux & 0xa000) === 0x8000) this.start(tick);
            }
            return this.control;
        }
        if (reg === 0x1a8 || reg === 0x1ac) {
            const at = reg - 0x1a8, prev = this.command.getUint32(at, true);
            if (value !== undefined) this.command.setUint32(at, merge(prev, offset, width, value), true);
            return prev;
        }
        if (reg === 0x100010 && value === undefined) {
            // No new word is scheduled until the owner consumes this one.
            if (width === 32 && (this.control & 0x800000)) {
                this.control &= ~0x800000;
                this.remaining -= 4;
                this.block += 4;
                if (this.remaining) this.romDeadline = tick + this.period * (4 + (this.block % 512 ? 0 : this.gap));
                else this.complete();
            }
            return this.data;
        }
        throw new Error("Unsupported Slot-1 port 0x" + offset.toString(16));
    }
}
