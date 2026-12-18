// Backup type isn't in the NTR header. Capacities checked against the
// melonDS ROM list for these product families. Identity is computed separately.
export const capacities = [512, 8192, 65536, 262144, 524288, 1048576];
const profiles = new Map<number, string[]>([
    [512, ["AP2", "YGH", "C6Q"]],
    [8192, ["A2D", "YR9", "BGT", "ACV", "YGX", "ZRL"]],
    [65536, ["C32", "YF4", "YV5", "ACB", "AFF", "AXF", "CFI", "YVI", "YQU", "AFX"]],
    [262144, ["YW2", "BO5", "ABC", "YFE", "AHE", "ADM", "AXP", "AWR"]],
    [524288, ["AZE"]],
    [1048576, ["C6P"]]
]);

export function saveSize(image: Uint8Array) {
    const family = String.fromCharCode(...image.subarray(12, 15));
    for (const [size, codes] of profiles) if (codes.includes(family)) return size;
    return 0;
}

// A transfer first shifts a byte on AUXSPI. A complete write command then
// latches a page on /CS rising. No partial page is exposed to persistence.
export class Backup {
    readonly bytes: Uint8Array;
    readonly page: Uint8Array;
    private readonly flash: boolean;
    private readonly width: number;
    private status = 0;
    private op = -1;
    private count = 0;
    private address = 0;
    private base = 0;
    private length = 0;
    private nextStatus = 0;
    private asleep = false;
    deadline = Infinity;
    revision = 0;

    constructor(readonly size: number, raw?: Uint8Array) {
        if (size && !capacities.includes(size)) throw new Error("Unsupported cartridge save size.");
        if (raw && raw.length !== size) throw new Error("Incorrect cartridge save size.");
        this.bytes = new Uint8Array(size).fill(255);
        if (raw) this.bytes.set(raw);
        this.flash = size >= 262144;
        this.width = this.flash ? 3 : size === 512 ? 1 : 2;
        this.page = new Uint8Array(this.flash ? 256 : size === 65536 ? 128 : size === 8192 ? 32 : 16);
    }

    get busy() { return this.deadline !== Infinity; }

    exchange(data: number) {
        if (!this.size) return 255;
        if (this.op === -1) {
            this.count = this.address = 0;
            this.op = data;
            if (this.asleep && data !== 0xab || this.busy && data !== 5) this.op = 0;
            if (this.width === 1 && (data === 10 || data === 11) && this.op) {
                this.op &= 7;
                this.address = 1;
            }
            return 255;
        }
        const i = this.count++;
        if (this.op === 5) return this.status | Number(this.busy) | (this.width === 1 ? 240 : 0);
        if (this.op === 0x9f && this.flash) return [0x20, 0x40, Math.log2(this.size)][i] ?? 255;
        if (this.op === 1 && !i && (this.status & 2)) this.nextStatus = data & (this.width === 1 ? 12 : 140);
        const read = this.op === 3 || (this.flash && this.op === 11);
        const write = this.op === 2 || (this.flash && this.op === 10);
        const erase = this.flash && (this.op === 0xdb || this.op === 0xd8 || this.op === 0x20);
        if (!read && !write && !erase) return 255;
        if (i < this.width) {
            this.address = ((this.address << 8) | data) & (this.size - 1);
        } else if (read) {
            if (this.op === 11 && i === this.width) return 255;
            return this.bytes[this.address++ & (this.size - 1)];
        } else if (write && this.status & 2) {
            const pos = this.address & (this.page.length - 1);
            if (i === this.width) {
                this.base = this.address - pos;
                this.page.set(this.bytes.subarray(this.base, this.base + this.page.length));
            }
            this.page[pos] = this.flash && this.op === 2 ? this.page[pos] & data : data;
            this.address++;
        }
        return 255;
    }

    deselect(tick: number) {
        const op = this.op;
        this.op = -1;
        if (op <= 0 || this.busy) return;
        if (op === 6) this.status |= 2;
        if (op === 4) this.status &= ~2;
        if (this.flash && (op === 0xb9 || op === 0xab)) this.asleep = op === 0xb9;
        if (!(this.status & 2)) return;
        if (op === 1 && this.count === 1) this.length = -1;
        else if ((op === 2 || (this.flash && op === 10)) && this.count > this.width) {
            this.length = this.page.length;
        } else if (this.flash && this.count === this.width && [0xdb, 0xd8, 0x20].includes(op)) {
            this.length = op === 0xd8 ? 65536 : op === 0x20 ? 4096 : 256;
            this.base = this.address & -this.length;
            this.page.fill(255);
        } else return;
        const protection = (this.status >> 2) & 3;
        this.status &= ~2;
        if (this.length > 0 && protection && this.base >= this.size - (this.size >> (3 - protection))) return;
        // Provisional program and erase latencies in ARM9 ticks.
        this.deadline = tick + (op === 0xd8 ? 67027964 : op === 0xdb ? 670280 : op === 2 && this.flash ? 67028 : 335140);
    }

    advance(tick: number) {
        if (tick < this.deadline) return;
        this.deadline = Infinity;
        if (this.length < 0) this.status = this.nextStatus;
        else {
            if (this.length === this.page.length) this.bytes.set(this.page, this.base);
            else this.bytes.fill(255, this.base, this.base + this.length);
            this.revision++;
        }
        this.length = 0;
    }
}
