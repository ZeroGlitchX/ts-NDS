import { inspectCard } from "./card.js";
import { Ipc, type CpuId, type Width } from "./ipc.js";

interface Origin {
    id: CpuId;
    tick: number;
    pc: number;
    opcode: number;
}

export interface Transaction {
    tick: number;
    cpu: CpuId;
    pc: number;
    opcode: number;
    kind: "fetch" | "read" | "write";
    address: number;
    width: Width;
    value: number;
    from9: number;
    from7: number;
}

export type Trace = (event: Transaction) => void;
export const hex = (n: number) => "0x" + n.toString(16).padStart(8, "0");

class Ram {
    readonly bytes: Uint8Array;
    readonly view: DataView;

    constructor(readonly base: number, length: number) {
        this.bytes = new Uint8Array(length);
        this.view = new DataView(this.bytes.buffer);
    }

    contains(address: number, length: number) {
        return address >= this.base && address - this.base <= this.bytes.length - length;
    }
}

export class Bus {
    readonly ipc = new Ipc();
    private readonly main = new Ram(0x02000000, 4 * 1024 * 1024);
    private readonly private7 = new Ram(0x03800000, 64 * 1024);

    constructor(private readonly trace?: Trace) {}

    private region(cpu: CpuId, address: number, length: number) {
        if (this.main.contains(address, length)) return this.main;
        if (cpu === 7 && this.private7.contains(address, length)) return this.private7;
        throw new Error(`ARM${cpu} unmapped RAM range at ${hex(address)} (${length} bytes)`);
    }

    loadCard(image: Uint8Array) {
        const { arm9, arm7 } = inspectCard(image, image.byteLength);
        const validate = (cpu: CpuId, program: typeof arm9) => {
            const { address, entry, size, offset } = program;
            if ((address | entry | size | offset) & 3) {
                throw new Error(`ARM${cpu} direct entry requires word-aligned ARM code`);
            }
            if (entry < address || entry - address > size - 4) {
                throw new Error(`ARM${cpu} entry ${hex(entry)} outside loaded program`);
            }
            return this.region(cpu, address, size);
        };

        // Validate both descriptors before touching RAM. Keep range arithmetic untruncated.
        const nine = validate(9, arm9), seven = validate(7, arm7);
        if (nine === seven && arm9.address < arm7.address + arm7.size && arm7.address < arm9.address + arm9.size) {
            throw new Error("ARM9 and ARM7 load destinations overlap");
        }
        nine.bytes.set(image.subarray(arm9.offset, arm9.offset + arm9.size), arm9.address - nine.base);
        seven.bytes.set(image.subarray(arm7.offset, arm7.offset + arm7.size), arm7.address - seven.base);
        return { arm9: arm9.entry, arm7: arm7.entry };
    }

    private record(cpu: Origin, kind: Transaction["kind"], address: number, width: Width, value: number) {
        this.trace?.({
            tick: cpu.tick, cpu: cpu.id, pc: cpu.pc, opcode: kind === "fetch" ? value : cpu.opcode,
            kind, address, width, value, from9: this.ipc.depth(9), from7: this.ipc.depth(7)
        });
    }

    // Debug reads are deliberately limited to RAM. Inspecting a FIFO must never pop it.
    peekWord(cpu: CpuId, address: number) {
        if (address & 3) throw new Error("Unaligned word at " + hex(address));
        const ram = this.region(cpu, address, 4);
        return ram.view.getUint32(address - ram.base, true);
    }

    fetch(cpu: Origin) {
        const value = this.peekWord(cpu.id, cpu.pc);
        this.record(cpu, "fetch", cpu.pc, 32, value);
        return value;
    }

    read(cpu: Origin, address: number, width: Width) {
        if (address & (width / 8 - 1)) throw new Error("Unaligned read at " + hex(address));
        let value: number;
        if (address >>> 24 === 4) value = this.ipc.read(cpu.id, address, width);
        else {
            const ram = this.region(cpu.id, address, width / 8);
            const offset = address - ram.base;
            value = width === 32 ? ram.view.getUint32(offset, true) : ram.view.getUint16(offset, true);
        }
        this.record(cpu, "read", address, width, value);
        return value;
    }

    write(cpu: Origin, address: number, width: Width, source: number) {
        if (address & (width / 8 - 1)) throw new Error("Unaligned write at " + hex(address));
        const value = width === 32 ? source >>> 0 : source & 0xffff;
        if (address >>> 24 === 4) this.ipc.write(cpu.id, address, width, value);
        else {
            const ram = this.region(cpu.id, address, width / 8);
            const offset = address - ram.base;
            if (width === 32) ram.view.setUint32(offset, value, true);
            else ram.view.setUint16(offset, value, true);
        }
        this.record(cpu, "write", address, width, value);
    }
}
