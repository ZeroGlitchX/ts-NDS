import { createHash } from "node:crypto";
import { Machine } from "../dist/machine.js";
import { fixture } from "./fixture.mjs";

const io = 0x04000000;
const rgb = (r, g, b) => r | (g << 5) | (b << 10);

export function digest(screen) {
    const bytes = new DataView(new ArrayBuffer(screen.length * 4));
    for (let i = 0; i < screen.length; i++) bytes.setUint32(i * 4, screen[i], true);
    return createHash("sha256").update(bytes).digest("hex");
}

// The host loads generated tile, bitmap and DMA data through the same mapped
// ports used by software. ARM9 swaps the LCDs on the first VBlank and sleeps.
export function displayProbe() {
    const events = [];
    const machine = Machine.directEntry(fixture({
        code9: [
            0xee070f90, // WFI
            0xe5801000, // STR r1,[r0]  POWCNT1
            0xe5832000, // STR r2,[r3]  IF
            0xe5854000, // STR r4,[r5]  IE
            0xee070f90, 0xeafffffe
        ],
        code7: [0xe5c01000, 0xeafffffe] // STRB r1,[r0]  HALTCNT
    }), e => { if (e.kind === "write" && (e.dma !== undefined || e.address === io + 0x304)) events.push(e); });
    const { arm9, arm7, bus } = machine;
    arm7.r.set([io + 0x301, 0x80]);
    arm9.r.set([io + 0x304, 0x8203, 1, io + 0x214, 0, io + 0x210]);
    const write = (address, value, width = 16) => bus.write(arm9, address, width, value);
    write(io + 0x240, 0x80848281, 32); // A=main BG, B=main OBJ, C=sub BG, D=capture
    write(io + 0x208, 1);
    write(io + 0x210, 1);
    write(io + 4, 8);
    write(io, 0x11110, 32);
    write(io + 8, 0x1001); // BG0, map at +32 KiB
    write(io + 0x1000, 0x10405, 32);
    write(io + 0x100c, 0x4084); // BG2, 256 × 256 direct color
    write(io + 0x64, 0x80370000, 32); // 256 × 192 to D +32 KiB

    // Tile map with 16 palette banks, interlocking wave crests and alternating flips.
    for (let bank = 0; bank < 16; bank++) {
        for (let pen = 1; pen <= 3; pen++) {
            write(0x05000000 + bank * 32 + pen * 2, rgb(pen * 2, 5 + bank + pen * 3, 12 + bank + pen));
        }
    }
    const crest = [1, 1, 2, 3, 4, 4, 3, 2];
    for (let y = 0; y < 8; y++) {
        let row = 0;
        for (let x = 0; x < 8; x++) row |= (y === crest[x] ? 3 : y < crest[x] ? 1 : 2) << (x * 4);
        write(0x06000000 + y * 4, row, 32);
    }
    for (let y = 0; y < 24; y++) {
        for (let x = 0; x < 32; x++) {
            const shade = 15 - Math.floor(y * 2 / 3);
            write(0x06008000 + (y * 32 + x) * 2, (shade << 12) | (((x + y) & 1) << 10));
        }
    }

    // A 16-pixel beacon. A one-halfword DMA changes its X coordinate after row 95.
    for (let i = 1; i < 128; i++) write(0x07000000 + i * 8, 0x200);
    write(0x05000202, rgb(31, 25, 4));
    write(0x05000204, rgb(31, 31, 29));
    for (let tile = 0; tile < 4; tile++) {
        for (let row = 0; row < 8; row++) {
            let bits = 0;
            for (let col = 0; col < 8; col++) {
                const x = (tile & 1) * 8 + col, y = (tile >> 1) * 8 + row;
                const d = Math.abs(2 * x - 15) + Math.abs(2 * y - 15);
                bits |= (d <= 6 ? 2 : d <= 16 ? 1 : 0) << (4 * col);
            }
            write(0x06400000 + tile * 32 + row * 4, bits, 32);
        }
    }
    write(0x07000000, 88);

    // Direct-color sky and sun above a pair of ridgelines on the other LCD.
    for (let y = 0; y < 192; y++) {
        for (let x = 0; x < 256; x++) {
            let color = rgb(9 + Math.min(22, y >> 2), 5 + (y >> 3), 29 - (y >> 3));
            if ((x - 155) ** 2 + (y - 92) ** 2 < 34 ** 2) color = rgb(31, 30, 17);
            if (y > 86 + (Math.abs(x - 45) * 3 >> 2) || y > 90 + (Math.abs(x - 205) >> 1)) color = rgb(12, 8, 22);
            if (y > 139 + (Math.abs((x + 24) % 96 - 48) >> 1)) color = rgb(4, 5, 14);
            write(0x06200000 + (y * 256 + x) * 2, color | 0x8000);
        }
    }

    for (let y = 0; y < 192; y++) write(0x02001000 + y * 2, 0x4000 | (y < 95 ? 120 : 136));
    function armSprite() {
        write(0x07000002, 0x4000 | 120);
        write(io + 0xb8, 0, 32);
        write(io + 0xb0, 0x02001000, 32);
        write(io + 0xb4, 0x07000002, 32);
        write(io + 0xb8, 0x92400001, 32); // repeat, HBlank, fixed destination
    }
    armSprite();
    const frames = [];
    for (let i = 0; i < 2; i++) {
        if (i) armSprite();
        const { upper, lower } = machine.runFrame();
        frames.push({ upper: upper.slice(), lower: lower.slice() });
        if (!i) write(io + 0x243, 0x89, 8); // D now at main BG +128 KiB
    }
    return { machine, frames, events };
}
