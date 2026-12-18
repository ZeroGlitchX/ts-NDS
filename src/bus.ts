import { Video } from "./video.js";
import { Cp15 } from "./cp15.js";
import { CpuIo, MathUnit, merge } from "./devices.js";
import { inspectCard } from "./card.js";
import { Ipc, type CpuId, type Width } from "./ipc.js";

export interface Origin {
    userMode?: boolean;
    dma?: number;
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
    kind: "fetch" | "read" | "write" | "stall" | "exception";
    dma?: number;
    until?: number;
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

// A losing master retries its pending access, without publishing any data.
export const busy = Symbol("main RAM busy");

export class Bus {
    readonly io = {9: new CpuIo(9), 7: new CpuIo(7)};
    readonly ipc = new Ipc((id, bit) => this.io[id].raise(bit));
    readonly video = new Video(this.io);
    readonly math = new MathUnit();
    readonly cp15 = new Cp15(address => this.external(9, address), () => { this.io[9].halted = true; });
    private readonly shared = new ArrayBuffer(32768);
    private readonly full = new DataView(this.shared);
    private readonly low = new DataView(this.shared, 0, 16384);
    private readonly high = new DataView(this.shared, 16384);
    private wram = 3;
    private master?: Origin;
    private granted = false;
    private release = 0;
    waiting?: CpuId;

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
            kind, address, width, value, from9: this.ipc.depth(9), from7: this.ipc.depth(7),
            dma: cpu.dma, until: kind === "stall" ? this.release : undefined
        });
    }

    exception(cpu: Origin, address: number, status: number) {
        this.record(cpu, "exception", address, 32, status);
    }

    get deadline() { return Math.min(this.video.deadline, this.math.deadline, this.io[9].deadline, this.io[7].deadline); }

    advance(tick: number) {
        if (tick >= this.video.deadline) this.video.advance(tick);
        if (tick >= this.math.deadline) this.math.advance(tick);
        if (tick >= this.io[9].deadline) this.io[9].advance(tick);
        if (tick >= this.io[7].deadline) this.io[7].advance(tick);
    }

    begin(master: Origin) {
        this.master = master;
        this.granted = false;
        if (this.waiting === master.id) this.waiting = undefined;
    }

    finish(at: number) {
        this.master = undefined;
        return this.granted ? Math.max(at, this.release) : at;
    }

    get retryAt() { return this.release; }

    private physical(id: CpuId, address: number) {
        if (address >>> 24 === 2) return this.main.view;
        if (address >>> 24 === 3) {
            if (id === 7 && (address >= 0x03800000 || !this.wram)) return this.private7.view;
            if (this.wram === 1) return id === 9 ? this.high : this.low;
            if (this.wram === 2) return id === 9 ? this.low : this.high;
            if (id === 7 || !this.wram) return this.full;
        }
        throw new Error(`ARM${id} unmapped RAM at ${hex(address)}`);
    }

    // One provisional two-tick slot per external main RAM access. Consecutive
    // accesses of one instruction form a burst. Private RAM and TCM bypass it.
    private external(id: CpuId, address: number, width: Width = 32) {
        const cpu = this.master;
        if (cpu && address >>> 24 === 2) {
            if (!this.granted && cpu.tick < this.release) {
                this.waiting = id;
                this.record(cpu, "stall", address, width, 0);
                throw busy;
            }
            if (!this.granted) this.release = cpu.tick;
            this.granted = true;
            this.release += 2;
        }
        return this.physical(id, address);
    }

    // Debug reads see backing RAM, without taking a grant, touching caches or popping the FIFO.
    peekWord(cpu: CpuId, address: number) {
        if (address & 3) throw new Error("Unaligned word at " + hex(address));
        if (videoAddress(address)) return this.video.memory(cpu, address, 32);
        const view = this.physical(cpu, address);
        return view.getUint32(address & (view.byteLength - 1), true);
    }

    private mmio(cpu: Origin, address: number, width: Width, value?: number) {
        const offset = address - 0x04000000;
        const reg = offset & ~3, id = cpu.id;
        let word: number;
        if (reg === 4 || (id === 9 && (reg <= 0x54 || reg === 0x64 || reg === 0x68 || reg === 0x6c ||
            reg === 0x304 || (reg >= 0x1000 && reg <= 0x1054 && reg !== 0x1004) || reg === 0x106c))) {
            word = this.video.access(id, offset, width, cpu.tick, value);
        } else if (id === 9 && reg >= 0x240 && reg <= 0x248) {
            word = this.video.vram.registers(offset, width, value);
            if (reg === 0x244) {
                if (value !== undefined) this.wram = (merge(this.wram << 24, offset, width, value) >>> 24) & 3;
                word |= this.wram << 24;
            }
        } else if (id === 7 && reg === 0x240) {
            word = this.video.vram.status | this.wram << 8;
        } else if (reg === 0x180 || reg === 0x184) {
            const port = 0x04000000 + reg;
            word = this.ipc.read(id, port, 16);
            if (value !== undefined && !(offset & 2)) {
                // A low-byte control write must not acknowledge an error in the high byte.
                const old = width === 8 && !(offset & 1) ? word & ~0x4000 : word;
                this.ipc.write(id, port, 16, merge(old, offset, width, value));
            }
        } else if (reg === 0x188 && value !== undefined) {
            this.ipc.write(id, 0x04000188, 32, width === 32 ? value : value * (width === 16 ? 0x10001 : 0x01010101));
            return 0;
        } else if (reg === 0x100000 && value === undefined) {
            word = this.ipc.read(id, 0x04100000, 32);
        } else if (id === 9 && reg >= 0x280 && reg < 0x2c0) {
            word = this.math.access(offset, width, cpu.tick, value);
        } else word = this.io[id].access(offset, width, cpu.tick, value);
        return (word >>> ((address & 3) * 8)) & (0xffffffff >>> (32 - width));
    }

    fetch(cpu: Origin, width: Width = 32) {
        return this.read(cpu, cpu.pc, width, true);
    }

    read(cpu: Origin, address: number, width: Width, fetch = false, user = false) {
        if (address & (width / 8 - 1)) throw new Error("Unaligned read at " + hex(address));
        const nine = cpu.id === 9 && cpu.dma === undefined;
        const local = nine ? this.cp15.map(address, fetch, false, user || !!cpu.userMode) : undefined;
        let value: number;
        if (!local && !fetch && address >>> 24 === 4) value = this.mmio(cpu, address, width) >>> 0;
        else if (!local && videoAddress(address)) value = this.video.memory(cpu.id, address, width);
        else {
            const view = local ?? this.external(cpu.id, address, width);
            const offset = address & (view.byteLength - 1), little = !nine || !this.cp15.bigEndian;
            value = width === 32 ? view.getUint32(offset, little) :
                width === 16 ? view.getUint16(offset, little) : view.getUint8(offset);
        }
        this.record(cpu, fetch ? "fetch" : "read", address, width, value);
        return value;
    }

    write(cpu: Origin, address: number, width: Width, source: number, user = false) {
        if (address & (width / 8 - 1)) throw new Error("Unaligned write at " + hex(address));
        const value = width === 32 ? source >>> 0 : source & (width === 16 ? 0xffff : 0xff);
        const nine = cpu.id === 9 && cpu.dma === undefined;
        const local = nine ? this.cp15.map(address, false, true, user || !!cpu.userMode) : undefined;
        if (!local && address >>> 24 === 4) this.mmio(cpu, address, width, value);
        else if (!local && videoAddress(address)) this.video.memory(cpu.id, address, width, value);
        else {
            const external = !local || this.cp15.writeThrough ? this.external(cpu.id, address, width) : undefined;
            const little = !nine || !this.cp15.bigEndian;
            if (local) store(local, address, width, value, little);
            if (external) store(external, address, width, value, little);
        }
        this.record(cpu, "write", address, width, value);
    }
}

function store(view: DataView, address: number, width: Width, value: number, little: boolean) {
    const offset = address & (view.byteLength - 1);
    if (width === 32) view.setUint32(offset, value, little);
    else if (width === 16) view.setUint16(offset, value, little);
    else view.setUint8(offset, value);
}

function videoAddress(address: number) {
    return address >= 0x05000000 && address < 0x08000000;
}
