import assert from "node:assert/strict";
import { test } from "node:test";
import { Machine } from "../dist/machine.js";
import { crc16 } from "../dist/card.js";
import { fixture } from "./fixture.mjs";
import { bootCard, bootProbe, recording, settings, taps, colors } from "./boot.mjs";
import { digest } from "./display.mjs";

const main = 0x02000000;
const expand = c => ((c & 31) << 1) | ((c & 992) << 2) | ((c & 31744) << 3);

test("generated ARM programs use two real DMA sectors and plot ten calibrated taps across a swap", () => {
    const { machine, frames, events } = bootProbe();
    const dma = events.filter(e => e.dma === 0);
    assert.equal(dma.length, 256);
    const bytes = bootCard().subarray(0x9000);
    const words = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    for (const [i, e] of dma.entries()) {
        assert.equal(e.cpu, 9);
        assert.equal(e.address, main + 0x2000 + 4 * i);
        assert.equal(e.value, words.getUint32(4 * i, true));
    }
    assert.equal(events.filter(e => e.address === 0x040001a4).length, 2);
    assert.equal(events.find(e => e.address === 0x04000304).value, 0x8203);
    assert.equal(machine.bus.peekWord(9, main + 0x2400), 10);
    const sent = events.filter(e => e.address === 0x04000188);
    assert.equal(sent.length, 10);
    const expected = new Uint32Array(256 * 192);
    const [before, after] = frames;
    assert.deepEqual(before.upper, expected);
    for (const [i, frame] of frames.entries()) {
        for (const [j, [x, y]] of taps.entries()) {
            const pos = y * 256 + x;
            assert.equal(sent[i * 5 + j].value, pos);
            expected[pos] = expand(colors[i * 5 + j]);
        }
        assert.deepEqual(frame.lower, expected);
    }
    assert.deepEqual(after.upper, before.lower);
    assert.equal(digest(before.lower), "c497c8ffad4ccb9104a1aeab4e7b5ca7f25e6aef5ae05726240c48ddab9ed492");
    assert.equal(digest(after.lower), "67e3cc792bb2be4e0657503b0e2e4fc5b08bee5ae2c9e29b399208175cb1282d");
});

test("replaying timestamped input reproduces DMA, IPC, sleep, wake and both LCDs with reversed X calibration", () => {
    const replay = JSON.parse(JSON.stringify(recording()));
    const a = bootProbe(replay), b = bootProbe(replay, settings());
    assert.deepEqual(b.events, a.events);
    assert.deepEqual(b.frames, a.frames);
    assert.deepEqual(b.sleep, a.sleep);
    assert.deepEqual(a.sleep.map(s => s.sleeping), [true, false]);
    assert.equal(a.machine.bus.peripherals.slept, 59682);
    assert.equal(a.machine.bus.io[7].flags & (1 << 22), 0);
    assert.equal(a.machine.sleeping, false);
    assert.ok(a.machine.arm7.pc >= 0x03800000);
});

test("direct boot copies header and parameters, sets banked stacks and reserves boot RAM", () => {
    const card = fixture();
    const { bus, arm9, arm7 } = Machine.directBoot(card);
    assert.equal(bus.peekWord(7, 0x027ffe00), 0x4c4c4156);
    assert.equal(bus.peekWord(9, 0x027ff800), bus.slot.chipId);
    for (const arm of [arm9,arm7]) {
        assert.equal(arm.cpsr, 0xdf);
        assert.equal(arm.r[14], arm.pc);
        assert.equal(bus.read(arm, 0x04000300, 8), 1);
        const sp = arm.r[13];
        arm.cpsr = 0xd2;
        assert.notEqual(arm.r[13], sp);
        assert.ok(arm.r[13]);
        arm.cpsr = 0xdf;
        bus.write(arm, sp - 4, 32, 123);
        assert.equal(bus.read(arm, sp - 4, 32), 123);
    }
    const v = new DataView(card.buffer);
    for (const at of [0x24, 0x28]) v.setUint32(at, 0x023ff800, true);
    v.setUint16(0x15e, crc16(card.subarray(0, 0x15e)), true);
    assert.throws(() => Machine.directBoot(card), /overlaps direct-boot/);
});

test("a direct-boot ARM7 program can straddle the shared/private WRAM boundary", () => {
    const card = fixture({code7:[0xe3a01009,0xe2811004]});
    const v = new DataView(card.buffer);
    for (const at of [0x34, 0x38]) v.setUint32(at, 0x037ffffc, true);
    v.setUint16(0x15e, crc16(card.subarray(0, 0x15e)), true);
    const m = Machine.directBoot(card);
    m.runUntil(() => m.arm7.r[1] === 13, 10);
    assert.equal(m.arm7.pc, 0x03800004);
});

test("firmware entry fetches supplied reset vectors without copying card programs or intercepting SWI", () => {
    const boot = {firmware: settings(), bios9: new Uint8Array(4096), bios7: new Uint8Array(16384)};
    new DataView(boot.bios9.buffer).setUint32(0, 0xe3a0002a, true);
    new DataView(boot.bios7.buffer).setUint32(0, 0xef070000, true);
    const card = bootCard();
    const m = Machine.firmwareBoot(card, boot);
    boot.bios9.fill(0);
    m.step();
    m.step();
    assert.equal(m.arm9.r[0], 42);
    assert.equal(m.arm9.pc, 0xffff0004);
    assert.equal(m.arm7.pc, 8);
    assert.equal(m.sleeping, false);
    assert.equal(m.bus.peekWord(9, main), 0);
    assert.equal(m.bus.read(m.arm7, 0x04000300, 8), 0);
    m.bus.write(m.arm7, 0x04000308, 16, 0x1205);
    m.arm7.pc = 0x1500;
    assert.equal(m.bus.read(m.arm7, 0, 32), 0xffffffff);
    assert.throws(() => Machine.firmwareBoot(card, { ...boot, bios7: new Uint8Array(7) }), /BIOS/);
    assert.throws(() => Machine.firmwareBoot(card, { ...boot, firmware: undefined }), /requires/);
});

test("direct BIOS calls cover ARM and Thumb arithmetic, copy, fill and seeded CRC", () => {
    const m = Machine.directBoot(fixture({code9: [0xef090000, 0xef0b0000, 0xef0c0000, 0xef0e0000, 0xe12fff13, 0xe7fedf0d]}));
    const { arm9, bus } = m;
    bus.io[7].halted = true;
    arm9.r.set([-29, 5]);
    m.step();
    assert.deepEqual([...arm9.r.slice(0,4)], [(-5) >>> 0, (-4) >>> 0, 0, 5]);
    arm9.r.set([main, main + 0x800, 4]);
    m.step();
    assert.equal(bus.peekWord(9, main + 0x804), 0xef0b0000);
    arm9.r.set([main, main + 0x900, 0x01000002]);
    m.step();
    assert.equal(bus.peekWord(9, main + 0x904), 0xef090000);
    arm9.r.set([0x1234, main, 4]);
    m.step();
    assert.equal(arm9.r[0], crc16(Uint8Array.of(0,0,9,0xef), 0x1234));
    arm9.r.set([49, 0, 0, main + 21]);
    m.step();
    m.step();
    assert.equal(arm9.r[0], 7);
});

test("unsupported operations identify CPU, tick, caller and operation", () => {
    const m = Machine.directBoot(fixture({code9: [0xef1e0000]}));
    assert.throws(() => m.step(), /ARM9 tick 0 PC 0x02000000 opcode 0xef1e0000 .*SWI 0x1e/);
    const card = Machine.directBoot(fixture({code9: [0xe5801000]}));
    card.bus.write(card.arm9, 0x040001a0, 16, 0x8000);
    card.bus.write(card.arm9, 0x040001a8, 8, 0x33);
    card.arm9.r.set([0x040001a4, 0xa7000000]);
    assert.throws(() => card.step(), /ARM9 tick 0 PC .*Slot-1 command 0x33/);
});

test("direct boot maps CPU ITCM mirrors but ARM9 DMA cannot observe or overwrite them", () => {
    const events = [];
    const m = Machine.directBoot(fixture(), { trace: e => events.push(e) });
    const {arm9, bus} = m;
    bus.write(arm9, 0x01000000, 32, 0xaabbccdd);
    assert.equal(bus.read(arm9, 0, 32), 0xaabbccdd);
    bus.io[9].halted = bus.io[7].halted = true;
    bus.write(arm9, 0x040000b8, 32, 0x81400001);
    m.runTo(5);
    assert.deepEqual(events.filter(e => e.dma === 0).map(e => [e.kind, e.address, e.value]),
        [["read", 0, 0], ["write", 0, 0]]);
    assert.equal(bus.read(arm9, 0, 32), 0xaabbccdd);
});

test("DS mode reports no SCFG_EXT while unexpected I/O still stops at the caller", () => {
    const { arm9, arm7, bus } = Machine.directBoot(fixture({unit: 2}));
    for (const cpu of [arm9, arm7]) {
        assert.equal(bus.read(cpu, 0x04004008, 32), 0);
        assert.throws(() => bus.read(cpu, 0x0400400c, 32), /Unmapped/);
        assert.throws(() => bus.write(cpu, 0x04004008, 32, 1), /Unmapped/);
    }
});

test("direct-boot ARM9 header comparison data is scoped to a card and never executes as BIOS code", () => {
    const card = fixture(), view = new DataView(card.buffer);
    view.setUint32(0xc0, 0x76543210, true);
    view.setUint16(0x15e, crc16(card.subarray(0, 0x15e)), true);
    const {bus, arm9} = Machine.directBoot(card);
    card.fill(0);
    assert.equal(bus.read(arm9, 0xffff0020, 32), 0x76543210);
    const cp = bus.cp15;
    cp.write(6, 0, 0, 0xffff0017);
    cp.write(5, 0, 2, 3);
    cp.write(2, 0, 0, 1);
    cp.write(1, 0, 0, 0x5207d);
    assert.equal(bus.read(arm9, 0xffff0020, 32), 0x76543210);
    bus.write(arm9, 0xffff0020, 32, 0);
    assert.equal(bus.read(arm9, 0xffff0020, 32), 0x76543210);
    assert.throws(() => bus.read(arm9, 0xffff0020, 32, true), /unmapped/);
    assert.throws(() => bus.read(arm9, 0xffff00bc, 32), /unmapped/);
});

test("direct IRQ vectors call guest handlers, restore scratch registers and return to interrupted Thumb code", () => {
    // Thumb loop, then ARM mov r0,#1 / str r0,[r4] / add r5,r5,#1 / bx lr
    const words = [0xe7fee7fe, 0xe3a00001, 0xe5840000, 0xe2855001, 0xe12fff1e];
    for (const id of [9, 7]) {
        const m = Machine.directBoot(fixture({code9: words, code7: words}));
        const cpu = id === 9 ? m.arm9 : m.arm7;
        const io = m.bus.io[id], pc = cpu.pc;
        m.bus.io[16 - id].halted = true;
        cpu.cpsr = 0x3f;
        cpu.r.set([11, 22, 33, 44, 0x04000214, 0]);
        const saved = cpu.r.slice();
        m.bus.write(cpu, id === 9 ? 0x03003ffc : 0x0380fffc, 32, pc + 4);
        io.ie = io.ime = io.flags = 1;
        m.runUntil(() => cpu.pc === pc && !io.flags, 300);
        saved[5]++;
        assert.equal(cpu.cpsr, 0x3f);
        assert.deepEqual(cpu.r, saved);
    }
});

test("VBlankIntrWait dispatches the guest IRQ handler before consuming its BIOS check bit", () => {
    const words = [
        0xef050000, 0xe3a06001, 0xeafffffe, // wait, mark completion, loop
        0xe5940000, 0xe5840000,             // read and acknowledge IF
        0xe5951000, 0xe1811000, 0xe5851000, // OR serviced bits into the check word
        0xe12fff1e                          // BX LR
    ];
    for (const id of [9, 7]) {
        const m = Machine.directBoot(fixture({ code9: words, code7: words }));
        const cpu = id === 9 ? m.arm9 : m.arm7, io = m.bus.io[id];
        m.bus.io[16 - id].halted = true;
        cpu.cpsr = 0x1f;
        cpu.r[4] = 0x04000214;
        cpu.r[5] = id === 9 ? 0x03003ff8 : 0x0380fff8;
        m.bus.write(cpu, cpu.r[5] + 4, 32, cpu.pc + 12);
        m.bus.write(cpu, cpu.r[5], 32, 5);
        io.ie = 3;
        m.step();
        assert.equal(m.bus.read(cpu, cpu.r[5], 32), 4);
        assert.ok(io.halted && io.ime);
        io.raise(1);
        m.runUntil(() => io.halted && !io.flags, 300);
        assert.equal(cpu.r[6], 0);
        assert.equal(m.bus.read(cpu, cpu.r[5], 32), 6);
        io.raise(0);
        m.runUntil(() => cpu.r[6] === 1, 300);
        assert.equal(io.flags, 0);
        assert.equal(io.waitMask, 0);
        assert.equal(m.bus.read(cpu, cpu.r[5], 32), 6);
    }
});

test("IntrWait can consume a prior match immediately on ARM7 but ARM9 waits for an IRQ", () => {
    const words = [0xef040000, 0xeafffffe];
    for (const id of [9, 7]) {
        const m = Machine.directBoot(fixture({ code9: words, code7: words }));
        const cpu = id === 9 ? m.arm9 : m.arm7, io = m.bus.io[id];
        m.bus.io[16 - id].halted = true;
        cpu.cpsr = 0x1f;
        cpu.r.set([0, 2]);
        const check = id === 9 ? 0x03003ff8 : 0x0380fff8;
        m.bus.write(cpu, check, 32, 6);
        m.step();
        assert.equal(io.halted, id === 9);
        assert.equal(m.bus.read(cpu, check, 32), id === 9 ? 6 : 4);
    }
});
