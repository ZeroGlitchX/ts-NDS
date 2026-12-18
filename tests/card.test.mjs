import { test } from "node:test";
import assert from "node:assert/strict";
import { crc16, inspectCard, headerSize } from "../dist/card.js";
import { fixture } from "./fixture.mjs";

test("CRC-16 uses the reflected polynomial, initial FFFF and no final XOR", () => {
    assert.equal(crc16(new TextEncoder().encode("123456789")), 0x4b37);
});
test("preview reads both program descriptors from a bounded view", () => {
    const image = fixture(), packet = new Uint8Array(headerSize + 7);
    packet.set(image.subarray(0, headerSize), 7);
    assert.deepEqual(inspectCard(packet.subarray(7), image.length), {
        title: "VALLEY LIGHT", code: "VNDE", enhanced: false,
        arm9: { offset: 0x4000, entry: 0x02000000, address: 0x02000000, size: 256 },
        arm7: { offset: 0x8000, entry: 0x03800000, address: 0x03800000, size: 256 }
    });
});
test("DS-enhanced cards retain DS mode, DSi exclusives and unknown devices fail", () => {
    assert.ok(inspectCard(fixture({unit: 2}), 0x8100).enhanced);
    assert.throws(() => inspectCard(fixture({unit: 3}), 0x8100), /DSi-only/);
    assert.throws(() => inspectCard(fixture({unit: 1}), 0x8100), /Unrecognized/);
});
test("rejects short headers, corrupt directory data and out-of-file program ranges", () => {
    const image = fixture();
    image[0x15d] ^= 1;
    assert.throws(() => inspectCard(image.subarray(0, 511), 0x8100), /Incomplete/);
    assert.throws(() => inspectCard(image, 0x8100), /checksum/);
    assert.throws(() => inspectCard(fixture(), 0x80ff), /ARM7/);
    assert.throws(() => inspectCard(fixture({arm9: 0xfffffff0}), 0x8100), /ARM9/);
    assert.throws(() => inspectCard(fixture({arm7: 0}), 0x8100), /ARM7/);
});
