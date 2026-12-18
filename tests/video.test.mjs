import assert from "node:assert/strict";
import { test } from "node:test";
import { Bus } from "../dist/bus.js";
import { rgb555 } from "../dist/engine2d.js";
import { Machine } from "../dist/machine.js";
import { displayProbe, digest } from "./display.mjs";
import { fixture } from "./fixture.mjs";

const io = 0x04000000, banks = io + 0x240, lcd = 0x06800000, bg = 0x06000000;
const line = 4260, frame = 1120380;
const nine = { id: 9, tick: 0 }, seven = { id: 7, tick: 0 };

test("all nine banks retain distinct LCDC data across remaps and share WRAMCNT lanes", () => {
    const bus = new Bus();
    const offsets = [0, 0x20000, 0x40000, 0x60000, 0x80000, 0x90000, 0x94000, 0x98000, 0xa0000];
    bus.write(nine, banks, 32, 0x80808080);
    bus.write(nine, banks + 4, 32, 0x02808080);
    bus.write(nine, banks + 8, 16, 0x8080);
    assert.equal(bus.read(seven, banks + 1, 8), 2);
    for (const [i, off] of offsets.entries()) {
        bus.write(nine, lcd + off, 16, 0x1230 + i);
        bus.write(nine, lcd + off, 8, 0xff);
    }
    bus.write(nine, banks, 32, 0x84848281);
    bus.write(nine, banks + 4, 32, 0x028d8484);
    bus.write(nine, banks + 8, 16, 0x8382);
    assert.equal(bus.read(nine, lcd, 16), 0);
    for (const [i, address] of [bg, 0x06400000, 0x06200000, 0x06600000].entries()) {
        assert.equal(bus.read(nine, address, 16), 0x1230 + i);
    }
    const { bgColors, objColors } = bus.video.vram;
    assert.equal(bgColors[0].half(0), 0x1234 | 0x1235);
    assert.equal(objColors[0].half(0), 0x1236);
    assert.equal(bgColors[1].half(0), 0x1237);
    assert.equal(objColors[1].half(0), 0x1238);
    bus.write(nine, banks + 4, 32, 0x02918981);
    bus.write(nine, banks + 8, 16, 0x8181);
    for (const [i, address] of [bg, bg + 0x4000, bg + 0x10000, 0x06200000, 0x06208000].entries()) {
        assert.equal(bus.read(nine, address, 16), 0x1230 | (4 + i));
    }
    assert.equal(bus.read(nine, 0x06218000, 16), 0x1238);
    bus.write(nine, banks + 9, 8, 0x82);
    assert.equal(bus.read(nine, 0x06600000, 16), 0x1233 | 0x1238);
});

test("overlapping banks OR reads and broadcast writes without copying memory on remap", () => {
    const bus = new Bus();
    bus.write(nine, banks, 16, 0x8981);
    bus.write(nine, bg, 32, 0x8000aabb);
    bus.write(nine, bg + 0x20000, 32, 0x00775500);
    bus.write(nine, banks + 1, 8, 0x81);
    assert.equal(bus.peekWord(9, bg + 0x80000), 0x8077ffbb);
    bus.write(nine, bg, 16, 0x8888);
    bus.write(nine, banks, 16, 0x8080);
    assert.equal(bus.read(nine, lcd, 32), 0x80008888);
    assert.equal(bus.read(nine, lcd + 0x20000, 32), 0x00778888);
    assert.equal(bus.read(nine, bg, 32), 0);
});

test("ARM7 VRAM C/D status, ARM7 byte stores and ARM9-only video memories", () => {
    const bus = new Bus();
    bus.write(nine, banks + 2, 16, 0x8a82);
    assert.equal(bus.read(seven, banks, 16), 0x303);
    bus.write(seven, bg + 0x20001, 8, 0x5a);
    assert.equal(bus.read(nine, bg + 0x20000, 16), 0);
    bus.write(nine, banks + 3, 8, 0x80);
    assert.equal(bus.read(seven, banks, 8), 1);
    assert.equal(bus.read(seven, bg + 0x20000, 16), 0);
    assert.equal(bus.read(nine, lcd + 0x60000, 16), 0x5a00);
    for (const base of [0x05000000, 0x07000000]) {
        bus.write(nine, base, 32, 0x44332211);
        bus.write(nine, base, 8, 0xff);
        bus.write(seven, base, 16, 0xf00d);
        assert.equal(bus.read(nine, base + 0x800, 32), 0x44332211);
        assert.equal(bus.read(seven, base, 16), 0);
        bus.write(nine, io + 0x304, 16, 0x201);
        assert.equal(bus.read(nine, base, 16), 0);
        bus.write(nine, io + 0x304, 16, 0x203);
    }
});

test("HBlank flags and IRQs are independent, VCOUNT has a ninth compare bit and VBlank ends at 262", () => {
    const bus = new Bus();
    const status = cpu => bus.read(cpu, io + 4, 16);
    bus.write(nine, io + 4, 16, 0x033f);
    bus.write(seven, io + 4, 16, 0x02b0);
    bus.advance(3211);
    assert.equal(status(nine), 0x0338);
    bus.advance(3212);
    assert.equal(status(nine), 0x033a);
    assert.equal(bus.io[9].flags, 2);
    assert.equal(status(seven), 0x02b0);
    bus.advance(3226);
    assert.equal(bus.io[7].flags, 2);
    bus.advance(line);
    assert.equal(status(seven) & 2, 0);
    bus.advance(line * 3 - 1);
    assert.equal(bus.io[9].flags & 4, 0);
    bus.advance(line * 3);
    assert.equal(bus.read(nine, io + 4, 32), 0x3033c);
    assert.equal(bus.io[9].flags, 6);
    bus.advance(line * 192);
    assert.equal(status(nine) & 1, 1);
    assert.equal(bus.io[9].flags, 7);
    assert.equal(bus.io[7].flags, 2);
    bus.advance(line * 258);
    assert.equal(bus.read(seven, io + 6, 16), 258);
    assert.equal(status(seven) & 5, 5);
    assert.equal(bus.io[7].flags, 6);
    bus.advance(line * 262);
    assert.equal(status(nine) & 1, 0);
    bus.advance(frame);
    assert.equal(bus.video.line, 0);
    assert.equal(bus.video.frame, 1);
});

test("VBlank triggers both DMA controllers, with no ARM9 HBlank requests on hidden lines", () => {
    const bus = new Bus();
    for (const cpu of [nine, seven]) bus.write(cpu, io + 0xb8, 32, (cpu === nine ? 0x88000000 : 0x90000000) | 1);
    bus.advance(line * 192 - 1);
    assert.equal(bus.io[9].activeDma, undefined);
    assert.equal(bus.io[7].activeDma, undefined);
    bus.advance(line * 192);
    assert.equal(bus.io[9].activeDma.index, 0);
    assert.equal(bus.io[7].activeDma.index, 0);
    bus.write(nine, io + 0xc4, 32, 0x90000001);
    bus.advance(frame);
    assert.equal(bus.io[9].dma[1].active, false);
    bus.advance(frame + 3212);
    assert.equal(bus.io[9].dma[1].active, true);
});

test("capture uses an LCDC destination before master brightness, wraps and clears at line 192", () => {
    const bus = new Bus();
    bus.write(nine, banks, 8, 0x80);
    bus.write(nine, io, 32, 1 << 16);
    bus.write(nine, 0x05000000, 16, 0x6137);
    bus.write(nine, io + 0x6c, 16, 0x8010);
    bus.write(nine, io + 0x64, 32, 0x801c0000); // 256 × 64 at +0x18000
    bus.advance(64 * line);
    assert.equal(bus.read(nine, io + 0x64, 32) >>> 31, 1);
    assert.equal(bus.read(nine, lcd + 0x1fffe, 16), 0xe137);
    assert.equal(bus.read(nine, lcd, 16), 0);
    assert.equal(bus.video.lower[255], 0);
    bus.advance(192 * line);
    assert.equal(bus.read(nine, io + 0x64, 32) >>> 31, 0);
    bus.write({ ...nine, tick: 192 * line }, io + 0x64, 32, 0x802c0000);
    bus.advance(frame + 128 * line);
    assert.equal(bus.read(nine, lcd, 16), 0xe137);
    assert.equal(bus.read(nine, lcd + 0x8000, 16), 0);
});

test("A+B capture reads an unmodified VRAM line, honors source alpha and packs the 128-pixel output", () => {
    const bus = new Bus();
    bus.write(nine, banks, 16, 0x8080);
    bus.write(nine, io, 32, 0x20000);
    bus.write(nine, 0x05000000, 16, 31);
    bus.write(nine, lcd, 32, 0x7c00fc00);
    bus.write(nine, lcd + 512, 16, 0x83e0);
    bus.write(nine, io + 0x64, 32, 0xc4010808);
    bus.advance(2 * line);
    assert.equal(bus.video.lower[0], 62 << 12);
    assert.equal(bus.video.lower[1], 62 << 12);
    assert.equal(bus.read(nine, lcd + 0x20000, 16), 0xbc0f);
    assert.equal(bus.read(nine, lcd + 0x20002, 16), 0x800f);
    assert.equal(bus.read(nine, lcd + 0x20100, 16), 0x81ef);
});

test("FIFO DMA supplies four words per burst to both the display and capture", () => {
    const machine = Machine.directEntry(fixture());
    const {bus} = machine;
    bus.io[9].halted = bus.io[7].halted = true;
    bus.write(nine, banks, 8, 0x80);
    bus.write(nine, io, 32, 0x30000);
    bus.write(nine, io + 0x64, 32, 0xa2100000);
    for (let x = 0; x < 256; x++) bus.write(nine, 0x02001000 + 2 * x, 16, 0x8000 | x);
    bus.write(nine, io + 0xb0, 32, 0x02001000);
    bus.write(nine, io + 0xb4, 32, io + 0x68);
    bus.write(nine, io + 0xb8, 32, 0xa6400004);
    machine.runUntil(m => m.bus.video.line === 1);
    for (let x = 0; x < 256; x++) {
        assert.equal(rgb555(bus.video.lower[x]), x);
        assert.equal(bus.read(nine, lcd + 2 * x, 16), 0x8000 | x);
    }
});

test("ARM9 VBlank swap, 192 HBlank transfers per frame, paired hashes and full remapped capture", () => {
    const {machine, frames, events} = displayProbe();
    const [first, second] = frames;
    assert.equal(machine.tick, 2 * frame);
    const writes = events.filter(e => e.dma === 0);
    assert.equal(writes.length, 384);
    for (const [i, e] of writes.entries()) {
        assert.equal(e.tick, Math.floor(i / 192) * frame + (i % 192) * line + 3214);
        assert.equal(e.address, 0x07000002);
    }
    assert.deepEqual(events.filter(e => e.dma === undefined).map(e => e.tick), [192 * line]);
    assert.equal(rgb555(first.lower[95 * 256 + 127]), 0x77ff);
    assert.equal(rgb555(first.lower[96 * 256 + 143]), 0x77ff);
    assert.notEqual(rgb555(first.lower[96 * 256 + 127]), 0x77ff);
    assert.equal(digest(first.upper), "5c29a146fff36c05c96b236335209c7ad53e65867d5b32563fa5c1dd97e078c8");
    assert.equal(digest(first.lower), "ec10cce35180d9b5074971e6076954800d6cea3fb58faa50207c5273dce3f689");
    assert.deepEqual(first.upper, second.lower);
    assert.deepEqual(first.lower, second.upper);
    for (let i = 0; i < 256 * 192; i++) {
        assert.equal(machine.bus.read(nine, bg + 0x28000 + i * 2, 16), 0x8000 | rgb555(first.lower[i]));
    }
});

test("FIFO upper halfword advances the ring and missing writes repeat old pixels", () => {
    const bus = new Bus();
    bus.write(nine, io, 32, 0x30000);
    bus.write(nine, io + 0x68, 16, 999);
    bus.write(nine, io + 0x68, 16, 1);
    bus.write(nine, io + 0x6a, 16, 2);
    for (let i = 3; i < 16; i += 2) bus.write(nine, io + 0x68, 32, i | (i + 1) << 16);
    bus.advance(3212);
    for (let x = 0; x < 256; x++) assert.equal(bus.video.lower[x], 2 * (1 + x % 16));
});

test("display start DMA begins on line 2 and disarms at line 194 even with repeat enabled", () => {
    const bus = new Bus();
    bus.write(nine, io + 0xb8, 32, 0x9a000001);
    bus.advance(2 * line - 1);
    assert.equal(bus.io[9].activeDma, undefined);
    bus.advance(2 * line);
    assert.equal(bus.io[9].activeDma.index, 0);
    bus.advance(194 * line);
    assert.equal(bus.io[9].activeDma, undefined);
    assert.equal(bus.read(nine, io + 0xb8, 32) >>> 31, 0);
});

test("a VCOUNT interrupt wakes a waiting ARM7 on the compare scanline", () => {
    const m = Machine.directEntry(fixture({ code7: [0xe3a01001, 0xeafffffe] }));
    m.bus.io[9].halted = m.bus.io[7].halted = true;
    m.bus.write(seven, io + 4, 16, 0x2520);
    m.bus.write(seven, io + 0x210, 32, 4);
    m.runUntil(() => m.bus.io[7].wake, 37 * line);
    assert.equal(m.tick, 37 * line);
    assert.equal(m.arm7.r[1], 0);
    m.step();
    assert.equal(m.arm7.r[1], 1);
    assert.equal(m.bus.io[9].flags, 0);
});

test("an enable written after row zero waits for the next frame, then respects LCDC bank ownership", () => {
    const bus = new Bus();
    bus.write(nine, banks, 8, 0x81);
    bus.write(nine, io, 32, 0x10000);
    bus.advance(line);
    bus.write({...nine, tick: line}, io + 0x64, 32, 0x80300000);
    bus.advance(192 * line);
    assert.equal(bus.read(nine, io + 0x64, 32) >>> 31, 1);
    bus.advance(frame + line);
    assert.equal(bus.read(nine, bg, 16), 0);
    bus.write({...nine, tick: frame + line}, banks, 8, 0x80);
    bus.advance(frame + line * 2);
    assert.equal(bus.read(nine, lcd + 512, 16), 0x8000);
});

test("tile reads follow a mirrored single bank through overlap and unmapping", () => {
    const bus = new Bus(), window = bus.video.vram.bg[0];
    const sample = () => [window.byte(0x8003), window.half(0x8002), window.word(0x8000)];
    bus.write(nine, banks + 4, 32, 0x808000); // F and G in LCDC
    bus.write(nine, lcd + 0x90000, 32, 0x80010002);
    bus.write(nine, lcd + 0x94000, 32, 0x10040008);
    bus.write(nine, banks + 5, 8, 0x81); // F mirrors at +32 KiB
    assert.deepEqual(sample(), [0x80, 0x8001, 0x80010002 | 0]);
    bus.write(nine, banks + 6, 8, 0x81);
    assert.deepEqual(sample(), [0x90, 0x9005, 0x9005000a | 0]);
    window.write(0x8000, 32, 0x01020304);
    for (const select of [0x8100, 0x0081]) {
        bus.write(nine, banks + 4, 32, select << 8);
        assert.deepEqual(sample(), [1, 0x0102, 0x01020304]);
    }
    bus.write(nine, banks + 4, 32, 0);
    assert.deepEqual(sample(), [0, 0, 0]);
});
