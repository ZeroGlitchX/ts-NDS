import { irqInstruction } from "./services.js";
import { Sound, type MicrophoneSource, type StereoSink } from "./sound.js";
import { Slot1 } from "./slot1.js";
import { Peripherals } from "./peripherals.js";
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

export interface BootOptions {
    save?: Uint8Array;
    firmware?: Uint8Array;
    rtcSeconds?: number;
    audio?: StereoSink;
    microphone?: MicrophoneSource;
    trace?: Trace;
}

export interface SystemImages extends BootOptions {
    firmware: Uint8Array;
    bios9: Uint8Array;
    bios7: Uint8Array;
}

export class Bus {
    readonly io = {9: new CpuIo(9), 7: new CpuIo(7)};
    readonly ipc = new Ipc((id, bit) => this.io[id].raise(bit));
    readonly video = new Video(this.io);
    readonly slot = new Slot1(this.io);
    readonly peripherals: Peripherals;
    readonly sound: Sound;
    private bios?: Record<CpuId, DataView>;
    private headerBlock?: DataView;
    private bios7Limit = 0;
    services = false;
    readonly math = new MathUnit();
    private readonly emptyLine = new DataView(new ArrayBuffer(32));
    readonly cp15 = new Cp15(address => {
        this.#changed = true; // cache line fill or writeback
        // Slot-2 header probes may be cacheable. Supply one aligned line,
        // keeping the same empty-socket values as an uncached read.
        if (address >= 0x08000000 && address < 0x0b000000) {
            for (let i = 0; i < 32; i += 4) this.emptyLine.setUint32(i, this.slot.emptySlot(9, address + i, 32), true);
            return this.emptyLine;
        }
        if (address >= 0xffff0000 && address < 0xffff1000) {
            const rom = this.bios?.[9] ?? this.headerBlock;
            if (rom) return rom;
        }
        return this.external(9, address);
    }, () => { this.io[9].halted = true; });
    private readonly shared = new ArrayBuffer(32768);
    private readonly full = new DataView(this.shared);
    private readonly low = new DataView(this.shared, 0, 16384);
    private readonly high = new DataView(this.shared, 16384);
    private wram = 3;
    private master?: Origin;
    private granted = false;
    private release = 0;
    private geometryRetry = 0;
    waiting?: CpuId;

    private readonly main = new Ram(0x02000000, 4 * 1024 * 1024);
    private readonly private7 = new Ram(0x03800000, 64 * 1024);

    constructor(private readonly trace?: Trace, options: BootOptions = {}) {
        this.sound = new Sound(this, options.audio);
        this.peripherals = new Peripherals(this.io, options.firmware, options.rtcSeconds);
        this.peripherals.spi.microphone = options.microphone;
    }

    resetEntry(image: Uint8Array, system: SystemImages) {
        if (!system.firmware) throw new Error("Firmware reset requires a local firmware image");
        if (system.bios9?.length !== 4096 || system.bios7?.length !== 16384) {
            throw new Error("Expected 4 KiB ARM9 and 16 KiB ARM7 BIOS images");
        }
        this.bios = { 9: new DataView(new Uint8Array(system.bios9).buffer),
                      7: new DataView(new Uint8Array(system.bios7).buffer) };
        this.cp15.write(1, 0, 0, 0x2078);
        this.wram = 0;
        this.slot.insert(image, system.save);
        return { arm9: 0xffff0000, arm7: 0 };
    }

    private region(cpu: CpuId, address: number, length: number) {
        if (this.main.contains(address, length)) return this.main;
        if (cpu === 7 && this.private7.contains(address, length)) return this.private7;
        throw new Error(`ARM${cpu} unmapped RAM range at ${hex(address)} (${length} bytes)`);
    }

    loadCard(image: Uint8Array, services = false, save?: Uint8Array) {
        const { arm9, arm7 } = inspectCard(image, image.byteLength);
        const validate = (cpu: CpuId, program: typeof arm9) => {
            const { address, entry, size, offset } = program;
            if ((address | entry | size | offset) & 3) {
                throw new Error(`ARM${cpu} direct entry requires word-aligned ARM code`);
            }
            if (entry < address || entry - address > size - 4) {
                throw new Error(`ARM${cpu} entry ${hex(entry)} outside loaded program`);
            }
            if (services && cpu === 7 && address >= 0x037f8000 && address < 0x03800000 &&
                address + size <= 0x03810000 && this.wram === 3) return undefined;
            return this.region(cpu, address, size);
        };

        // Validate both descriptors before touching RAM. Keep range arithmetic untruncated.
        const nine = validate(9, arm9), seven = validate(7, arm7);
        if (nine === seven && arm9.address < arm7.address + arm7.size && arm7.address < arm9.address + arm9.size) {
            throw new Error("ARM9 and ARM7 load destinations overlap");
        }
        if (services && [arm9, arm7].some(p => p.address < 0x02400000 && p.address + p.size > 0x023ff800)) {
            throw new Error("Program overlaps direct-boot parameters");
        }
        this.slot.insert(image, save);
        if (services) {
            this.services = true;
            this.bios7Limit = 0x1204;
            // Startup checks compare the 156-byte header block against the
            // corresponding read-only BIOS range. Source it from this card.
            const block = new Uint8Array(4096);
            block.set(image.subarray(0xc0, 0x15c), 0x20);
            this.headerBlock = new DataView(block.buffer);
            this.peripherals.post[9] = this.peripherals.post[7] = 1;
            this.main.bytes.set(image.subarray(0, 512), 0x3ffe00);
            this.main.bytes.set(this.peripherals.spi.firmware.settings, 0x3ffc80);
            for (const base of [0x3ff800, 0x3ffc00]) {
                this.main.view.setUint32(base, this.slot.chipId, true);
                this.main.view.setUint32(base + 4, this.slot.chipId, true);
                this.main.bytes.set(image.subarray(0x15e, 0x160), base + 8);
                this.main.bytes.set(image.subarray(0x6c, 0x6e), base + 10);
            }
            this.main.view.setUint16(0x3ffc40, 1, true);
        }
        this.main.bytes.set(image.subarray(arm9.offset, arm9.offset + arm9.size), arm9.address - this.main.base);
        const program = image.subarray(arm7.offset, arm7.offset + arm7.size);
        if (seven) seven.bytes.set(program, arm7.address - seven.base);
        else {
            // The high shared-WRAM mirror can continue into ARM7's private RAM.
            const sharedLength = this.private7.base - arm7.address;
            new Uint8Array(this.shared).set(program.subarray(0, sharedLength), arm7.address & 0x7fff);
            this.private7.bytes.set(program.subarray(sharedLength));
        }
        return { arm9: arm9.entry, arm7: arm7.entry };
    }

    private record(cpu: Origin, kind: Transaction["kind"], address: number, width: Width, value: number) {
        this.trace?.({
            tick: cpu.tick + this.peripherals.slept, cpu: cpu.id, pc: cpu.pc, opcode: kind === "fetch" ? value : cpu.opcode,
            kind, address, width, value, from9: this.ipc.depth(9), from7: this.ipc.depth(7),
            dma: cpu.dma, until: kind === "stall" ? this.retryAt + this.peripherals.slept : undefined
        });
    }

    exception(cpu: Origin, address: number, status: number) {
        this.record(cpu, "exception", address, 32, status);
    }

    get deadline() { return Math.min(this.video.gx.deadline, this.nonGxDeadline); }
    get nonGxDeadline() {
        const ports = this.peripherals;
        return Math.min(this.video.lcdDeadline, this.math.deadline, this.io[9].deadline, this.io[7].deadline,
            this.slot.deadline, this.sound.deadline, ports.spi.deadline, ports.spi.firmware.flash.deadline, ports.rtc.deadline - ports.slept);
    }

    advance(tick: number) {
        const ports = this.peripherals;
        if (tick >= ports.rtc.deadline - ports.slept) ports.rtc.advance(tick + ports.slept);
        if (tick >= ports.spi.firmware.flash.deadline) ports.spi.firmware.flash.advance(tick);
        if (tick >= ports.spi.deadline) ports.spi.advance(tick);
        if (tick >= this.sound.deadline) this.sound.advance(tick, ports.speakers);
        if (tick >= this.slot.deadline) this.slot.advance(tick);
        if (tick >= this.video.deadline) this.video.advance(tick);
        if (tick >= this.math.deadline) this.math.advance(tick);
        if (tick >= this.io[9].deadline) this.io[9].advance(tick);
        if (tick >= this.io[7].deadline) this.io[7].advance(tick);
    }

    // Transient scheduling hints. Neither survives an instruction boundary
    // or belongs to the guest state stored in a snapshot.
    #sync = false;
    #changed = false;
    // A polling loop may reuse one private stack word for two different
    // pushes. Track its original contents until the loop returns. A second
    // outstanding change or any non-private store cancels the observation.
    #stackOffset = -1;
    #original = 0;
    startLoop() { this.#stackOffset = -1; }
    get stackRestored() { return this.#stackOffset < 0; }
    get tracing() { return !!this.trace; }
    get grantedRam() { return this.granted; }
    get reschedule() { return this.#sync; }
    get repeatable() { return !this.#changed && !this.granted && !this.waiting; }
    synchronize() { this.#sync = true; }

    begin(master: Origin) {
        this.#sync = this.#changed = false;
        this.master = master;
        this.geometryRetry = 0;
        this.granted = false;
        if (this.waiting === master.id) this.waiting = undefined;
    }

    finish(at: number) {
        this.master = undefined;
        return this.granted ? Math.max(at, this.release) : at;
    }

    get retryAt() { return this.geometryRetry || this.release; }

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

    // Sound hardware uses aligned words on the ARM7 side of the bus. Never
    // invoke CPU I/O side effects or peek through the ARM9 data cache.
    soundWord(address: number, value?: number) {
        const bank = address >>> 24;
        if (bank === 6) return this.video.memory(7, address, 32, value);
        if (bank !== 2 && bank !== 3) return 0;
        const view = this.physical(7, address);
        const at = address & (view.byteLength - 1);
        if (value === undefined) return view.getUint32(at, true);
        view.setUint32(at, value, true);
        return 0;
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
        // These reads have no side effects and are constant until an edge,
        // a new input sample, or a write from another bus master.
        const stable = value === undefined && (reg === 4 || reg === 0x130 || reg === 0x180 ||
            reg === 0x1a0 || reg === 0x1a4 || (reg === 0x1c0 && id === 7) || (reg === 0x600 && id === 9));
        const command = id === 9 && reg >= 0x400 && reg < 0x600;
        if (!stable && !command) this.synchronize();
        let word: number;
        if (id === 7 && offset >= 0x800000 && offset <= 0x80ffff) {
            return this.peripherals.wireless(offset, width, value);
        }
        // CPU and DMA register clears can span the gaps after BLDY.
        if (id === 9 && value !== undefined && (reg === 0x58 || reg === 0x5c ||
            reg === 0x1004 || (reg >= 0x1058 && reg < 0x106c))) return 0;
        if ((reg === 0x4000 || reg === 0x4008 || (id === 7 && reg === 0x4700)) && value === undefined) {
            // Enhanced cards probe SCFG_ROM, SCFG_EXT and SNDEXCNT before selecting their original DS path.
            word = 0;
        } else if (reg === 0x130 || reg === 0x300 ||
            (id === 7 && (reg === 0x134 || reg === 0x138 || reg === 0x1c0 || reg === 0x304))) {
            word = this.peripherals.access(id, offset, width, cpu.tick, value);
        } else if (id === 9 && (reg === 0x60 || (reg >= 0x320 && reg < 0x3c0) ||
            (reg >= 0x400 && reg <= 0x6a0))) {
            // A successful FIFO enqueue can stay in this batch only if it
            // leaves the next edge and DMA request unchanged, with no GX IRQ.
            const gx = this.video.gx, io = this.io[9];
            const deadline = gx.deadline, request = io.geometryRequest;
            const result = gx.access(offset, width, cpu.tick, value);
            if (gx.deadline !== deadline || io.geometryRequest !== request || io.geometryIrq) this.synchronize();
            if (result === undefined) {
                this.synchronize();
                this.geometryRetry = this.video.deadline;
                this.record(cpu, "stall", address, width, value!);
                throw busy;
            }
            word = result;
        } else if (id === 7 && reg >= 0x400 && reg <= 0x51c) {
            word = this.sound.access(offset, width, cpu.tick, value);
        } else if (reg === 0x204 || (reg >= 0x1a0 && reg <= 0x1ac) || reg === 0x100010) {
            word = this.slot.access(id, offset, width, cpu.tick, value);
            if (id === 7 && reg === 0x204) word |= this.peripherals.waitControl(offset, width, value);
        } else if (id === 7 && reg === 0x308) {
            if (value !== undefined && !this.bios7Limit) this.bios7Limit = merge(0, offset, width, value) & 0x3ffe;
            word = this.bios7Limit;
        } else if (reg === 4 || (id === 9 && (reg <= 0x54 || reg === 0x64 || reg === 0x68 || reg === 0x6c ||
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

    fetch(cpu: Origin, width: Width = 32, irq = false) {
        if (irq && this.services && width === 32) {
            const word = irqInstruction(cpu.id, cpu.pc);
            if (word !== undefined) {
                this.record(cpu, "fetch", cpu.pc, width, word);
                return word;
            }
        }
        // Common code windows. Keep the normal bus grant on a cache miss
        // and use the general path for BIOS, vectors and unusual mappings.
        const pc = cpu.pc;
        if (!this.trace && width !== 8 && !(pc & (width / 8 - 1)) && cpu.dma === undefined) {
            if (cpu.id === 9 && pc < 0x03000000) {
                const view = this.cp15.fetch(pc, !!cpu.userMode) ?? this.external(9, pc, width);
                const offset = pc & (view.byteLength - 1);
                return width === 32 ? view.getUint32(offset, !this.cp15.bigEndian)
                    : view.getUint16(offset, !this.cp15.bigEndian);
            }
            if (cpu.id === 7 && pc >>> 24 === 3) {
                const view = this.physical(7, pc);
                const offset = pc & (view.byteLength - 1);
                return width === 32 ? view.getUint32(offset, true) : view.getUint16(offset, true);
            }
        }
        return this.read(cpu, pc, width, true);
    }

    read(cpu: Origin, address: number, width: Width, fetch = false, user = false) {
        if (address & (width / 8 - 1)) throw new Error("Unaligned read at " + hex(address));
        const nine = cpu.id === 9 && cpu.dma === undefined;
        if (nine && this.headerBlock && address >= 0xffff0000 && address < 0xffff1000 &&
            (fetch || address < 0xffff0020 || address >= 0xffff00bc)) {
            throw new Error("ARM9 unmapped direct-boot BIOS at " + hex(address));
        }
        const local = nine ? this.cp15.map(address, fetch, false, user || !!cpu.userMode) : undefined;
        if (local && !this.trace) {
            const offset = address & (local.byteLength - 1);
            return width === 8 ? local.getUint8(offset) : width === 32 ?
                local.getUint32(offset, !this.cp15.bigEndian) : local.getUint16(offset, !this.cp15.bigEndian);
        }
        let value: number;
        // The ARM9 DMA bus cannot see the CPU's ITCM mirrors. Model an
        // undriven read as zero and discard writes, including dummy transfers.
        if (cpu.id === 9 && cpu.dma !== undefined && address < 0x02000000) value = 0;
        else if (!local && address >= 0x08000000 && address < 0x0b000000) value = this.slot.emptySlot(cpu.id, address, width);
        else if (nine && !local && this.headerBlock && address >= 0xffff0020 && address < 0xffff00bc) {
            const at = address - 0xffff0000;
            value = width === 32 ? this.headerBlock.getUint32(at, true) :
                width === 16 ? this.headerBlock.getUint16(at, true) : this.headerBlock.getUint8(at);
        } else if (this.services && cpu.id === 7 && !fetch && address < 0x4000 &&
            (cpu.pc >= 0x4000 || cpu.dma !== undefined)) {
            value = 0xffffffff >>> (32 - width);
        } else if (!local && this.bios && (nine ? address >= 0xffff0000 && address < 0xffff1000 :
            cpu.id === 7 && address < 0x4000)) {
            const bios = this.bios[cpu.id], at = address & (bios.byteLength - 1);
            if (cpu.dma !== undefined || (cpu.id === 7 && (cpu.pc >= 0x4000 ||
                (at < this.bios7Limit && cpu.pc >= this.bios7Limit)))) value = 0xffffffff >>> (32 - width);
            else value = width === 32 ? bios.getUint32(at, true) : width === 16 ? bios.getUint16(at, true) : bios.getUint8(at);
        } else if (!local && !fetch && address >>> 24 === 4) value = this.mmio(cpu, address, width) >>> 0;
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
        if (nine && (this.headerBlock || this.bios) && address >= 0xffff0000 && address < 0xffff1000) {
            this.record(cpu, "write", address, width, value);
            return;
        }
        const local = nine ? this.cp15.map(address, false, true, user || !!cpu.userMode) : undefined;
        if (width !== 32 || !local || !this.cp15.isDataTcm(local)) this.#changed = true;
        else {
            const offset = address & (local.byteLength - 1);
            if (this.#stackOffset === offset) {
                if (value === this.#original) this.#stackOffset = -1;
            } else {
                const old = local.getUint32(offset, !this.cp15.bigEndian);
                if (old !== value) {
                    if (this.#stackOffset >= 0) this.#changed = true;
                    this.#stackOffset = offset;
                    this.#original = old;
                }
            }
        }
        if (!local && ((address >= 0x08000000 && address < 0x0b000000) ||
            (cpu.id === 9 && cpu.dma !== undefined && address < 0x02000000))) {
            this.record(cpu, "write", address, width, value);
            return;
        }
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
