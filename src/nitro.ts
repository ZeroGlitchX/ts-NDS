import { inspectCard } from "./card.js";
import type { CpuId } from "./ipc.js";

// Inspection only. The guest must read these same bytes through the card bus.
// Offsets stay full JS numbers until checked, including on sliced or trimmed images.
export class NitroFiles {
    private readonly view: DataView;
    constructor(private readonly image: Uint8Array) {
        inspectCard(image, image.length);
        this.view = new DataView(image.buffer, image.byteOffset, image.length);
    }

    private word(at: number) { return this.view.getUint32(at, true); }

    private table(at: number, stride: number) {
        const start = this.word(at), length = this.word(at + 4);
        if (start < 512 || !length || length % stride || length > this.image.length - start) {
            throw new Error("Invalid Nitro table at header offset 0x" + at.toString(16));
        }
        return { start, end: start + length };
    }

    file(id: number) {
        const fat = this.table(0x48, 8);
        if (!Number.isInteger(id) || id < 0 || id >= (fat.end - fat.start) / 8) throw new RangeError("Invalid file ID");
        const start = this.word(fat.start + id * 8), end = this.word(fat.start + id * 8 + 4);
        if (end < start || end > this.image.length) throw new RangeError("Invalid file extent");
        return { id, start, end, bytes: this.image.slice(start, end) };
    }

    path(path: string) {
        const parts = path.replace(/^\//, "").split("/");
        const { start, end } = this.table(0x40, 1);
        if (end - start < 8) throw new Error("Incomplete name table");
        const count = this.view.getUint16(start + 6, true);
        if (!count || count > 4096 || count * 8 > end - start) throw new Error("Invalid directory count");
        let dir = 0;
        for (const [i, name] of parts.entries()) {
            const entry = start + dir * 8;
            let p = start + this.word(entry), id = this.view.getUint16(entry + 4, true);
            if (p < start + count * 8 || p >= end) throw new Error("Invalid name offset");
            let found = false;
            while (p < end) {
                const flag = this.image[p++];
                if (!flag) break;
                const length = flag & 127, folder = !!(flag & 128);
                if (!length || p + length + (folder ? 2 : 0) > end) throw new Error("Truncated name entry");
                const match = String.fromCharCode(...this.image.subarray(p, p + length)) === name;
                p += length;
                if (folder) {
                    const next = this.view.getUint16(p, true) - 0xf000;
                    if (next < 0 || next >= count) throw new Error("Invalid directory ID");
                    p += 2;
                    if (match && i < parts.length - 1) {
                        dir = next;
                        found = true;
                        break;
                    }
                } else {
                    if (match && i === parts.length - 1) return this.file(id);
                    id++;
                }
            }
            if (!found) break;
        }
        throw new Error("Unknown Nitro path " + path);
    }

    overlay(cpu: CpuId, id: number) {
        const { start, end } = this.table(cpu === 9 ? 0x50 : 0x58, 32);
        for (let p = start; p < end; p += 32) {
            if (this.word(p) !== id) continue;
            return { id, address: this.word(p + 4), size: this.word(p + 8), bss: this.word(p + 12),
                flags: this.word(p + 28), file: this.file(this.word(p + 24)) };
        }
        throw new Error("Unknown ARM" + cpu + " overlay " + id);
    }
}
