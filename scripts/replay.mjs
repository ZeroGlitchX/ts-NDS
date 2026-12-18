import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { identity, restore, snapshot } from "../dist/state.js";
import { inspectCard } from "../dist/card.js";
import { bits } from "../dist/gamepads.js";
import { Session, frameMs } from "../dist/session.js";
import { sampleTicks } from "../dist/sound.js";
import { frameTicks } from "../dist/video.js";
import { relayCard, targets } from "../tests/relay.mjs";
import { image } from "./lcd.mjs";

const { values } = parseArgs({ options: { card: { type: "string" } } });
const local = values.card;
const card = local ? new Uint8Array(await readFile(local)) : relayCard();
const frames = 600, rtcSeconds = 946684800;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const metadata = inspectCard(card, card.length);
const profile = {
    title: metadata.title, code: metadata.code, revision: card[0x1e], sha256: hash(card),
    board: "NTR-001", boot: "direct", rtcSeconds, frames, frameTicks
};

// Fingerprint the core's own fields, including RAM, banked registers, timers,
// pending events and device buffers. Describe cycles and shared views once.
// This is a test of two fresh runs of one build, never a loadable save file.
function state(machine) {
    const digest = createHash("sha256"), ids = new Map();
    const fields = JSON.stringify(machine, (_, value) => {
        // The immutable payload is already identified by the profile digest.
        if (value === machine.bus.slot.image) return profile.sha256;
        if (typeof value === "number" && !Number.isFinite(value)) return String(value);
        if (!value || typeof value !== "object") return value;
        if (ids.has(value)) return "ref:" + ids.get(value);
        ids.set(value, ids.size);
        if (value instanceof Set) return [...value];
        if (ArrayBuffer.isView(value)) return [value.constructor.name, value.byteOffset, value.byteLength, value.buffer];
        if (value instanceof ArrayBuffer) {
            digest.update(new Uint8Array(value));
            return value.byteLength;
        }
        return value;
    });
    return digest.update(fields).digest("hex");
}

const events = [];
function press(frame, length, held, pen) {
    events.push({ tick: frame * frameTicks, held, closed: false, pen },
        { tick: (frame + length) * frameTicks, held: 0, closed: false });
}
for (const base of [0, 200, 400]) {
    if (base) press(base, 1, bits.start); // restart from the win screen
    press(base + 8, 2, bits.start);
    press(base + 26, 8, bits.right);
    for (let i = 1; i < targets.length; i++) {
        const [x, y] = targets[i];
        press(base + 30 + 20 * i, 3, 0, { x, y });
    }
}

const channels = ["upper", "lower", "audio", "state"];
const expected = [], timings = [];
const report = { profile, events, firstDivergence: null, firstStop: null, hashes: expected };
const save = () => writeFile(local ? "dist/local-replay.json" : "dist/replay.json", JSON.stringify(report, null, 2) + "\n");
for (let run = 0; run < 2; run++) {
    const session = new Session(card, rtcSeconds);
    let index = 0, input = { held: 0, closed: false }, samples = 0;
    const recording = structuredClone(events);
    for (let i = 0; i < frames; i++) {
        if (recording[index]?.tick === session.machine.tick) input = recording[index++];
        const start = performance.now();
        let frame;
        try {
            frame = session.frame(input);
        } catch (error) {
            report.firstStop = { run: run + 1, frame: i + 1, tick: session.machine.tick, message: error.message };
            await save();
            throw error;
        }
        timings.push(performance.now() - start);
        samples += frame.audio.length / 2;
        assert.equal(frame.tick, (i + 1) * frameTicks);
        const actual = { tick: frame.tick, upper: hash(frame.upper), lower: hash(frame.lower),
            audio: hash(frame.audio), state: state(session.machine) };
        if (!run) expected.push(actual);
        else for (const channel of channels) {
            if (expected[i][channel] === actual[channel]) continue;
            report.firstDivergence = { frame: i + 1, tick: frame.tick, channel,
                expected: expected[i][channel], actual: actual[channel] };
            await save();
            throw new Error("Replay mismatch " + JSON.stringify(report.firstDivergence));
        }
        if (local) continue;
        if (!run && i === 100) await writeFile("dist/relay.png", image(frame));
        if (i % 200 === 14) assert.ok(frame.audio.some(Boolean), "launch sound " + i);
        if (i % 200 === 48) assert.equal(session.machine.bus.peekWord(9, 0x02070004), 1, "D-pad hit");
        if (i % 200 === 190) assert.equal(session.machine.bus.peekWord(9, 0x02070004), 8, "all lamps lit");
    }
    assert.equal(index, recording.length);
    assert.equal(samples, Math.floor((frames * frameTicks - session.machine.bus.peripherals.slept) / sampleTicks));
    console.log("Run", run + 1, "·", samples, "stereo pairs ·", index, "input changes ·", frames, "frames");
}
for (const channel of channels) {
    const hashes = expected.map(frame => frame[channel]);
    if (!local) assert.ok(new Set(hashes).size > 2, channel + " must change");
    console.log(channel, hash(hashes.join("")));
}
timings.sort((a, b) => a - b);
const quantile = p => timings[Math.ceil(timings.length * p) - 1];
report.coreMs = { median: quantile(.5), p95: quantile(.95), budget: frameMs };
if (!local) {
    // Stop during the guest's first page write. Continue the original and a
    // new machine restored from that exact bus phase, using the same inputs.
    const original = new Session(card, rtcSeconds);
    original.frame({ held: bits.start, closed: false });
    original.machine.setInput({ held: bits.right, closed: false });
    const slot = original.machine.bus.slot;
    original.machine.runUntil(() => slot.backup.op === 2 && slot.spiDeadline < Infinity, 12 * frameTicks);
    const id = identity(card);
    const cut = snapshot(original.machine, id);
    const resumed = restore(original, id, cut);
    const tick = original.machine.tick;
    assert.equal(state(original.machine), state(resumed.machine));
    let index = 0, input = { held: 0, closed: false };
    for (let i = 0; i < frames; i++) {
        if (events[index]?.tick === original.machine.tick - tick) input = events[index++];
        const a = original.frame(input), b = resumed.frame(input);
        for (const channel of ["upper", "lower", "audio"]) {
            assert.deepEqual(a[channel], b[channel], "restored " + channel + " at tick " + a.tick);
        }
        assert.equal(state(original.machine), state(resumed.machine), "restored state at tick " + a.tick);
    }
    assert.equal(resumed.machine.bus.slot.backup.bytes[0], 8);
    report.resume = { tick, frames, size: cut.length, firstDivergence: null };
    console.log("Partial AUXSPI write restored at tick", tick, "·", frames, "matching frames ·", cut.length, "bytes");
}
await save();
if (!local) await writeFile("dist/star-relay.nds", card);
console.log(profile.title, "· revision", profile.revision, "·", profile.board, "·", profile.boot, "· no divergence");
console.log("Core only · median", report.coreMs.median.toFixed(2), "ms · p95", report.coreMs.p95.toFixed(2),
    "ms · budget", frameMs.toFixed(2), "ms");
