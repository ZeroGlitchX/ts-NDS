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

function cacheMain(bus, data = false) {
    const cp = bus.cp15;
    cp.write(6, 0, 0, 0x3f);
    cp.write(6, 1, 0, 0x04000017); // Uncached I/O
    cp.write(5, 0, 0, 15);
    cp.write(5, 0, 1, 15);
    cp.write(2, 0, 1, 1);
    if (data) cp.write(2, 0, 0, 1);
    cp.write(1, 0, 0, data ? 0x1005 : 0x1001);
}

test("ARM9 reads cached words up to invalidation and fetches a new line at byte 32", () => {
    const card = fixture({ code9: [
        0xe3a03003, 0xe2833001, 0xe3a00001, 0xee072f35, // MOV, ADD, MOV r0, MCR invalidate I-line at r2
        0xe2833001, 0xe3a01002, 0xe2833001, 0xe2833001, // MOV r1 must see the new line
        0xe2833005, halt
    ] });
    const { fast, steps, fetches } = compare(card, ({ bus, arm7, arm9 }) => {
        cacheMain(bus);
        bus.io[7].halted = true;
        arm9.r[2] = arm9.pc;
        bus.fetch(arm9);
        bus.write(arm7, arm9.pc + 8, 32, 0xe3a0002a);
        bus.write(arm7, arm9.pc + 20, 32, 0xe3a0102b);
    }, [3, 7, 19]);
    assert.deepEqual([...fast.arm9.r.slice(0, 4)], [1, 43, 0x02000000, 12]);
    assert.ok(steps < fetches);
});

test("a cached control write changes byte order before the next opcode in the same line", () => {
    const card = fixture({ code9: [
        0xe3a01003, 0xee010f10, // MOV r1, #3 and MCR p15, 0, r0, c1, c0, 0
        0x041081e2, 0x051081e2, 0x000006ef // big-endian ADD #4, ADD #5, HALT
    ] });
    const { fast, steps, fetches } = compare(card, ({ bus, arm9 }) => {
        cacheMain(bus);
        bus.io[7].halted = true;
        arm9.r[0] = 0x1081;
        bus.fetch(arm9);
    }, [12]);
    assert.equal(fast.arm9.r[1], 12);
    assert.ok(fast.bus.io[9].halted);
    assert.ok(steps < fetches);
});

test("a timer IRQ interrupts a cached ARM9 run before its fifth instruction", () => {
    const card = fixture({ code9: Array(8).fill(0xe2800001) });
    const { fast, steps, fetches } = compare(card, ({ bus, arm9 }) => {
        cacheMain(bus);
        bus.io[7].halted = true;
        bus.fetch(arm9);
        arm9.cpsr = 0x1f;
        bus.io[9].ie = 8;
        bus.io[9].ime = 1;
        bus.write(arm9, 0x04000100, 32, 0x00c0fffe);
    }, [5]);
    assert.deepEqual([fast.arm9.r[0], fast.arm9.pc, fast.arm9.r[14]], [4, 0x18, 0x02000014]);
    assert.ok(steps < fetches);
});

test("a cached ARM9 block load stalls on its second word and resumes after loading its base", () => {
    const card = fixture({ code9: [0xe2822001, 0xe8900003, 0xe2822001, halt] });
    const { fast } = compare(card, ({ bus, arm7, arm9 }) => {
        cacheMain(bus, true);
        bus.io[7].halted = true;
        const base = 0x0200201c;
        arm9.r[0] = base;
        bus.write(arm7, base + 4, 32, 42);
        bus.fetch(arm9);
        bus.read(arm9, base, 32);
        // At tick 1 the first load hits, but ARM7 holds RAM until tick 2.
        bus.begin(arm7);
        bus.read(arm7, base, 32);
        arm7.tick = bus.finish(0);
    }, [2, 4, 9]);
    assert.deepEqual([...fast.arm9.r.slice(0, 3)], [0, 42, 2]);
});

test("a cached instruction fetch clears the write-through flag after a store to shared WRAM", () => {
    const card = fixture({ code9: [0xe5801000, 0xe2822001, 0xe2822001] });
    const { fast, steps, fetches } = compare(card, ({ bus, arm9 }) => {
        bus.write(arm9, 0x04000247, 8, 0);
        cacheMain(bus, true);
        bus.io[7].halted = true;
        arm9.r.set([0x03000000, 123]);
        bus.fetch(arm9);
        bus.read(arm9, arm9.r[0], 32); // Prime the D-cache for a write-through hit.
    }, [3]);
    assert.equal(fast.bus.peekWord(9, 0x03000000), 123);
    assert.equal(fast.bus.cp15.writeThrough, false);
    assert.ok(steps < fetches);
});

test("cached ARM9 loop yields to VCOUNT and timer edges without losing an IRQ", () => {
    const card = fixture({ code7: [halt], code9: [
        0xe1d010b0, 0xe3510000, 0x0afffffc, // LDRH VCOUNT, CMP #0, BEQ
        0xe2822001, halt
    ] });
    const { fast, steps, fetches } = compare(card, ({ bus, arm7, arm9 }) => {
        cacheMain(bus);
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

test("the first direct geometry write schedules an edge even with an unchanged DMA request", () => {
    const card = fixture({ code9: [
        0xe5801000, 0xe5801000, 0xe5801000, 0xe5801000, // STR COLOR
        0xe5923000, 0xe3130302, 0x1afffffc, halt       // poll GXSTAT bit 27
    ] });
    const { fast } = compare(card, ({ bus, arm9 }) => {
        cacheMain(bus);
        bus.io[7].halted = true;
        bus.write(arm9, 0x04000304, 16, 0x20f);
        arm9.r.set([0x04000480, 31, 0x04000600]);
        bus.fetch(arm9);
    }, [1, 2, 3, 7, 8, 17, 64]);
    assert.equal(fast.bus.video.gx.deadline, Infinity);
    assert.equal(fast.arm9.r[3] & (1 << 27), 0);
    assert.ok(fast.bus.io[9].halted);
});

test("geometry DMA matches individual beats across request changes, IRQs and a timer tie", () => {
    const { fast } = compare(fixture(), ({ bus, arm9 }) => {
        bus.io[7].halted = bus.io[9].halted = true;
        const write = (addr, word) => bus.write(arm9, addr, 32, word);
        write(0x04000304, 0x20f);
        write(0x04000100, 0x00c0ff40); // First overflow coincides with GX at tick 384.
        write(0x040000b0, 0x02010000);
        write(0x040000b4, 0x04000454); // MTX_IDENTITY
        write(0x040000b8, 0xfc400000 | 300);
    }, [3, 4, 5, 383, 384, 448, 449, 1500, 5001, 15000]);
    assert.equal(fast.bus.io[9].flags, 0x108);
    assert.equal(fast.bus.io[9].dma[0].control >>> 31, 0);
});

test("a stalled packed FIFO write resumes once and raises GX IRQ on the half-empty edge", () => {
    const card = fixture({ code9: [0xe5801000, halt] });
    const { fast } = compare(card, ({ bus, arm9 }) => {
        bus.io[7].halted = true;
        bus.write(arm9, 0x04000304, 16, 0x20f);
        arm9.r.set([0x04000400, 0x15151515]);
        for (let i = 0; i < 65; i++) bus.write(arm9, arm9.r[0], 32, arm9.r[1]);
        bus.write(arm9, 0x04000600, 32, 1 << 30);
        assert.equal(bus.io[9].flags, 0);
    }, [1, 2, 39, 40, 120, 4500, 5500]);
    assert.equal(fast.bus.io[9].flags, 1 << 21);
    assert.equal(fast.arm9.pc, 0x02000008);
});
