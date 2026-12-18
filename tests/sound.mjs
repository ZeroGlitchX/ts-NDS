import { createHash } from "node:crypto";
import { Machine } from "../dist/machine.js";
import { sampleTicks } from "../dist/sound.js";
import { fixture } from "./fixture.mjs";

export const base = 0x04000400, control = 0x04000500, cap = control + 8;
export const ram = 0x02010000, destination = ram + 0x1000;
export function rig() {
    const samples = [];
    const m = Machine.directBoot(fixture(), { audio: (l, r, tick) => samples.push([l, r, tick]) });
    m.bus.io[7].halted = m.bus.io[9].halted = true;
    const port = () => ({id: 7, tick: m.tick - m.bus.peripherals.slept});
    const write = (address, value, width = 32) => m.bus.write(port(), address, width, value);
    const read = (address, width = 32) => m.bus.read(port(), address, width);
    write(control, 0x807f);
    function voice(id, command, data = [], period = 512, loop = 0) {
        const address = base + id * 16, source = ram + id * 256;
        data.forEach((v, i) => write(source + i * 4, v));
        write(address + 4, source);
        write(address + 8, (loop << 16) | (-period & 65535));
        write(address + 12, data.length - loop);
        write(address, command);
    }
    function capture(id, flags, words, period = 512) {
        write(base + 16 * (1 + 2 * id) + 8, -period, 16);
        write(cap + 8 + 8 * id, destination + id * 1024);
        write(cap + 12 + 8 * id, words);
        write(cap + id, flags, 8);
    }
    return { m, samples, read, write, voice, capture, run: n => m.runTo(n * sampleTicks) };
}

// All audio and captured RAM come from the normal machine clock and ARM7 bus.
// The two sides deliberately have different source formats and timer reloads.
export function soundProbe(partitioned = false) {
    const { samples, m, voice, capture, run, read } = rig();
    voice(0, 0x88020158, [0x7f410088, 0x20406080, 0x10203040, 0xff00c010], 799, 1);
    voice(2, 0xa87c005d, [0x60100100, 0x9234effe, 0xcccdfabc, 0x8ffe4067], 521, 2);
    voice(5, 0xc81a0148, [0x0023fabc, 0x65432107, 0x67452301, 0xfe98dcba], 427, 2);
    voice(8, 0xe352020b, [], 1301);
    voice(15, 0xe0700309, [], 1546);
    capture(0, 0x84, 256, 512);
    capture(1, 0x8c, 128, 467);
    if (partitioned) for (let i = 113; i < 512 * sampleTicks; i += 7001) m.runTo(i);
    run(512);
    const stereo = Buffer.alloc(2048);
    samples.forEach(([l, r], i) => {
        stereo.writeInt16LE(l, i * 4);
        stereo.writeInt16LE(r, i * 4 + 2);
    });
    const digest = bytes => createHash("sha256").update(bytes).digest("hex");
    const captureHash = (address, length) => {
        const data = Buffer.alloc(length);
        for (let i = 0; i < length; i += 4) data.writeUInt32LE(read(address + i), i);
        return digest(data);
    };
    return { frames: samples.length, active: read(cap) & 0x8080, stereo: digest(stereo),
        left: captureHash(destination, 1024), right: captureHash(destination + 1024, 512) };
}

export const expectedSound = {
    frames: 512,
    active: 0,
    stereo: "530f169e4bbc510a90e0ce63debd86cfb51dae1b85514cb77f1b6a7b9f8d896e",
    left: "39322de877ce10ad879dcaf8ed70a1902b8fa1106ac2390a319ac668e58170f8",
    right: "38cc85ccbb26c910c72d544c0d3b515cc88ede03a33e128f4c1f51ca8b2c18f3"
};
