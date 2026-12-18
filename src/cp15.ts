// ARM946E-S system control. Memory views have power-of-two sizes and aligned bases.
export class ProtectionFault extends Error {}

type Physical = (address: number) => DataView;

function copyLine(dst: DataView, src: DataView, address: number) {
    const to = address & (dst.byteLength - 1), from = address & (src.byteLength - 1);
    for (let i = 0; i < 32; i += 4) dst.setUint32(to + i, src.getUint32(from + i));
}

class Line {
    readonly view = new DataView(new ArrayBuffer(32));
    base = -1;
    dirty = false;

    clean(memory: Physical) {
        if (this.dirty) copyLine(memory(this.base), this.view, this.base);
        this.dirty = false;
    }

    invalidate() {
        this.base = -1;
        this.dirty = false;
    }
}

// Four ways per set. Reads allocate, write misses bypass the cache. Replacement is
// deterministic so eviction and DMA visibility can be compared between runs.
class Cache {
    private readonly lines: Line[];
    private readonly way: Uint8Array;

    constructor(sets: number, private readonly memory: Physical) {
        this.lines = Array.from({length: sets * 4}, () => new Line());
        this.way = new Uint8Array(sets);
    }

    private set(address: number) { return (address >>> 5) & (this.way.length - 1); }

    private find(base: number) {
        const first = this.set(base) * 4;
        for (let i = first; i < first + 4; i++) if (this.lines[i].base === base) return this.lines[i];
        return undefined;
    }

    access(address: number, write: boolean, buffered: boolean) {
        const base = (address & ~31) >>> 0;
        let line = this.find(base);
        if (!line) {
            if (write) return undefined;
            const set = this.set(base), way = this.way[set];
            line = this.lines[set * 4 + way];
            line.clean(this.memory);
            copyLine(line.view, this.memory(base), base);
            line.base = base;
            this.way[set] = (way + 1) & 3;
        }
        if (write && buffered) line.dirty = true;
        return line.view;
    }

    invalidate() { for (const line of this.lines) line.invalidate(); }

    maintain(value: number, byIndex: boolean, clean: boolean, invalidate: boolean) {
        const line = byIndex ? this.lines[this.set(value) * 4 + (value >>> 30)] : this.find((value & ~31) >>> 0);
        if (!line) return;
        if (clean) line.clean(this.memory);
        if (invalidate) line.invalidate();
    }
}

// Both fields use a five-bit exponent. Decode once, including the 4 GiB
// region and large TCM mirrors which would overflow a 32-bit shift.
const sizes = Float64Array.from({ length: 32 }, (_, n) => 2 ** (n + 1));
function tcmSize(value: number) { return 256 * sizes[(value >>> 1) & 31]; }

export class Cp15 {
    private readonly itcm = new DataView(new ArrayBuffer(32768));
    private readonly dtcm = new DataView(new ArrayBuffer(16384));
    private readonly icache: Cache;
    private readonly dcache: Cache;
    private readonly regions = new Uint32Array(8);
    private readonly permissions = new Uint32Array(2);
    private readonly cacheable = new Uint8Array(2);
    private buffered = 0;
    private itcmConfig = 0;
    private dtcmConfig = 0;
    private control = 0x78;

    constructor(memory: Physical, private readonly halt: () => void) {
        this.icache = new Cache(64, memory);
        this.dcache = new Cache(32, memory);
    }

    isDataTcm(view: DataView) { return view === this.dtcm; }

    get vectors() { return this.control & 0x2000 ? 0xffff0000 : 0; }
    get interwork() { return !(this.control & 0x8000); }
    get bigEndian() { return !!(this.control & 0x80); }

    read(crn: number, crm: number, op: number) {
        if (crn === 6 && crm < 8 && op === 0) return this.regions[crm];
        switch ((crn << 8) | (crm << 4) | op) {
            case 0: return 0x41059461;
            case 1: return 0x0f0d2112;
            case 2: return 0x00140180;
            case 0x100: return this.control;
            case 0x200: case 0x201: return this.cacheable[op];
            case 0x300: return this.buffered;
            case 0x500: case 0x501: {
                let compact = 0;
                for (let i = 0; i < 8; i++) compact |= ((this.permissions[op] >>> (i * 4)) & 3) << (i * 2);
                return compact;
            }
            case 0x502: case 0x503: return this.permissions[op & 1];
            case 0x910: return this.dtcmConfig;
            case 0x911: return this.itcmConfig;
            default: return undefined;
        }
    }

    write(crn: number, crm: number, op: number, value: number) {
        this.#fetchTag = this.#dataTag = this.#dtcmTag = -1;
        if (crn === 6 && crm < 8 && op === 0) {
            this.regions[crm] = value & 0xfffff03f;
            return true;
        }
        switch ((crn << 8) | (crm << 4) | op) {
            case 0x100: this.control = (value & 0xff085) | 0x78; break;
            case 0x200: case 0x201: this.cacheable[op] = value; break;
            case 0x300: this.buffered = value & 255; break;
            case 0x500: case 0x501: {
                let expanded = 0;
                for (let i = 0; i < 8; i++) expanded |= ((value >>> (i * 2)) & 3) << (i * 4);
                this.permissions[op] = expanded;
                break;
            }
            case 0x502: case 0x503: this.permissions[op & 1] = value; break;
            case 0x704: case 0x782: this.halt(); break;
            case 0x750: this.icache.invalidate(); break;
            case 0x751: this.icache.maintain(value, false, false, true); break;
            case 0x760: this.dcache.invalidate(); break;
            case 0x761: this.dcache.maintain(value, false, false, true); break;
            case 0x770: this.icache.invalidate(); this.dcache.invalidate(); break;
            case 0x7a1: case 0x7a2: case 0x7e1: case 0x7e2:
                this.dcache.maintain(value, op === 2, true, crm === 14);
                break;
            case 0x7a4: break; // Uncached stores complete synchronously.
            case 0x910: this.dtcmConfig = (value & 0xfffff03e) >>> 0; break;
            case 0x911: this.itcmConfig = value & 0x3e; break;
            default: return false;
        }
        return true;
    }

    // MPU permissions are constant within a 4 KiB page. Data accesses
    // often revisit the same page even as the instruction stream moves.
    #dataTag = -1;
    #dataRegion = 0;
    private check(address: number, instruction: number, write: boolean, user: boolean) {
        const tag = (address >>> 12) * 4 + Number(write) * 2 + Number(user);
        if (!instruction && tag === this.#dataTag) return this.#dataRegion;
        for (let i = 7; i >= 0; i--) {
            const region = this.regions[i];
            if (!(region & 1)) continue;
            const size = sizes[(region >>> 1) & 31];
            if (size < 4096 || ((address ^ region) >>> 0) >= size) continue;
            const ap = (this.permissions[instruction] >>> (4 * i)) & 15;
            if (ap === 3 || (ap === 1 && !user) || (ap === 2 && (!write || !user)) ||
                (!write && (ap === 6 || (ap === 5 && !user)))) {
                if (!instruction) {
                    this.#dataTag = tag;
                    this.#dataRegion = 1 << i;
                }
                return 1 << i;
            }
            break;
        }
        throw new ProtectionFault("ARM9 protection fault");
    }

    // The I-cache only replaces lines on fetch. Reuse its last mapping
    // within a line until another fetch or a CP15 write. Include privilege
    // in the key and keep the live view so ITCM stores remain visible.
    #fetchTag = -1;
    #fetchView?: DataView;
    fetch(address: number, user: boolean) {
        const tag = (address >>> 5) * 2 + Number(user);
        this.writeThrough = false;
        if (tag !== this.#fetchTag) {
            this.#fetchView = this.map(address, true, false, user);
            this.#fetchTag = tag;
        }
        return this.#fetchView;
    }

    // Main RAM can continue only in the exact I-cache line just fetched.
    // Uncached fetches have no view, and CP15 writes invalidate the tag.
    instructionRam(address: number, user: boolean) {
        if (address >= 0x02000000) {
            const tag = (address >>> 5) * 2 + Number(user);
            return this.#fetchTag === tag && this.#fetchView?.byteLength === 32 ? this.#fetchView : undefined;
        }
        // The minimum TCM window is 512 bytes and MPU boundaries are 4 KiB aligned.
        if (this.#fetchView === this.itcm && this.#fetchTag >= 0 &&
            (this.#fetchTag >>> 5) === (address >>> 9) && (this.#fetchTag & 1) === Number(user)) return this.itcm;
        return undefined;
    }

    // Only reuse a mapping after a real data read has passed the MPU.
    // Use complete 4 KiB pages, with the same MPU permissions throughout.
    #dtcmTag = -1;
    localByte(address: number, user: boolean) {
        if (this.#dtcmTag === (address >>> 12) * 2 + Number(user)) {
            return this.dtcm.getUint8(address & 0x3fff);
        }
        return undefined;
    }

    // A write-through hit updates both the returned view and external RAM.
    writeThrough = false;
    map(address: number, fetch: boolean, write: boolean, user: boolean) {
        this.writeThrough = false;
        if (fetch) this.#fetchTag = -1;
        const c = this.control, instruction = Number(fetch);
        const region = c & 1 ? this.check(address, instruction, write, user) : 0;
        if ((c & 0x40000) && (write || !(c & 0x80000)) && address < tcmSize(this.itcmConfig)) return this.itcm;
        if (!fetch && (c & 0x10000) && (write || !(c & 0x20000))) {
            const offset = address - ((this.dtcmConfig & ~4095) >>> 0);
            const size = tcmSize(this.dtcmConfig);
            if (offset >= 0 && offset < size) {
                // ITCM can overlap part of page zero and takes priority.
                if (!write && size >= 4096 && address >= 4096) this.#dtcmTag = (address >>> 12) * 2 + Number(user);
                return this.dtcm;
            }
        }
        if (!(region & this.cacheable[instruction])) return undefined;
        if (fetch) return c & 0x1000 ? this.icache.access(address, false, false) : undefined;
        if (!(c & 4)) return undefined;
        const buffered = !!(region & this.buffered);
        const line = this.dcache.access(address, write, buffered);
        this.writeThrough = !!line && write && !buffered;
        return line;
    }
}
