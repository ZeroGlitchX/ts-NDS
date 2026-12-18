import { test } from "node:test";
import assert from "node:assert/strict";
import { Machine } from "../dist/machine.js";
import { fixture } from "./fixture.mjs";

const main = 0x02000000, shared = 0x03000000, ram = main + 0x2000;
const loop = 0xeafffffe;
const machine = (...code9) => Machine.directEntry(fixture({code9, code7: [loop]}));

test("all four WRAM assignments remap the original bytes, including the ARM7 private fallback", () => {
    const {bus, arm7, arm9} = machine(loop);
    const select = mode => {
        bus.write(arm9, 0x04000247, 8, mode);
        assert.equal(bus.read(arm7, 0x04000241, 8), mode);
        assert.equal(bus.read(arm9, 0x04000244, 32), mode << 24);
    };
    bus.write(arm9, ram, 32, 17);
    assert.equal(bus.peekWord(7, ram + 0xc00000), 17);
    select(0);
    bus.write(arm9, shared, 32, 11);
    bus.write(arm9, shared + 0x4000, 32, 22);
    assert.equal(bus.peekWord(7, shared), loop);
    assert.equal(bus.peekWord(9, shared + 0xff8000), 11);
    select(1);
    assert.equal(bus.peekWord(9, shared), 22);
    assert.equal(bus.peekWord(7, shared + 0x4000), 11);
    select(2);
    assert.equal(bus.peekWord(9, shared + 0x4000), 11);
    assert.equal(bus.peekWord(7, shared + 0x4000), 22);
    select(3);
    bus.write(arm7, 0x04000241, 8, 0);
    assert.equal(bus.peekWord(7, shared), 11);
    assert.equal(bus.peekWord(7, shared + 0x7fc000), 22);
    assert.throws(() => bus.peekWord(9, shared), /unmapped/);
    assert.equal(bus.peekWord(7, 0x03ff0000), loop);
});

test("ARM9 MRC and MCR use CP15 and reject user access", () => {
    const {arm9} = machine(0xee100f10, 0xee011f10, 0xee112f10, 0xee100f10);
    arm9.r[1] = 0x10000;
    for (let i = 0; i < 3; i++) arm9.step();
    assert.deepEqual([...arm9.r.slice(0, 3)], [0x41059461, 0x10000, 0x10078]);
    arm9.cpsr = 0x10;
    arm9.step();
    assert.deepEqual([arm9.pc, arm9.cpsr], [4, 0x9b]);
});

test("DTCM load mode and mirrors isolate ARM9 data from fetches, ARM7 and DMA", () => {
    const {arm9, arm7, bus} = machine(loop);
    const cp = bus.cp15;
    cp.write(9, 1, 0, main | 12); // 32 KiB window over 16 KiB
    cp.write(1, 0, 0, 0x30000);
    bus.write(arm9, main, 32, 42);
    assert.equal(bus.read(arm9, main, 32), loop);
    cp.write(1, 0, 0, 0x10000);
    assert.equal(bus.read(arm9, main + 0x4000, 32), 42);
    assert.equal(bus.fetch(arm9), loop);
    assert.equal(bus.read(arm7, main, 32), loop);
    assert.equal(bus.read({id: 9, dma: 0}, main, 32), loop);
    cp.write(9, 1, 1, 0x0200000e); // Fixed zero base and 64 KiB virtual window
    cp.write(1, 0, 0, 0x40000);
    bus.write(arm9, 0, 32, 0xe3a0102a);
    arm9.pc = 0x8000;
    arm9.step();
    assert.equal(arm9.r[1], 42);
    assert.throws(() => bus.peekWord(9, 0), /unmapped/);
});

function region(cp) {
    cp.write(6, 0, 0, main | 43); // 4 MiB
    cp.write(5, 0, 0, 3);
    cp.write(5, 0, 1, 3);
    cp.write(1, 0, 0, 1);
}

test("higher protection regions override lower ones, aborting user and STRT writes before writeback", () => {
    for (const [op, mode] of [[0xe4801004, 0x10], [0xe4a01004, 0x13]]) {
        const {bus, arm9} = machine(op);
        const cp = bus.cp15;
        region(cp);
        cp.write(6, 1, 0, ram | 23); // 4 KiB
        cp.write(5, 0, 2, 0x23); // privileged write only in region 1
        assert.equal(cp.read(5, 0, 0), 11);
        arm9.cpsr = mode;
        arm9.r.set([ram, 12]);
        arm9.step();
        assert.deepEqual([arm9.pc, arm9.r[14], arm9.cpsr, arm9.r[0]], [0x10, main + 8, 0x97, ram]);
        assert.equal(bus.peekWord(9, ram), 0);
    }
});

test("instruction protection can fault while the same location remains readable as data", () => {
    const {arm9, bus} = machine(loop);
    region(bus.cp15);
    bus.cp15.write(5, 0, 3, 0);
    assert.equal(bus.read(arm9, main, 32), loop);
    arm9.step();
    assert.deepEqual([arm9.pc, arm9.r[14], arm9.cpsr], [0x0c, main + 4, 0xd7]);
});

function caches(bus, writeBack = true) {
    const cp = bus.cp15;
    region(cp);
    cp.write(6, 1, 0, 0x04000017); // Uncached I/O page for DMA registers
    cp.write(5, 0, 0, 0x0f);
    cp.write(2, 0, 0, 1);
    cp.write(2, 0, 1, 1);
    cp.write(3, 0, 0, Number(writeBack));
    cp.write(1, 0, 0, 0x1005);
    return cp;
}

test("write-back data reaches an actual DMA read only after a clean, and DMA writes require invalidation", () => {
    const m = machine(loop), {arm9, bus} = m;
    const cp = caches(bus);
    const copy = () => {
        bus.write(arm9, 0x040000b0, 32, ram);
        bus.write(arm9, 0x040000b4, 32, ram + 64);
        bus.write(arm9, 0x040000b8, 32, 0x84000001);
        m.runUntil(() => !bus.io[9].activeDma, 32);
    };
    bus.write(arm9, ram, 32, 7); // miss bypasses
    assert.equal(bus.peekWord(9, ram), 7);
    assert.equal(bus.read(arm9, ram, 32), 7);
    bus.write(arm9, ram, 32, 42);
    assert.equal(bus.read(arm9, ram, 32), 42);
    copy();
    assert.equal(bus.peekWord(7, ram + 64), 7);
    assert.equal(bus.read(arm9, ram + 64, 32), 7);
    cp.write(7, 10, 1, ram + 12);
    copy();
    assert.equal(bus.peekWord(7, ram + 64), 42);
    assert.equal(bus.read(arm9, ram + 64, 32), 7);
    cp.write(7, 6, 1, ram + 64);
    assert.equal(bus.read(arm9, ram + 64, 32), 42);
});

test("write-through, instruction cache coherency and four-way dirty eviction", () => {
    const {arm9, arm7, bus} = machine(loop);
    const cp = caches(bus, false);
    assert.equal(bus.fetch(arm9), loop);
    bus.write(arm7, main, 32, 1);
    assert.equal(bus.fetch(arm9), loop);
    cp.write(7, 5, 1, main);
    assert.equal(bus.fetch(arm9), 1);
    bus.read(arm9, ram, 32);
    bus.write(arm9, ram, 32, 80);
    assert.equal(bus.peekWord(7, ram), 80);
    cp.write(3, 0, 0, 1);
    bus.write(arm9, ram, 32, 81);
    for (let i = 1; i < 4; i++) bus.read(arm9, ram + 1024 * i, 32);
    assert.equal(bus.peekWord(7, ram), 80);
    bus.read(arm9, ram + 4096, 32);
    assert.equal(bus.peekWord(7, ram), 81);
});

test("stalled LDM resumes across cache lines even after loading its own base register", () => {
    const events = [];
    const m = Machine.directEntry(fixture({code9: [0xe8d00003], code7: [loop]}), e => events.push(e));
    const {arm9, arm7, bus} = m;
    const base = ram + 28;
    caches(bus);
    bus.write(arm7, base, 32, 0);
    bus.write(arm7, base + 4, 32, 42);
    bus.fetch(arm9);
    bus.read(arm9, base, 32);
    arm9.r[0] = base;
    // ARM7 holds the external RAM bus until tick 2. Both the ARM9 fetch
    // and the first data word hit their respective caches at tick 0.
    bus.begin(arm7);
    bus.read(arm7, ram, 32);
    arm7.tick = bus.finish(0);
    events.length = 0;
    m.runUntil(() => arm9.pc !== main, 20);
    assert.deepEqual([...arm9.r.slice(0, 2)], [0, 42]);
    assert.deepEqual(events.filter(e => e.cpu === 9).map(e => [e.kind, e.address]), [
        ["fetch", main], ["read", base], ["stall", base + 4], ["read", base + 4]
    ]);
});

test("cacheable empty Slot-2 header probes obey the bus grant at line fill", () => {
    const { bus, arm9 } = machine(loop);
    const cp = bus.cp15;
    cp.write(6, 0, 0, 0x08000000 | 49);
    cp.write(5, 0, 0, 3);
    cp.write(2, 0, 0, 1);
    cp.write(1, 0, 0, 5);
    assert.equal(bus.read(arm9, 0x080000b2, 8), 0x59);
    bus.write({ id: 9, dma: 0 }, 0x04000204, 16, 128);
    assert.equal(bus.read(arm9, 0x080000a0, 32), 0x00510050);
    cp.write(7, 6, 0, 0);
    assert.equal(bus.read(arm9, 0x080000b2, 8), 0);
});

test("fetch mapping respects privilege, I-cache maintenance and a changed TCM mapping", () => {
    const { bus, arm9 } = machine(loop);
    const cp = caches(bus);
    cp.write(5, 0, 1, 1);
    assert.equal(bus.fetch(arm9), loop);
    assert.equal(cp.instructionRam(main + 28, false), cp.fetch(main, false));
    assert.equal(cp.instructionRam(main + 32, false), undefined);
    assert.equal(cp.instructionRam(main, true), undefined);
    arm9.cpsr = 0x10;
    assert.throws(() => bus.fetch(arm9), /protection/);
    arm9.cpsr = 0x1f;
    bus.write({ id: 9, tick: 0, dma: 0 }, main, 32, 0xabc);
    assert.equal(bus.fetch(arm9), loop);
    cp.write(7, 5, 1, main);
    assert.equal(cp.instructionRam(main, false), undefined);
    assert.equal(bus.fetch(arm9), 0xabc);
    cp.write(9, 1, 1, 0x22);
    cp.write(1, 0, 0, 0x40000);
    assert.equal(bus.fetch(arm9), 0);
    bus.write(arm9, main, 32, 123);
    assert.equal(bus.fetch(arm9), 123);
});

test("cached TCM reads respect permission changes, privilege and relocation", () => {
    const {bus, arm9} = Machine.directBoot(fixture());
    const cp = bus.cp15;
    cp.write(6, 0, 0, 0x3f);
    cp.write(5, 0, 0, 1);
    cp.write(5, 0, 1, 1);
    cp.write(1, 0, 0, 0x52079);
    bus.write(arm9, shared, 8, 0x55);
    assert.equal(bus.read(arm9, shared, 8), 0x55);
    assert.equal(cp.localByte(shared, false), 0x55);
    assert.equal(cp.localByte(shared, true), undefined);
    assert.throws(() => bus.read(arm9, shared, 8, false, true), /protection/);
    cp.fetch(0x1fc, false);
    assert.ok(cp.instructionRam(0x100, false));
    assert.equal(cp.instructionRam(0x200, false), undefined);
    assert.equal(cp.instructionRam(0x100, true), undefined);
    cp.write(9, 1, 0, 0x027e000a);
    assert.equal(cp.localByte(shared, false), undefined);
    assert.equal(bus.read(arm9, 0x027e0000, 8), 0x55);
    cp.write(5, 0, 0, 0);
    assert.equal(cp.localByte(0x027e0000, false), undefined);
    assert.throws(() => bus.read(arm9, 0x027e0000, 8), /protection/);
});
