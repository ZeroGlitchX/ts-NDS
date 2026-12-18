import assert from "node:assert/strict";
import { expectedSound, soundProbe } from "../tests/sound.mjs";
import { sampleRate } from "../dist/sound.js";

const result = soundProbe();
assert.deepEqual(result, expectedSound);
assert.deepEqual(soundProbe(true), result);
console.log(result.frames, "native stereo frames at", sampleRate.toFixed(6), "Hz");
console.log("Stereo   ", result.stereo);
console.log("Capture 0", result.left);
console.log("Capture 1", result.right);
console.log("Both captures completed. All three hashes match with irregular time slices.");
