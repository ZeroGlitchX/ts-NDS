import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { image } from "./lcd.mjs";
import { expected, geometryProbe, pressure } from "../tests/geometry.mjs";
import { rgb555 } from "../dist/engine2d.js";

const {machine, words, transfers, count, polygons, frames, hashes, captures, points} = geometryProbe();
assert.equal(words, expected.words);
assert.equal(transfers, words);
assert.equal(count, expected.count);
assert.deepEqual(polygons, expected.polygons);
assert.deepEqual(points, expected.points);
assert.deepEqual(hashes, [[expected.grid,expected.scene], [expected.scene,expected.grid]]);
console.log(transfers, "DMA words ·", count >>> 16, "vertices ·", polygons.length, "polygons");
console.log("Opaque ID, translucent ID, depth, alpha", points);
for (const [i, frame] of frames.entries()) {
    const name = i ? "dist/geometry-swapped.png" : "dist/geometry.png";
    await writeFile(name, image(frame));
    console.log(name, "\n upper", hashes[i][0], "\n lower", hashes[i][1]);
}
const layer = machine.bus.video.gx.renderer.color;
for (let i = 0; i < layer.length; i++) {
    assert.equal(captures[0][i], rgb555(frames[0].lower[i]) | 0x8000);
    assert.equal(captures[1][i], rgb555(layer[i]) | (layer[i] >>> 18 ? 0x8000 : 0));
}
console.log("Verified", layer.length, "pixels each for engine A and raw 3D capture");
const free = pressure(false), stalled = pressure(true);
assert.ok(stalled.tick > free.tick);
assert.ok(stalled.events.some(e => e.kind === "stall" && e.until > e.tick));
console.log("ARM9 RAM marker reached at tick", free.tick, "with room and", stalled.tick, "with a full FIFO");
