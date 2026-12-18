import assert from "node:assert/strict";
import { test } from "node:test";
import { Machine } from "../dist/machine.js";
import { fixture } from "./fixture.mjs";

const main = 0x02000000, private7 = 0x03800000, ram = main + 0x2000;
const loop = 0xeafffffe;
function core(id, ...words) {
    const m = Machine.directEntry(fixture(id === 9 ? {code9: words, code7: [loop]} : {code7: words, code9: [loop]}));
    return id === 9 ? m.arm9 : m.arm7;
}
function step(cpu, n) { for (let i = 0; i < n; i++) cpu.step(); }

for (const id of [7, 9]) {
    const base = id === 9 ? main : private7;
    test(`ARM${id} conditions and arithmetic carry, borrow and overflow`, () => {
        const cpu = core(id, 0xe3500000, 0xe0b02001, 0x63a0402a, 0x73a04001, 0xe0d33003);
        cpu.r[0] = 0x7fffffff;
        step(cpu, 2);
        assert.equal(cpu.r[2], 0x80000000);
        assert.equal(cpu.cpsr >>> 28, 9);
        step(cpu, 3);
        assert.equal(cpu.r[4], 42);
        assert.equal(cpu.r[3], 0xffffffff);
        assert.equal(cpu.cpsr >>> 28, 8);
    });

    test(`ARM${id} register shifts, RRX and long multiplies preserve carry and all low bits`, () => {
        for (const [amount, result, flags] of [[0, 0x80000001, 8], [32, 0, 6], [33, 0, 4], [256, 0x80000001, 8]]) {
            const cpu = core(id, 0xe1b02110); // MOVS r2,r0,LSL r1
            cpu.r.set([0x80000001, amount]);
            cpu.step();
            assert.deepEqual([cpu.r[2], cpu.cpsr >>> 28], [result, flags]);
        }
        const cpu = core(id, 0xe3500000, 0xe1b01060, 0xe0832190, 0xe0b32190, 0xe0d32190);
        cpu.r[0] = 2;
        step(cpu, 2);
        assert.equal(cpu.r[1], 0x80000001);
        cpu.r.set([-1, -1]);
        for (const result of [[1, 0xfffffffe], [2, 0xfffffffc], [1, 0]]) {
            cpu.step();
            assert.deepEqual([...cpu.r.slice(2, 4)], result);
        }
    });

    test(`ARM${id} privileged block transfers select the user bank and user MSR cannot escalate`, () => {
        const cpu = core(id, 0xe321f011, 0xe8c02100, 0xe8d12100, 0xe321f010, 0xe321f012);
        cpu.cpsr = 0x1f;
        cpu.r.set([ram, ram + 8]);
        cpu.r[8] = 99;
        cpu.r[13] = ram + 0x80;
        cpu.bus.write(cpu, ram + 8, 32, 100);
        cpu.bus.write(cpu, ram + 12, 32, ram + 16);
        step(cpu, 3);
        assert.equal(cpu.bus.peekWord(id, ram), 99);
        assert.equal(cpu.bus.peekWord(id, ram + 4), ram + 0x80);
        assert.equal(cpu.r[8], 0);
        step(cpu, 2);
        assert.deepEqual([cpu.r[8], cpu.r[13], cpu.cpsr], [100, ram + 16, 0x10]);
    });

    test(`ARM${id} Thumb BL, stack return, SWI exception and MOVS PC restore Thumb and flags`, () => {
        const cpu = core(id, 0xe28f1001, 0xe12fff11, 0xf801f000, 0xb500df06, 0xbd002209, 0xe1b0f00e);
        cpu.cpsr = 0x2000001f;
        cpu.r[13] = ram;
        step(cpu, 7);
        assert.deepEqual([cpu.pc, cpu.thumb, cpu.r[13], cpu.r[2]], [base + 12, true, ram, 9]);
        cpu.step();
        assert.deepEqual([cpu.pc, cpu.cpsr, cpu.r[13], cpu.r[14]], [8, 0x20000093, 0, base + 14]);
        cpu.pc = base + 20; // Synthetic handler in RAM. No firmware supplied.
        cpu.step();
        assert.deepEqual([cpu.pc, cpu.cpsr, cpu.r[13]], [base + 14, 0x2000003f, ram]);
    });

    test(`ARM${id} increment/decrement block modes, SWP and unaligned word rotation`, () => {
        const cpu = core(id, 0xe8a0000e, 0xe9300070, 0xe1001092, 0xe5907001);
        cpu.r.set([ram, 1, 0xabcdef01, 3]);
        step(cpu, 4);
        assert.deepEqual([...cpu.r.slice(4, 8)], [1, 0xabcdef01, 3, 0x01abcdef]);
        assert.equal(cpu.bus.peekWord(id, ram), 0xabcdef01);
        assert.equal(cpu.r[1], 1);
        assert.equal(cpu.r[0], ram);
    });

    test(`ARM${id} byte transfers, signed extension and odd halfword behavior`, () => {
        const cpu = core(id, 0xe5c01001, 0xe1d020d1, 0xe1d030f1, 0xe1d040b1, 0xe5d05001);
        cpu.r.set([ram, 0x1280]);
        step(cpu, 5);
        assert.deepEqual([...cpu.r.slice(2, 6)], [0xffffff80, id === 7 ? 0xffffff80 : 0xffff8000,
            id === 7 ? 0x80 : 0x8000, 0x80]);
    });

    test(`ARM${id} IRQ mask, banked link, exception return, FIQ priority and high registers`, () => {
        const cpu = core(id, 0xe1a00000, 0xe25ef004);
        const io = cpu.bus.io[id];
        io.ie = io.ime = 1;
        io.raise(0);
        cpu.step();
        assert.equal(cpu.pc, base + 4);
        cpu.cpsr = 0x1f;
        cpu.r[8] = 42;
        cpu.step();
        assert.deepEqual([cpu.pc, cpu.cpsr, cpu.r[14]], [0x18, 0x92, base + 8]);
        cpu.pc = base + 4;
        cpu.step();
        assert.deepEqual([cpu.pc, cpu.cpsr, cpu.r[14]], [base + 4, 0x1f, 0]);
        cpu.fiqLine = true;
        cpu.step();
        assert.deepEqual([cpu.pc, cpu.cpsr, cpu.r[8]], [0x1c, 0xd1, 0]);
        cpu.cpsr = 0x1f;
        assert.equal(cpu.r[8], 42);
    });
}

test("ARM9 CLZ, QADD, QSUB and doubled operands saturate independently with sticky Q", () => {
    const cpu = core(9, 0xe16f2f10, 0xe1012050, 0xe1212050, 0xe1412050, 0xe1612050, 0xe128f004);
    cpu.step();
    assert.equal(cpu.r[2], 32);
    for (const [a, b, result] of [[0x7fffffff, 1, 0x7fffffff], [0x80000000, 1, 0x80000000],
        [-1, 0x40000000, 0x7ffffffe], [-1, 0x80000000, 0x7fffffff]]) {
        cpu.r.set([a, b]);
        cpu.step();
        assert.equal(cpu.r[2], result);
        assert.equal(cpu.cpsr, 0x080000d3);
    }
    cpu.step();
    assert.equal(cpu.cpsr, 0xd3);
});

test("ARM9 signed DSP halfword selections, negative floor, long carry and accumulating overflow", () => {
    const cpu = core(9, 0xe1023180, 0xe10231c0, 0xe10231a0, 0xe10231e0, 0xe1620180, 0xe16201e0,
        0xe14321c0, 0xe12201a0, 0xe12231c0);
    cpu.r.set([0xfffe0003, 0x0004fffb, 0, 1]);
    for (const result of [-14, 13, 11, -7, -15, -8]) {
        cpu.step();
        assert.equal(cpu.r[2] | 0, result);
    }
    cpu.step();
    assert.deepEqual([...cpu.r.slice(2, 4)], [4, 2]);
    cpu.r.set([1, 0x0001ffff]);
    cpu.step();
    assert.equal(cpu.r[2], 0xffffffff);
    cpu.r.set([0x10000, 0x10000, 0, 0x7fffffff]);
    cpu.step();
    assert.equal(cpu.r[2], 0x80000000);
    assert.equal(cpu.cpsr, 0x080000d3);
});

test("ARM9 LDRD and STRD perform paired accesses with pre and post writeback", () => {
    const cpu = core(9, 0xe1e020d8, 0xe0c120f8, 71, 72);
    cpu.r.set([main, ram]);
    step(cpu, 2);
    assert.deepEqual([...cpu.r.slice(0, 4)], [main + 8, ram + 8, 71, 72]);
    assert.deepEqual([cpu.bus.peekWord(9, ram), cpu.bus.peekWord(9, ram + 4)], [71, 72]);
});

test("ARM9 BLX immediate and register, Thumb BLX and load-to-PC interworking", () => {
    const cpu = core(9, 0xfa000000, 0xe12fff30, 0x47884770, 0xe1a00000);
    cpu.r.set([main + 11, main + 12]);
    cpu.step();
    assert.deepEqual([cpu.pc, cpu.thumb, cpu.r[14]], [main + 8, true, main + 4]);
    step(cpu, 2);
    assert.deepEqual([cpu.pc, cpu.thumb, cpu.r[14]], [main + 10, true, main + 8]);
    cpu.step();
    assert.deepEqual([cpu.pc, cpu.thumb, cpu.r[14]], [main + 12, false, main + 13]);
    for (const id of [7, 9]) {
        const load = core(id, 0xe59ff000, 0, ram + 1);
        load.step();
        assert.deepEqual([load.pc, load.thumb], [ram, id === 9]);
    }
});

test("ARM7 traps ARMv5 instructions, while ARM9 BKPT uses the abort vector", () => {
    for (const op of [0xe16f2f10, 0xe1012050, 0xe1023180, 0xe12fff30, 0xe1e020d8, 0xee100f10]) {
        const cpu = core(7, op);
        cpu.step();
        assert.deepEqual([cpu.pc, cpu.cpsr, cpu.r[14]], [4, 0xdb, private7 + 4]);
    }
    const cpu = core(9, 0xe1200071);
    cpu.bus.cp15.write(1, 0, 0, 0x2000);
    cpu.step();
    assert.deepEqual([cpu.pc, cpu.cpsr, cpu.r[14]], [0xffff000c, 0xd7, main + 4]);
});

test("base-in-list writeback and empty STM differ between ARM7 and ARM9", () => {
    for (const id of [7, 9]) {
        const cpu = core(id, 0xe8a10003, 0xe8b2000c, 0xe8a40000);
        cpu.r.set([11, ram, ram, 0, ram + 16]);
        cpu.step(); // STMIA r1!,{r0,r1}
        const saved = id === 7 ? ram + 8 : ram;
        assert.equal(cpu.bus.peekWord(id, ram + 4), saved);
        cpu.step(); // LDMIA r2!,{r2,r3}
        assert.deepEqual([...cpu.r.slice(2, 4)], [id === 7 ? 11 : ram + 8, saved]);
        cpu.step();
        assert.equal(cpu.r[4], ram + 80);
        assert.equal(cpu.bus.peekWord(id, ram + 16), id === 7 ? private7 + 20 : 0);
    }
});

test("ARM9 Thumb BLX suffix and POP can return to ARM unless CP15 requests legacy PC loads", () => {
    const cpu = core(9, 0xe12fff10, 0xe800f000, loop);
    cpu.r[0] = main + 5;
    step(cpu, 3);
    assert.deepEqual([cpu.pc, cpu.thumb, cpu.r[14]], [main + 8, false, main + 9]);
    for (const legacy of [false, true]) {
        const pop = core(9, 0xe12fff10, 0x0000bd00);
        pop.bus.cp15.write(1, 0, 0, legacy ? 0x8000 : 0);
        pop.r[0] = main + 5;
        pop.r[13] = ram;
        pop.bus.write(pop, ram, 32, main);
        step(pop, 2);
        assert.deepEqual([pop.pc, pop.thumb, pop.r[13]], [main, legacy, ram + 4]);
    }
});
