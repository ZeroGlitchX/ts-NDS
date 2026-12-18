import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { Session } from "../dist/session.js";
import { snapshot, identity } from "../dist/state.js";
import { fixture } from "./fixture.mjs";

const halt = 0xef060000, loop = 0xeafffffe;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

// Tracing forces single-instruction scheduling and the general fetch path.
// Compare complete state at non-aligned boundaries, including a partial lap.
function compare(card, setup, times) {
    const id = identity(card);
    const fast = new Session(card).machine, reference = new Session(card).machine;
    let steps = 0, fetches = 0;
    for (const cpu of [fast.arm7, fast.arm9]) {
        const step = cpu.step.bind(cpu);
        cpu.step = stop => { steps++; step(stop); };
    }
    reference.bus.trace = e => { if (e.kind === "fetch") fetches++; };
    setup(fast);
    setup(reference);
    for (const tick of times) {
        fast.runTo(tick);
        reference.runTo(tick);
        assert.equal(hash(snapshot(fast, id)), hash(snapshot(reference, id)), "divergence at tick " + tick);
    }
    return { fast, steps, fetches };
}

test("ARM7 status polling stops at the exact SPI edge and preserves the remaining instructions", () => {
    const card = fixture({ code9: [halt], code7: [
        0xe1d010b0, 0xe3110080, 0x1afffffc, // LDRH, TST busy, BNE
        0xe2822001, halt
    ] });
    const { fast, steps, fetches } = compare(card, ({ bus, arm7, arm9 }) => {
        arm7.r[0] = 0x040001a0;
        bus.write(arm9, 0x04000204, 16, 0x800);
        bus.write(arm7, arm7.r[0], 32, 0x05a003);
    }, [57, 1023, 1024, 1067]);
    assert.equal(fast.arm7.r[2], 1);
    assert.ok(steps * 4 < fetches);
});

test("cached ARM9 loop yields to VCOUNT and timer edges without losing an IRQ", () => {
    const card = fixture({ code7: [halt], code9: [
        0xe1d010b0, 0xe3510000, 0x0afffffc, // LDRH VCOUNT, CMP #0, BEQ
        0xe2822001, halt
    ] });
    const { fast, steps, fetches } = compare(card, ({ bus, arm7, arm9 }) => {
        const cp = bus.cp15;
        cp.write(6, 0, 0, 0x3f);
        cp.write(6, 1, 0, 0x04000017);
        cp.write(5, 0, 0, 15);
        cp.write(5, 0, 1, 15);
        cp.write(2, 0, 1, 1);
        cp.write(1, 0, 0, 0x1001);
        arm9.r[0] = 0x04000006;
        bus.write(arm7, 0x04000100, 32, 0x00c0fc00);
    }, [2047, 2048, 3212, 4259, 4260, 4321]);
    assert.equal(fast.arm9.r[2], 1);
    assert.ok(fast.bus.io[7].flags & 8);
    assert.ok(steps * 5 < fetches);
});

test("a loop changing memory with identical registers is never dropped", () => {
    const card = fixture({ code9: [halt], code7: [
        0xe5901000, 0xe2811001, 0xe5801000, 0xe3a01000, 0xeafffffa
    ] });
    const { fast, steps, fetches } = compare(card, ({ arm7 }) => { arm7.r[0] = 0x03801000; }, [5555]);
    assert.ok(fast.bus.peekWord(7, 0x03801000) > 100);
    assert.equal(steps, fetches);
});

test("an interrupting DMA and a second live CPU retain single-step bus ordering", () => {
    const card = fixture({ code9: [0xe2800001, 0xeafffffd], code7: [loop] });
    const { fast } = compare(card, ({ arm9, bus }) => {
        bus.write(arm9, 0x040000e0, 32, 123);
        bus.write(arm9, 0x040000b0, 32, 0x040000e0);
        bus.write(arm9, 0x040000b4, 32, 0x02003000);
        bus.write(arm9, 0x040000b8, 32, 0xd5000004);
    }, [3213, 3280]);
    assert.equal(fast.bus.peekWord(9, 0x02003000), 123);
    assert.ok(fast.bus.io[9].flags & 0x100);
});

test("Thumb polling yields on the requested timestamp while a halted peer sleeps", () => {
    const card = fixture({ code9: [halt], code7: [0x28008808, 0x4770d0fc] });
    const { steps, fetches } = compare(card, ({ arm7 }) => {
        arm7.cpsr |= 32;
        arm7.r[1] = 0x04000006;
    }, [87, 3001, 4259]);
    assert.ok(steps * 5 < fetches);
});

test("live ITCM runs preserve DTCM loads, shifted arithmetic, self-modification and deadlines", () => {
    const { fast, steps, fetches } = compare(fixture({ code7: [halt] }), ({ arm9, bus }) => {
        arm9.pc = 0x01ff81e0;
        arm9.r.set([0x03000000, 0, 3, 0x80000001, 0xe3a0602a, arm9.pc + 24]);
        const code = [
            0xe1a00000, 0xe7d01002, 0xe0811183, 0xe0411002, // NOP, LDRB, ADD LSL #3, SUB
            0xe5854000, 0xe7d07002, 0xe3a06000, 0xe2877001, // replace MOV before fetch
            0xe2877001, 0xeafffff5                          // cross a 512-byte boundary
        ];
        code.forEach((op, i) => bus.write(arm9, arm9.pc + 4 * i, 32, op));
        bus.write(arm9, 0x03000003, 8, 9);
    }, [4, 10, 15, 137, 3213]);
    assert.equal(fast.arm9.r[1], 14);
    assert.equal(fast.arm9.r[6], 42);
    assert.ok(steps < fetches);
});

test("a private stack slot may be reused inside a loop only if its value is restored", () => {
    for (const restore of [true, false]) {
        const card = fixture({ code7: [halt], code9: [
            0xe5901000, 0xe2811001, 0xe5801000, restore ? 0xe5802000 : 0xe1a02002,
            0xe3a01000, 0xeafffff9
        ] });
        const { fast, steps, fetches } = compare(card, ({ arm9 }) => {
            arm9.pc = 0x100;
            arm9.r[0] = 0x03000000;
            const data = new DataView(card.buffer);
            for (let i = 0; i < 24; i += 4) arm9.bus.write(arm9, arm9.pc + i, 32, data.getUint32(0x4000 + i, true));
        }, [12, 1285, 4259]);
        assert.equal(fast.bus.read(fast.arm9, 0x03000000, 32) < 2, restore);
        if (restore) assert.ok(steps * 3 < fetches);
    }
});
