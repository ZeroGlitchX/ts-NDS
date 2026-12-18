import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { identity, snapshot, restore } from "../dist/state.js";
import { Machine } from "../dist/machine.js";
import { Session } from "../dist/session.js";
import { frameTicks } from "../dist/video.js";
import { bootCard } from "./boot.mjs";
import { relayCard } from "./relay.mjs";
import { xy } from "./geometry.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");

test("card identity removes only uniform NTR padding beyond a plausible declared end", () => {
    const raw = bootCard();
    new DataView(raw.buffer).setUint32(0x80, raw.length, true);
    const padded = new Uint8Array(raw.length + 512);
    padded.set(raw);
    assert.equal(identity(padded), hash(raw));
    padded.fill(255, raw.length);
    assert.equal(identity(padded), hash(raw));
    padded[padded.length - 1] = 9;
    assert.equal(identity(padded), hash(padded));
    padded[padded.length - 1] = 255;
    padded[0x12] = 2;
    assert.equal(identity(padded), hash(padded));
    padded[0x12] = 0;
    new DataView(padded.buffer).setUint32(0x80, 512, true);
    assert.equal(identity(padded), hash(padded));
});

test("wrong card, size, version, truncation and damaged payload leave the live machine intact", () => {
    const card = relayCard(), s = new Session(card), id = identity(card);
    const bytes = snapshot(s.machine, id);
    const other = card.slice();
    other[0x6500] ^= 1;
    assert.throws(() => restore(new Session(other), identity(other), bytes), /different card/);
    assert.throws(() => restore(new Session(bootCard()), id, bytes), /incompatible/);
    assert.throws(() => restore(s, id, bytes.subarray(1)), /incompatible/);
    for (const at of [4, 12, 512, bytes.length - 40, bytes.length - 1]) {
        const bad = bytes.slice();
        bad[at] ^= 1;
        assert.throws(() => restore(s, id, bad), /incompatible/);
    }
    assert.equal(hash(snapshot(s.machine, id)), hash(bytes));
});

test("headless runs with optional host callbacks restore into a fresh player session", () => {
    const card = relayCard(), id = identity(card);
    // Both runs clock the DAC. A headless run without an audio sink disables that deadline.
    const plain = Machine.directBoot(card, { audio: () => {} });
    const traced = Machine.directBoot(card, { trace: () => {}, microphone: () => 0, audio: () => {} });
    plain.runTo(4000);
    traced.runTo(4000);
    const saved = snapshot(plain, id);
    assert.equal(hash(snapshot(traced, id)), hash(saved));
    const next = restore(new Session(card), id, saved);
    assert.equal(hash(snapshot(next.machine, id)), hash(saved));
});

function resume(s) {
    const id = identity(s.machine.bus.slot.content);
    const bytes = snapshot(s.machine, id);
    const restored = restore(s, id, bytes);
    assert.equal(hash(snapshot(restored.machine, id)), hash(bytes));
    return restored;
}

test("a latched Slot-1 DMA word, pen, clock, and both CPUs resume at the same tick", () => {
    const s = new Session(bootCard(), 1234567890), m = s.machine;
    m.setInput({ held: 16, closed: false, pen: { x: 51, y: 60 } });
    m.runUntil(() => m.bus.io[9].dma.some(ch => ch.data !== undefined), 200000);
    const next = resume(s).machine;
    assert.deepEqual(next.bus.peripherals.spi.pen, { x: 51, y: 60 });
    for (const state of [m, next]) state.runTo(2 * frameTicks);
    const id = identity(m.bus.slot.content);
    assert.equal(hash(snapshot(m, id)), hash(snapshot(next, id)));
});

test("restoring an EEPROM program schedules exactly one commit without changing the original", () => {
    const s = new Session(relayCard()), chip = s.machine.bus.slot.backup;
    chip.exchange(6);
    chip.deselect(0);
    for (const byte of [2, 0, 5, 123]) chip.exchange(byte);
    chip.deselect(0);
    const next = resume(s).machine, copy = next.bus.slot.backup;
    next.runTo(chip.deadline - 1);
    assert.equal(copy.bytes[5], 255);
    next.runTo(chip.deadline + 1);
    assert.equal(copy.bytes[5], 123);
    assert.equal(copy.revision, 1);
    assert.equal(chip.bytes[5], 255);
    assert.ok(chip.busy);
});

test("VRAM windows and the shared vertices of a partial triangle strip survive a state", () => {
    const s = new Session(relayCard());
    const { vram, gx } = s.machine.bus.video;
    vram.registers(0x240, 8, 0x81);
    vram.bg[0].write(0, 16, 0xabcd);
    const g = gx.geometry;
    g.execute(0x29, Int32Array.of(0x011f0080));
    g.execute(0x40, Int32Array.of(2));
    for (const pos of [xy(-2048,-2048), xy(2048,-2048), xy(-2048,2048)]) g.execute(0x25, Int32Array.of(pos));
    const next = resume(s).machine.bus.video;
    assert.equal(next.vram.bg[0].half(0), 0xabcd);
    for (const geometry of [g, next.gx.geometry]) geometry.execute(0x25, Int32Array.of(xy(2048,2048)));
    assert.equal(next.gx.geometry.polygons.length, 2);
    assert.deepEqual(next.gx.geometry, g);
});
