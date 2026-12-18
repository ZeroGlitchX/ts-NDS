import assert from "node:assert/strict";
import { test } from "node:test";
import { Bus } from "../dist/bus.js";
import { crc16 } from "../dist/card.js";
import { Machine, TickLimit } from "../dist/machine.js";
import { fixture } from "./fixture.mjs";
import { exchangeCard, resultAddress, runExchange } from "./exchange.mjs";

const main = 0x02000000, wram = 0x03800000;

function editHeader(changes) {
    const image = exchangeCard();
    const view = new DataView(image.buffer);
    for (const [offset, value] of changes) view.setUint32(offset, value, true);
    view.setUint16(0x15e, crc16(image.subarray(0, 0x15e)), true);
    return image;
}

test("direct entry copies a card view, initializes independent CPUs and isolates ARM7 WRAM", () => {
    const image = exchangeCard(), padded = new Uint8Array(image.length + 1);
    padded.set(image, 1);
    const { arm9, arm7, bus } = Machine.directEntry(padded.subarray(1));
    padded.fill(0);
    for (const arm of [arm9, arm7]) {
        assert.equal(arm.pc, arm.id === 9 ? main : wram);
        assert.equal(arm.cpsr, 0xd3);
        assert.equal(arm.tick, 0);
        assert.ok(arm.r.every(r => r === 0));
        assert.equal(bus.peekWord(arm.id, main), 0xe59f0038);
        assert.equal(bus.peekWord(arm.id, resultAddress), 0);
    }
    assert.notEqual(arm9.r, arm7.r);
    assert.equal(bus.peekWord(7, wram), 0xe59f002c);
    assert.throws(() => bus.peekWord(9, wram), /unmapped RAM/);
});

test("the loader validates both complete ranges before copying either program", () => {
    const bus = new Bus();
    for (const [changes, failure] of [
        [[[0x24, main + 1]], /word-aligned/],
        [[[0x34, wram + 56]], /outside loaded program/],
        [[[0x24, main - 4]], /outside loaded program/],
        [[[0x24, wram], [0x28, wram]], /ARM9 unmapped/],
        [[[0x34, 0xfffffffc], [0x38, 0xfffffffc]], /ARM7 unmapped/],
        [[[0x34, wram + 0xffcc], [0x38, wram + 0xffcc]], /ARM7 unmapped/],
        [[[0x34, main + 68], [0x38, main + 68]], /overlap/],
        [[[0x38, 0x04000180], [0x34, 0x04000180]], /ARM7 unmapped/]
    ]) {
        assert.throws(() => bus.loadCard(editHeader(changes)), failure);
        assert.equal(bus.peekWord(9, main), 0);
        assert.equal(bus.peekWord(7, wram), 0);
    }
    assert.throws(() => Machine.directEntry(exchangeCard().subarray(0, 0x8037)), /outside the file/);
});

test("entry is independent of load address and adjacent programs can share main RAM", () => {
    const image = editHeader([[0x24, main + 4], [0x34, main + 72], [0x38, main + 72]]);
    const machine = Machine.directEntry(image);
    machine.step();
    assert.equal(machine.arm9.r[1], 0x8000);
    machine.step();
    assert.equal(machine.arm7.pc, main + 72); // lost the first grant
    machine.runUntil(m => m.arm7.pc === main + 76, 10);
    assert.equal(machine.arm7.r[0], 0x04000180);
});

test("two real ARM programs exchange one request and reply in reproducible order", () => {
    const events = [];
    const { machine, timeout } = runExchange(exchangeCard(), e => events.push(e));
    assert.equal(timeout, null);
    assert.equal(machine.bus.peekWord(7, resultAddress), 42);
    assert.equal(machine.arm7.r[1], 42);
    assert.equal(machine.arm9.r[1], 42);
    assert.equal(machine.bus.ipc.depth(9), 0);
    assert.equal(machine.bus.ipc.depth(7), 0);
    assert.equal(machine.tick, 66);
    const second = [];
    runExchange(exchangeCard(), e => second.push(e));
    assert.deepEqual(second, events);
    const fetches = events.filter(e => e.kind === "fetch");
    assert.equal(fetches.length, 47);
    assert.equal(events.length, 66);
    assert.deepEqual(fetches.slice(0, 3).map(e => [e.tick, e.cpu, e.pc, e.opcode]), [
        [0, 9, main, 0xe59f0038], [0, 7, wram, 0xe59f002c], [4, 9, main + 4, 0xe3a01902]
    ]);
    const messages = events.filter(e => [0x04000188, 0x04100000, resultAddress].includes(e.address));
    assert.deepEqual(messages.map(e => [e.tick, e.cpu, e.kind, e.width, e.value, e.from9, e.from7]), [
        [23, 9, "write", 32, 41, 1, 0],
        [34, 7, "read", 32, 41, 0, 0],
        [40, 7, "write", 32, 42, 0, 1],
        [54, 9, "read", 32, 42, 0, 0],
        [60, 9, "write", 32, 42, 0, 0]
    ]);
    assert.equal(messages.at(-1).address, resultAddress);
    assert.equal(messages.at(-1).pc, main + 0x38);
    assert.equal(messages.at(-1).opcode, 0xe5831000);
});

test("changing the immediate inside either program changes the stored response", () => {
    const image = exchangeCard();
    image[0x4018] = 99; // MOV r1, #99
    image[0x8028] = 7;  // ADD r1, r1, #7
    const { machine, timeout } = runExchange(image);
    assert.equal(timeout, null);
    assert.equal(machine.bus.peekWord(9, resultAddress), 106);
});

test("disabled sender reaches the named 100,000 tick timeout without publishing a word", () => {
    let attempts = 0;
    const { machine, timeout } = runExchange(exchangeCard({sender: false}), event => {
        if (event.address === 0x04000188) attempts++;
        assert.equal(event.from9 + event.from7, 0);
        assert.notEqual(event.address, resultAddress);
    });
    assert.equal(attempts, 1);
    assert.match(timeout, /Timeout at tick 100000 .*ARM7 waiting for request/);
    assert.equal(machine.tick, 100_000);
    assert.equal(machine.bus.peekWord(9, resultAddress), 0);
});

test("BX to unmapped code and unmapped transfers identify the offending CPU and PC", () => {
    const bad = Machine.directEntry(fixture({ code9: [0xeafffffe], code7: [0xe12fff10] }));
    assert.throws(() => bad.runUntil(() => false, 10),
        /ARM7 tick 6 PC 0x00000000 fetch .*unmapped RAM/);
    assert.equal(bad.arm7.pc, 0);
    const unmapped = Machine.directEntry(fixture({ code9: [0xe5901000] }));
    assert.throws(() => unmapped.step(), /ARM9 tick 0 PC 0x02000000 opcode 0xe5901000 .*unmapped RAM/);
});

test("tick budgets reject invalid sizes, bound loops and allow resumption", () => {
    const machine = Machine.directEntry(exchangeCard());
    for (const n of [NaN, -1, 1.5, Infinity]) assert.throws(() => machine.runUntil(() => false, n), RangeError);
    assert.throws(() => machine.runUntil(() => false, 0), TickLimit);
    assert.equal(machine.arm9.pc, main);
    assert.throws(() => machine.runUntil(() => false, 4), TickLimit);
    assert.equal(machine.tick, 4);
    machine.runUntil(m => m.tick === 6, 2);
    assert.equal(machine.tick, 6);
});

test("rotated immediates, TST flags, conditional moves and wraparound follow ARM semantics", () => {
    const machine = Machine.directEntry(fixture({code9: [
        0xe3a00102, // MOV r0, #0x80000000
        0xe3100102, // TST r0, #0x80000000 (N, C)
        0x13a01003, // MOVNE r1, #3
        0xe3100001, // TST r0, #1 (Z, preserve C and V)
        0x13a01004, // MOVNE r1, #4 (skipped)
        0x02800002, // ADDEQ r0, r0, #2
        0xe2800102  // ADD r0, r0, #0x80000000
    ], code7: [0xeafffffe]}));
    machine.arm9.cpsr |= 0x10000000;
    machine.runUntil(m => m.arm9.pc === main + 8);
    assert.equal(machine.arm9.cpsr, 0xb00000d3);
    machine.runUntil(m => m.arm9.pc === main + 28);
    assert.equal(machine.arm9.cpsr, 0x700000d3);
    assert.equal(machine.arm9.r[0], 2);
    assert.equal(machine.arm9.r[1], 3);
});

test("negative offsets and halfword stores preserve the other half of a RAM word", () => {
    const machine = Machine.directEntry(fixture({ code9: [
        0xe59f0008, // LDR r0, [pc, #8]
        0xe59f1008, // LDR r1, [pc, #8]
        0xe14011b0, // STRH r1, [r0, #-16]
        0xe5102010, // LDR r2, [r0, #-16]
        main + 0x28, 0xdeadbeef, 0xcafe0000
    ], code7: [0xeafffffe]}));
    machine.runUntil(m => m.arm9.pc === main + 16);
    assert.equal(machine.bus.peekWord(7, main + 24), 0xcafebeef);
    assert.equal(machine.arm9.r[2], 0xcafebeef);
});
