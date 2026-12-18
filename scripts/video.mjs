import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { image } from "./lcd.mjs";
import { rgb555 } from "../dist/engine2d.js";
import { digest, displayProbe } from "../tests/display.mjs";

const { machine, frames, events } = displayProbe();
const [first, swapped] = frames;
assert.deepEqual(first.upper, swapped.lower);
assert.deepEqual(first.lower, swapped.upper);
assert.equal(events.filter(e => e.dma === 0).length, 384);
for (let i = 0; i < first.lower.length; i++) {
    assert.equal(machine.bus.read(machine.arm9, 0x06028000 + 2 * i, 16), rgb555(first.lower[i]) | 0x8000);
}
for (const [i, frame] of frames.entries()) {
    const name = i ? "dist/lcd-swapped.png" : "dist/lcd.png";
    await writeFile(name, image(frame));
    console.log(name, "\n upper", digest(frame.upper), "\n lower", digest(frame.lower));
}
console.log("POWCNT1 swap at tick", events.find(e => e.address === 0x04000304).tick);
console.log("384 HBlank transfers and 49,152 remapped pixels verified over", machine.tick, "ticks");
