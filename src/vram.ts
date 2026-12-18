import type { CpuId, Width } from "./ipc.js";

// Decode once when VRAMCNT changes. A 16 KiB page can select several banks.
// Their read data is ORed on the bus and a write reaches every selected bank.
const page = 0x4000;

export class VideoWindow {
    private readonly slots: DataView[][];
    #revision = 0;
    get revision() { return this.#revision; }
    constructor(pages: number) {
        this.slots = Array.from({ length: pages }, () => []);
    }
    clear() {
        this.#revision++;
        for (const slot of this.slots) slot.length = 0;
    }
    map(bank: DataView, first = 0, pages = bank.byteLength / page) {
        this.#revision++;
        for (let i = 0; i < pages; i++) this.slots[first + i].push(bank);
    }

    byte(address: number) {
        const banks = this.slots[(address >>> 14) & (this.slots.length - 1)];
        if (banks.length === 1) {
            const bank = banks[0];
            return bank.getUint8(address & (bank.byteLength - 1));
        }
        let value = 0;
        for (let i = 0; i < banks.length; i++) {
            const bank = banks[i];
            value |= bank.getUint8(address & (bank.byteLength - 1));
        }
        return value;
    }

    half(address: number) {
        const banks = this.slots[(address >>> 14) & (this.slots.length - 1)];
        if (banks.length === 1) {
            const bank = banks[0];
            return bank.getUint16(address & (bank.byteLength - 1), true);
        }
        let value = 0;
        for (let i = 0; i < banks.length; i++) {
            const bank = banks[i];
            value |= bank.getUint16(address & (bank.byteLength - 1), true);
        }
        return value;
    }

    // Aligned tile words stay within a single 16 KiB mapping.
    word(address: number) {
        const banks = this.slots[(address >>> 14) & (this.slots.length - 1)];
        if (banks.length === 1) {
            const bank = banks[0];
            return bank.getInt32(address & (bank.byteLength - 1), true);
        }
        let value = 0;
        for (const bank of banks) value |= bank.getUint32(address & (bank.byteLength - 1), true);
        return value;
    }

    write(address: number, width: Width, value: number) {
        this.#revision++;
        const banks = this.slots[(address >>> 14) & (this.slots.length - 1)];
        for (const bank of banks) {
            const offset = address & (bank.byteLength - 1);
            if (width === 32) bank.setUint32(offset, value, true);
            else if (width === 16) bank.setUint16(offset, value, true);
            else bank.setUint8(offset, value);
        }
    }
}

const sizes = [8, 8, 8, 8, 4, 1, 1, 2, 1];
const masks = [0x9b, 0x9b, 0x9f, 0x9f, 0x87, 0x9f, 0x9f, 0x83, 0x83];

export class Vram {
    private readonly banks = sizes.map(n => new DataView(new ArrayBuffer(n * page)));
    private readonly control = new Uint8Array(9);
    readonly bg = [new VideoWindow(32), new VideoWindow(8)];
    readonly obj = [new VideoWindow(16), new VideoWindow(8)];
    readonly bgColors = [new VideoWindow(2), new VideoWindow(2)];
    readonly objColors = [new VideoWindow(1), new VideoWindow(1)];
    readonly texture = new VideoWindow(32);
    readonly textureColors = new VideoWindow(8);
    readonly lcd = new VideoWindow(64);
    private readonly arm7 = new VideoWindow(16);
    private readonly views = [...this.bg, ...this.obj, this.lcd, this.arm7, ...this.bgColors, ...this.objColors,
        this.texture, this.textureColors];
    status = 0;

    // WRAMCNT occupies byte 7 between banks G and H.
    registers(offset: number, width: Width, value?: number) {
        let changed = false;
        for (let i = 0; value !== undefined && i < width / 8; i++) {
            const lane = offset + i - 0x240;
            if (lane === 7 || lane > 9) continue;
            const bank = lane > 7 ? lane - 1 : lane;
            const next = (value >>> (8 * i)) & masks[bank];
            if (this.control[bank] !== next) {
                this.control[bank] = next;
                changed = true;
            }
        }
        if (changed) this.remap();
        const c = this.control;
        if (offset < 0x244) return c[0] | c[1] << 8 | c[2] << 16 | c[3] << 24;
        if (offset < 0x248) return c[4] | c[5] << 8 | c[6] << 16;
        return c[7] | c[8] << 8;
    }

    remap() {
        for (const view of this.views) view.clear();
        this.status = 0;
        let lcdPage = 0;
        for (let i = 0; i < 9; i++) {
            const ctrl = this.control[i], bank = this.banks[i], base = lcdPage;
            lcdPage += sizes[i];
            if (!(ctrl & 0x80)) continue;
            const mode = ctrl & 7, slot = (ctrl >> 3) & 3;
            if (!mode) this.lcd.map(bank, base);
            else if (i < 4) { // A–D, 128 KiB each
                if (mode === 1) this.bg[0].map(bank, slot * 8);
                if (mode === 2) {
                    if (i < 2) this.obj[0].map(bank, (slot & 1) * 8);
                    else {
                        this.arm7.map(bank, (slot & 1) * 8);
                        this.status |= 1 << (i - 2);
                    }
                }
                if (mode === 3) this.texture.map(bank, slot * 8);
                if (mode === 4) (i === 2 ? this.bg[1] : this.obj[1]).map(bank);
            } else if (i === 4) { // E
                if (mode === 1) this.bg[0].map(bank);
                if (mode === 2) this.obj[0].map(bank);
                if (mode === 3) this.textureColors.map(bank);
                if (mode === 4) this.bgColors[0].map(bank, 0, 2);
            } else if (i < 7) { // F/G skip address bit 15
                if (mode === 1 || mode === 2) {
                    const target = mode === 1 ? this.bg[0] : this.obj[0];
                    const start = (slot & 1) | ((slot & 2) << 1);
                    target.map(bank, start);
                    target.map(bank, start + 2);
                }
                if (mode === 3) this.textureColors.map(bank, (slot & 1) | ((slot & 2) << 1));
                if (mode === 4) this.bgColors[0].map(bank, slot & 1);
                if (mode === 5) this.objColors[0].map(bank);
            } else if (i === 7) { // H
                if (mode === 1) {
                    this.bg[1].map(bank);
                    this.bg[1].map(bank, 4);
                }
                if (mode === 2) this.bgColors[1].map(bank);
            } else { // I
                if (mode === 1) {
                    this.bg[1].map(bank, 2, 2);
                    this.bg[1].map(bank, 6, 2);
                }
                if (mode === 2) this.obj[1].map(bank, 0, 8);
                if (mode === 3) this.objColors[1].map(bank);
            }
        }
    }

    access(cpu: CpuId, address: number, width: Width, value?: number) {
        const port = cpu === 7 ? this.arm7 : this.views[Math.min(4, (address >>> 21) & 7)];
        if (value !== undefined) {
            if (cpu === 7 || width !== 8) port.write(address, width, value);
            return 0;
        }
        if (width === 8) return port.byte(address);
        const lo = port.half(address);
        return width === 16 ? lo : (lo | port.half(address + 2) << 16) >>> 0;
    }
}
