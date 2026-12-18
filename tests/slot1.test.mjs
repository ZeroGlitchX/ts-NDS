import assert from "node:assert/strict";
import { test } from "node:test";
import { Bus } from "../dist/bus.js";
import { Machine } from "../dist/machine.js";
import { NitroFiles } from "../dist/nitro.js";
import { crc16 } from "../dist/card.js";
import { bootCard, colors } from "./boot.mjs";
import { fixture } from "./fixture.mjs";

const exmem = 0x04000204, aux = 0x040001a0, ctrl = aux + 4, cmd = aux + 8, data = 0x04100010;
const nine = { id: 9, tick: 0 }, seven = { id: 7, tick: 0 };

function command(bus, cpu, opcode, addr, length = 7, flags = 0) {
    bus.write(cpu, aux, 16, 0xc000);
    for (let i = 0; i < 8; i++) bus.write(cpu, cmd + i, 8, i === 0 ? opcode : i > 4 ? 0 : addr >>> (32 - i * 8));
    bus.write(cpu, ctrl, 32, 0xa0000000 | (length << 24) | flags);
}

test("Slot-1 latches command bytes, waits for the owner and raises IF19 after consumption", () => {
    const bus = new Bus();
    const image = bootCard();
    bus.loadCard(image);
    command(bus, nine, 0xb7, 0x9200);
    image.fill(0);
    bus.write(nine, cmd, 32, 0);
    bus.advance(119);
    assert.equal(bus.read(nine, ctrl, 32) >>> 31, 1);
    assert.equal(bus.read(nine, ctrl, 32) & 0x800000, 0);
    bus.advance(120);
    assert.ok(bus.read(nine, ctrl, 32) & 0x800000);
    assert.equal(bus.read(seven, data, 32), 0);
    assert.equal(bus.io[9].flags, 0);
    assert.equal(bus.read(nine, data, 16), colors[0]);
    assert.ok(bus.read(nine, ctrl, 32) & 0x800000);
    assert.equal(bus.read(nine, data, 32), colors[0]);
    assert.equal(bus.read(nine, ctrl, 32) & 0x80800000, 0);
    assert.equal(bus.io[9].flags, 1 << 19);
});

test("B7 address redirection, unaligned reads, 4 KiB wrap and padding of trimmed data", () => {
    const card = bootCard();
    card.set([0x41, 0x42, 0x43, 0x44], 0x8000);
    card.set([0x45, 0x46], 0x8ffe);
    for (const [address, expected] of [[0x6000, 0x44434241], [0x8ffe, 0x42414645],
        [0x9201, 0xe0000080], [0x9400, 0xffffffff]]) {
        const bus = new Bus();
        bus.loadCard(card);
        command(bus, nine, 0xb7, address);
        bus.advance(120);
        assert.equal(bus.read(nine, data, 32), expected);
    }
});

test("a pending word blocks subsequent requests, including the next sector gap", () => {
    const bus = new Bus();
    bus.loadCard(bootCard());
    command(bus, nine, 0xb7, 0x9000, 2, 0x08030002);
    assert.equal(bus.slot.deadline, (8 + 2 + 3 + 4) * 16);
    bus.advance(1000);
    assert.equal(bus.slot.deadline, Infinity);
    let tick = 1000;
    for (let i = 0; i < 128; i++) {
        bus.advance(tick);
        const got = bus.read({ id: 9, tick }, data, 32);
        if (!i) assert.equal(got, 0x9200);
        tick += 64;
    }
    assert.equal(bus.slot.deadline, tick + 48);
    bus.advance(tick + 48);
    assert.equal(bus.read({ id: 9, tick: tick + 48 }, data, 32), colors[0]);
});

test("EXMEMCNT grants ARM7 command and card DMA without allowing it to seize ownership", () => {
    const m = Machine.directEntry(bootCard()), bus = m.bus;
    bus.io[9].halted = bus.io[7].halted = true;
    bus.write(seven, exmem, 16, 0x800);
    assert.equal(bus.slot.owner, 9);
    bus.write(nine, exmem + 1, 8, 8);
    assert.equal(bus.read(seven, exmem, 16) & 0x800, 0x800);
    command(bus, nine, 0xb7, 0x9000);
    assert.equal(bus.slot.deadline, Infinity);
    const dma = 0x040000bc;
    bus.write(seven, dma, 32, data);
    bus.write(seven, dma + 4, 32, 0x03801000);
    bus.write(seven, dma + 8, 32, 0xe5000001);
    command(bus, seven, 0xb8, 0);
    m.runTo(130);
    assert.equal(bus.peekWord(7, 0x03801000), bus.slot.chipId);
    assert.equal(bus.io[7].flags, (1 << 9) | (1 << 19));
    assert.equal(bus.io[9].flags, 0);
});

test("header, idle, chip ID and empty transfers use separate Slot-1 command paths", () => {
    const card = bootCard();
    for (const op of [0, 0x9f, 0x90, 0xb8]) {
        const bus = new Bus();
        bus.loadCard(card);
        command(bus, nine, op, 0);
        bus.advance(120);
        assert.equal(bus.read(nine, data, 32), op === 0 ? 0x4c4c4156 : op === 0x9f ? 0xffffffff : bus.slot.chipId);
    }
    const bus = new Bus();
    command(bus, nine, 0x9f, 0, 0);
    bus.advance(80);
    assert.equal(bus.io[9].flags, 1 << 19);
    assert.equal(bus.read(nine, ctrl, 32) >>> 31, 0);
});

test("file names and both processors' overlay records resolve through the FAT on a sliced image", () => {
    const image = bootCard(), v = new DataView(image.buffer);
    v.setUint32(0x58, 0x9020, true);
    v.setUint32(0x5c, 32, true);
    v.setUint16(0x15e, crc16(image.subarray(0, 0x15e)), true);
    const container = new Uint8Array(image.length + 4);
    container.set(image, 3);
    const files = new NitroFiles(container.subarray(3, 3 + image.length));
    assert.deepEqual(files.path("/tap.bin"), files.file(0));
    for (const cpu of [9, 7]) {
        const overlay = files.overlay(cpu, 7);
        assert.equal(overlay.address, 0x02002200);
        assert.equal(overlay.size, 512);
        assert.equal(overlay.file.start, 0x9200);
        assert.deepEqual(overlay.file.bytes, image.subarray(0x9200));
    }
    assert.throws(() => files.overlay(7, 5), /Unknown ARM7/);
    assert.throws(() => files.file(1), /Invalid file ID/);
});

test("bounded directory traversal and malformed Nitro tables fail without a wrapped offset", () => {
    const image = bootCard(), v = new DataView(image.buffer);
    v.setUint32(0x44, 32, true);
    v.setUint16(0x15e, crc16(image.subarray(0, 0x15e)), true);
    image.set([16,0,0,0,0,0,2,0, 23,0,0,0,0,0,0,240, 131,100,105,114,1,240,0, 7,116,97,112,46,98,105,110,0], 0x9040);
    const files = new NitroFiles(image);
    assert.equal(files.path("dir/tap.bin").end, 0x9400);
    assert.throws(() => files.path("dir/wrong.bin"), /Unknown Nitro/);
    v.setUint32(0x9004, 0xffffffff, true);
    assert.throws(() => files.file(0), /extent/);
    image[0x9057] = 127;
    assert.throws(() => files.path("dir/tap.bin"), /Truncated/);
    v.setUint32(0x9040, 0xfffffff0, true);
    assert.throws(() => files.path("dir/tap.bin"), /offset/);
    assert.throws(() => new NitroFiles(fixture()).file(0), /Nitro table/);
});

test("the unpopulated Slot-2 bus follows its own EXMEMCNT grant without a cartridge", () => {
    const bus = new Bus();
    bus.write(nine, 0x08000080, 32, 0x01234567);
    assert.equal(bus.read(nine, 0x08000080, 32), 0x00410040);
    assert.equal(bus.read(nine, 0x0a000000, 8), 255);
    assert.equal(bus.read(seven, 0x08000080, 16), 0);
    bus.write(nine, exmem, 16, 128);
    assert.equal(bus.read(seven, 0x08000080, 16), 64);
    assert.equal(bus.read(nine, 0x08000080, 32), 0);
    assert.equal(bus.slot.owner, 9);
    assert.equal(bus.read(seven, 0x04004700, 16), 0);
});
