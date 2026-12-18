import assert from "node:assert/strict";
import { test } from "node:test";
import { frameTicks } from "../dist/video.js";
import { sampleTicks } from "../dist/sound.js";
import { Session } from "../dist/session.js";
import { bits } from "../dist/gamepads.js";
import { fixture } from "./fixture.mjs";
import { relayCard } from "./relay.mjs";

const rest = { held: 0, closed: false };
const halt = [0xef060000];
const idle = () => new Session(fixture({ code9: halt, code7: halt }));

test("session retains the fractional audio phase across fixed clock boundaries", () => {
    const session = idle();
    let total = 0;
    for (let i = 1; i <= 12; i++) {
        const frame = session.frame(rest);
        assert.equal(frame.tick, i * frameTicks);
        assert.equal(session.machine.bus.video.frame, i);
        total += frame.audio.length;
        assert.equal(total, Math.floor(frame.tick / sampleTicks) * 2);
        assert.ok(frame.audio.every(value => !value));
    }
});

test("guest sleep advances timestamps without inventing LCD edges or sound", () => {
    const session = idle();
    const { bus } = session.machine;
    bus.io[7].ie = 1 << 22;
    bus.peripherals.enterSleep();
    const asleep = session.frame({ ...rest, closed: true });
    assert.equal(asleep.tick, frameTicks);
    assert.equal(asleep.audio.length, 0);
    assert.equal(bus.video.frame, 0);
    const awake = session.frame(rest);
    assert.equal(awake.tick, frameTicks * 2);
    assert.equal(awake.audio.length, 2 * Math.floor(frameTicks / sampleTicks));
    assert.equal(bus.video.frame, 1);
});

test("a frame of microphone samples reaches the ARM7 ADC and does not repeat", () => {
    const session = idle();
    const { bus, arm7 } = session.machine;
    const spi = bus.peripherals.spi;
    const observed = [];
    const sample = spi.microphone;
    spi.microphone = tick => {
        const result = sample(tick);
        observed.push(result);
        return result;
    };
    for (const microphone of [new Float32Array([.25, -.5]), undefined]) {
        // A serial conversion completes inside the next frame.
        arm7.tick = session.machine.tick;
        bus.write(arm7, 0x040001c0, 16, 0x8200);
        bus.write(arm7, 0x040001c2, 8, 0xe0);
        session.frame({ ...rest, microphone });
    }
    assert.deepEqual(observed, [.25, 0]);
});

test("Star Relay boots fresh and reacts independently to keys, touch and sound", () => {
    const card = relayCard();
    const session = new Session(card);
    session.frame(rest);
    const title = session.frame(rest).lower.slice();
    session.frame({ ...rest, held: bits.start });
    const game = session.frame(rest);
    assert.notDeepEqual(title, game.lower);
    assert.ok(game.audio.some(Boolean));
    assert.equal(session.machine.bus.peekWord(9, 0x02070004), 0);
    session.frame({ ...rest, pen: { x: 158, y: 96 } });
    session.frame(rest);
    assert.equal(session.machine.bus.peekWord(9, 0x02070004), 1);
    const reset = new Session(card);
    reset.frame(rest);
    assert.deepEqual(reset.frame(rest).lower, title);
    assert.equal(reset.machine.bus.peekWord(9, 0x02070004), 0xffffffff);
});
