import assert from "node:assert/strict";
import { test } from "node:test";
import { Bus } from "../dist/bus.js";
import { Machine, TickLimit } from "../dist/machine.js";
import { fixture } from "./fixture.mjs";
import { conflict, masked, ownerDma, timeline } from "./timing.mjs";

const loop = 0xeafffffe;
const main = 0x02000000, ram = main + 0x2000, wram = 0x03800000;
const io = 0x04000000, dma = io + 0xb0, timer = io + 0x100, control = io + 0x184;
const send = io + 0x188, receive = 0x04100000, flags = io + 0x214;
const idle = () => Machine.directEntry(fixture({code9: [loop], code7: [loop]}));

test("a contested RAM transfer waits for a grant without a duplicate fetch or early read", () => {
    const {machine, events} = conflict();
    assert.deepEqual(events.map(e => [e.tick, e.cpu, e.kind]), [
        [0, 9, "fetch"], [0, 9, "write"], [0, 7, "fetch"], [0, 7, "stall"], [4, 7, "read"]
    ]);
    assert.equal(events[3].until, 4);
    assert.equal(machine.arm7.r[1], 42);
});

test("a masked receive edge survives until both IE and IME are enabled", () => {
    const {machine, events} = masked();
    assert.equal(machine.arm7.r[2], 1 << 18);
    assert.equal(machine.arm7.r[14], wram + 16);
    assert.deepEqual(events.filter(e => e.cpu === 7 && e.kind !== "fetch").map(e => [e.tick, e.kind, e.address]), [
        [0, "read", flags], [4, "write", io + 0x210], [6, "write", io + 0x208], [8, "exception", 0x18]
    ]);
    assert.equal(machine.bus.ipc.depth(9), 1);
});

test("DMA pauses the owner between the setup store and the next fetch while private ARM7 runs", () => {
    const {machine, events} = ownerDma();
    const transfers = events.filter(e => e.dma === 0);
    assert.deepEqual(transfers.map(e => e.tick), [2, 4, 6, 8, 10, 12, 14, 16]);
    assert.deepEqual(events.filter(e => e.cpu === 9 && e.kind === "fetch").map(e => e.tick), [0, 18]);
    assert.deepEqual(events.filter(e => e.cpu === 7).map(e => e.tick), [0, 2, 8, 10, 16]);
    assert.equal(machine.arm7.r[2], 3);
    assert.equal(machine.bus.io[9].flags, 1 << 8);
    assert.equal(machine.bus.io[7].flags, 0);
    for (let i = 0; i < 4; i++) assert.equal(machine.bus.peekWord(7, ram + 4 * i), 0x12345678);
});

test("equal-tick ordering and deadlines are reproducible on fresh machines", () => {
    const rows = timeline();
    assert.deepEqual(timeline(), rows);
    for (let i = 1; i < rows.length; i++) {
        if (rows[i].probe === rows[i - 1].probe) assert.ok(rows[i].tick >= rows[i - 1].tick);
    }
});

test("both FIFO interrupt edges latch once, W1C respects byte lanes, IPCSYNC requires peer enable", () => {
    const {arm7, arm9, bus} = idle();
    bus.write(arm9, control, 16, 0x8004);
    bus.write(arm7, control, 16, 0x8400);
    assert.equal(bus.read(arm9, flags, 32), 1 << 17);
    bus.write(arm9, flags + 2, 8, 2);
    bus.write(arm9, send, 32, 71);
    assert.equal(bus.read(arm7, flags, 32), 1 << 18);
    bus.write(arm7, flags, 16, 0xffff);
    assert.equal(bus.read(arm7, flags, 32), 1 << 18);
    bus.write(arm7, flags + 2, 16, 4);
    bus.write(arm9, send, 32, 72);
    assert.equal(bus.read(arm7, flags, 32), 0);
    assert.equal(bus.read(arm7, receive, 32), 71);
    assert.equal(bus.read(arm9, flags, 32), 0);
    assert.equal(bus.read(arm7, receive, 32), 72);
    assert.equal(bus.read(arm9, flags, 32), 1 << 17);
    bus.write(arm9, send, 32, 73);
    bus.write(arm9, control - 4, 16, 0x2000);
    assert.equal(bus.read(arm7, flags, 32), 1 << 18);
    bus.write(arm7, control - 4, 16, 0x4000);
    bus.write(arm9, control - 3, 8, 0x20);
    assert.equal(bus.read(arm7, flags, 32), 5 << 16);
});

test("timer prescalers, cascade IRQ, reload while running and independent CPU registers", () => {
    const bus = new Bus(), a = {id: 7, tick: 0}, b = {id: 9, tick: 0};
    bus.write(a, timer, 32, 0x00c1fffe);
    bus.write(a, timer + 4, 32, 0x00c4fffe);
    bus.write(b, timer, 32, 0x00800040);
    a.tick = b.tick = 128;
    assert.equal(bus.read(a, timer, 16), 0xffff);
    assert.equal(bus.read(b, timer, 16), 0x80);
    bus.write(a, timer, 16, 0xffff);
    bus.advance(256);
    a.tick = 256;
    assert.equal(bus.read(a, timer + 4, 16), 0xffff);
    assert.equal(bus.io[7].flags, 8);
    assert.equal(bus.deadline, 384);
    bus.advance(384);
    a.tick = 384;
    assert.equal(bus.read(a, timer + 4, 16), 0xfffe);
    assert.equal(bus.io[7].flags, 24);
    assert.equal(bus.io[9].flags, 0);
    bus.write(a, timer + 2, 16, 0);
    a.tick = 1024;
    assert.equal(bus.read(a, timer, 16), 0xffff);
});

test("HALTCNT wakes ARM7 without IME while ARM9 WFI still waits for IME", () => {
    const m = Machine.directEntry(fixture({code9: [0xee070f90, 0xe3a01001], code7: [0xe5c01000, 0xe3a02001, loop]}));
    const {arm7, arm9, bus} = m;
    arm7.r.set([io + 0x301, 0x80]);
    for (const cpu of [arm7, arm9]) {
        bus.write(cpu, io + 0x210, 32, 8);
        bus.write(cpu, timer, 32, 0x00c0fffb);
    }
    m.runUntil(() => arm7.r[2] === 1, 20);
    assert.equal(bus.io[7].halted, false);
    assert.equal(bus.io[9].halted, true);
    assert.equal(arm9.pc, main + 4);
    assert.equal(bus.io[9].flags, 8);
    bus.write(arm9, io + 0x208, 32, 1);
    m.runUntil(() => arm9.r[1] === 1, 20);
    assert.equal(bus.io[9].halted, false);
    assert.equal(arm9.cpsr, 0xd3); // IRQ entry remains masked
});

test("halted CPUs respect a budget before a future deadline and resume exactly at the timer edge", () => {
    const m = idle(), {bus, arm7} = m;
    bus.io[7].halted = bus.io[9].halted = true;
    assert.throws(() => m.runUntil(() => false, 3), TickLimit);
    assert.equal(m.tick, 3);
    arm7.tick = m.tick;
    bus.write(arm7, timer, 32, 0x00c0fffc);
    bus.write(arm7, io + 0x210, 32, 8);
    assert.throws(() => m.runUntil(() => false, 7), TickLimit);
    assert.equal(m.tick, 10);
    assert.equal(bus.io[7].flags, 0);
    m.runUntil(() => bus.io[7].wake, 1);
    assert.equal(m.tick, 11);
    assert.equal(arm7.pc, wram);
});

test("ARM7 DMA priority, count masks and repeated destination reload on a signaled VBlank", () => {
    const m = idle(), {bus, arm7} = m;
    const port = bus.io[7];
    bus.write(arm7, wram + 0x100, 32, 0x11223344);
    for (const address of [dma, dma + 12]) {
        bus.write(arm7, address, 32, wram + 0x100);
        bus.write(arm7, address + 4, 32, wram + 0x200 + address - dma);
        bus.write(arm7, address + 8, 16, 0xc001);
        bus.write(arm7, address + 10, 16, 0xd260);
        assert.equal(bus.read(arm7, address + 8, 16), 1);
    }
    assert.equal(port.activeDma, undefined);
    port.triggerDma(1);
    m.runUntil(() => port.flags !== 0, 16);
    assert.equal(port.flags, 0x100);
    m.runUntil(() => !port.activeDma, 16);
    assert.equal(bus.peekWord(7, wram + 0x200), 0x3344);
    port.triggerDma(1);
    m.runUntil(() => !port.activeDma, 16);
    assert.equal(port.flags, 0x300);
    assert.equal(bus.peekWord(7, wram + 0x20c), 0x1122);
    assert.equal(bus.peekWord(7, wram + 0x200), 0x1122);
});

test("ARM9 divider restarts on operand writes and retains the previous signed result while busy", () => {
    const bus = new Bus(), cpu = {id: 9, tick: 0};
    bus.write(cpu, io + 0x290, 32, -17);
    cpu.tick = 4;
    bus.write(cpu, io + 0x298, 32, 5);
    cpu.tick = 39;
    assert.equal(bus.read(cpu, io + 0x280, 16), 0x8000);
    assert.equal(bus.read(cpu, io + 0x2a0, 32), 0);
    cpu.tick++;
    assert.equal(bus.read(cpu, io + 0x280, 16), 0);
    assert.equal(bus.read(cpu, io + 0x2a0, 32), 0xfffffffd);
    assert.equal(bus.read(cpu, io + 0x2a4, 32), 0xffffffff);
    assert.equal(bus.read(cpu, io + 0x2a8, 32), 0xfffffffe);
    bus.write(cpu, io + 0x298, 32, 0);
    assert.equal(bus.read(cpu, io + 0x2a0, 32), 0xfffffffd);
    cpu.tick += 36;
    assert.equal(bus.read(cpu, io + 0x280, 16), 0x4000);
    assert.equal(bus.read(cpu, io + 0x2a4, 32), 0xffffffff);
    assert.equal(bus.read(cpu, io + 0x2a0, 32), 1);
    bus.write(cpu, io + 0x29c, 32, 1);
    cpu.tick += 36;
    assert.equal(bus.read(cpu, io + 0x280, 16), 0);
    assert.throws(() => bus.read({id: 7}, io + 0x280, 16), /Unmapped/);
});

test("all division modes, minimum negative overflow, independent square root and exact 64-bit precision", () => {
    const bus = new Bus(), cpu = {id: 9, tick: 0};
    const write64 = (offset, n) => {
        bus.write(cpu, io + offset, 32, Number(n & 0xffffffffn));
        bus.write(cpu, io + offset + 4, 32, Number(n >> 32n));
    };
    const read64 = offset => BigInt.asIntN(64, BigInt(bus.read(cpu, io + offset, 32)) |
        (BigInt(bus.read(cpu, io + offset + 4, 32)) << 32n));
    for (const [mode, n, d, q] of [
        [0, -2147483648n, -1n, 2147483648n],
        [1, 0x100000001n, 0x100000003n, 1431655765n],
        [2, -(1n << 63n), -1n, -(1n << 63n)],
        [2, (1n << 63n) - 1n, 0x100000000n, 2147483647n],
        [3, 0x100000001n, 0x100000003n, 1431655765n]
    ]) {
        bus.write(cpu, io + 0x280, 16, mode);
        write64(0x290, n);
        write64(0x298, d);
        cpu.tick += mode ? 68 : 36;
        assert.equal(read64(0x2a0), q);
    }
    bus.write(cpu, io + 0x2b0, 16, 1);
    write64(0x2b8, 0xffffffffn ** 2n - 1n);
    cpu.tick += 25;
    assert.equal(bus.read(cpu, io + 0x2b0, 16), 0x8001);
    cpu.tick++;
    assert.equal(bus.read(cpu, io + 0x2b4, 32), 0xfffffffe);
    bus.write(cpu, io + 0x2b0, 16, 0);
    write64(0x2b8, 0xffffffff00000051n);
    cpu.tick += 26;
    assert.equal(bus.read(cpu, io + 0x2b4, 32), 9);
});

test("concurrent DMA engines arbitrate shared words and preserve the in-flight data on retry", () => {
    const events = [];
    const m = Machine.directEntry(fixture({code9: [loop], code7: [loop]}), e => events.push(e));
    const {arm9, arm7, bus} = m;
    bus.write(arm9, ram, 32, 11);
    bus.write(arm7, wram + 0x80, 32, 22);
    for (const cpu of [arm9, arm7]) {
        bus.write(cpu, dma, 32, cpu === arm9 ? ram : wram + 0x80);
        bus.write(cpu, dma + 4, 32, ram + (cpu === arm9 ? 4 : 8));
        bus.write(cpu, dma + 8, 32, 0xc4000001);
    }
    m.runUntil(() => bus.io[9].flags && bus.io[7].flags, 20);
    assert.deepEqual([bus.peekWord(9, ram + 4), bus.peekWord(7, ram + 8)], [11, 22]);
    assert.deepEqual(events.filter(e => e.cpu === 7 && e.dma === 0).map(e => [e.tick, e.kind]),
        [[0, "read"], [2, "stall"], [4, "write"]]);
});

test("a timer IRQ due at an instruction boundary precedes the next fetch", () => {
    const events = [];
    const m = Machine.directEntry(fixture({code9: [0xe3a01001, 0xe3a01002], code7: [loop]}), e => events.push(e));
    const {arm9, bus} = m;
    arm9.cpsr = 0x1f;
    bus.write(arm9, io + 0x210, 32, 8);
    bus.write(arm9, io + 0x208, 32, 1);
    bus.write(arm9, timer, 32, 0x00c0ffff);
    m.runUntil(() => arm9.pc === 0x18, 6);
    assert.equal(arm9.r[1], 1);
    assert.equal(events.at(-1).kind, "exception");
    assert.equal(events.at(-1).tick, 2);
});

test("ARM9 can read the gap after DMA3FILL without aliasing DMA or timer registers", () => {
    const m = Machine.directEntry(fixture({ code9: [0xe5930020, loop], code7: [loop] }));
    const { arm9, arm7, bus } = m;
    bus.write(arm9, io + 0xec, 32, 0xdeadbeef);
    arm9.r[0] = 1;
    arm9.r[3] = io + 0xd4;
    m.step(); // LDR r0, [r3, #0x20]
    assert.equal(arm9.r[0], 0);
    assert.equal(arm9.pc, main + 4);
    assert.equal(bus.read(arm9, io + 0xf0, 16), 0);
    assert.equal(bus.read(arm9, io + 0xff, 8), 0);
    assert.equal(bus.read(arm9, io + 0xec, 32), 0xdeadbeef);
    assert.throws(() => bus.read(arm7, io + 0xf4, 32), /Unmapped ARM7/);
    assert.throws(() => bus.write(arm9, io + 0xf4, 32, 1), /Unmapped ARM9/);
    assert.throws(() => bus.read(arm9, io + 0x110, 32), /Unmapped ARM9/);
});
