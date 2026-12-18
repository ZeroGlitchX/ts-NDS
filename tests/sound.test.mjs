import assert from "node:assert/strict";
import { test } from "node:test";
import { sampleTicks } from "../dist/sound.js";
import { Machine } from "../dist/machine.js";
import { fixture } from "./fixture.mjs";
import { rig, base, cap, control, destination, ram, soundProbe, expectedSound } from "./sound.mjs";

const left = samples => samples.map(s => s[0]);
const right = samples => samples.map(s => s[1]);
const constant = n => Array(4).fill((n & 65535) | (n << 16));

test("ARM7 can program individual byte lanes and ARM9 has no sound register window", () => {
    const { m, read, write } = rig();
    write(control + 1, 255, 8);
    assert.equal(read(control + 1, 8), 0xbf);
    assert.equal(read(control), 0xbf7f);
    write(base, 0xffffffff);
    assert.equal(read(base), 0xff7f837f);
    write(base + 4, ram);
    assert.equal(read(base + 4), 0);
    write(cap + 8, -1);
    assert.equal(read(cap + 8), 0x07fffffc);
    // The same address is a write-only geometry command port on ARM9.
    assert.equal(m.bus.read(m.arm9, control, 16), 0);
    m.bus.write(m.arm9, control, 32, 1);
    assert.equal(read(control), 0xbf7f);
});

test("PCM8 plays signed bytes after three dummy periods and clears busy at the last sample", () => {
    const { samples, voice, read, run } = rig();
    voice(0, 0x9000007f, [0x7f00ff80, 0, 0, 0x09080706]);
    run(18);
    assert.equal(read(base + 3, 8), 0x90);
    run(19);
    assert.equal(read(base + 3, 8), 0x10);
    run(20);
    assert.deepEqual(left(samples).slice(0, 7), [0,0,0,-512,-4,0,508]);
    assert.deepEqual(left(samples).slice(-5), [24,28,32,36,0]);
    assert.ok(right(samples).every(v => v === 0));
    assert.deepEqual(samples.map(s => s[2]), samples.map((_, i) => (i + 1) * sampleTicks));
});

test("PCM16 uses PNT+LEN for end, loops only LEN and preserves the held final sample", () => {
    const { samples, voice, read, run, write } = rig();
    const words = [0x00800040, 0x010000c0, 0x01800140, 0xfe00ffc0];
    voice(0, 0xa87f007f, words, 512, 2);
    voice(4, 0xb000807f, words, 512, 1);
    run(15);
    assert.deepEqual(right(samples).slice(3), [1,2,3,4,5,6,-1,-8,5,6,-1,-8]);
    assert.deepEqual(left(samples).slice(-5), [-8,-8,-8,-8,-8]);
    assert.equal(read(base + 64) >>> 31, 0);
    write(base + 65, 0, 8);
    run(16);
    assert.equal(samples.at(-1)[0], 0);
    assert.equal(read(base) >>> 31, 1);
});

test("short transfer stays busy and a repeated start bit leaves the timer in phase", () => {
    const { samples, voice, write, read, run } = rig();
    voice(5, 0xb000007f, constant(0x4000).slice(0,3));
    voice(6, 0xb07f007f, constant(0x4000));
    run(3);
    write(base + 99, 0xb0, 8);
    run(12);
    assert.ok(left(samples).every(x => !x));
    assert.equal(read(base + 80) >>> 31, 1);
    assert.deepEqual(right(samples).slice(2, 5), [0,256,256]);
    assert.equal(read(base + 96) >>> 31, 0);
});

test("IMA ADPCM reads low nibble first and restores predictor and index at loop start", () => {
    const { voice, capture, run, samples, read } = rig();
    voice(0, 0xc800007f, [0x00000000, 0x00777717, 0x77777777, 0xbb898afe], 512, 2);
    capture(0, 0x86, 8);
    run(51);
    assert.deepEqual(left(samples).slice(0,11), Array(11).fill(0));
    assert.equal(read(destination + 20), 11 << 16); // index 0, step 7, delta 7+3+1
    assert.equal(read(destination + 24) & 65535, 17); // index 8, step 16, delta 4+2
    assert.ok(left(samples).slice(19,35).some(v => v === 511));
    assert.deepEqual(left(samples).slice(19,35), left(samples).slice(35,51));
});

test("PSG starts low, has eight duty positions and ignores sample length", () => {
    for (let duty = 0; duty < 8; duty++) {
        const { samples, voice, run } = rig();
        voice(8, 0xf000007f | duty << 24);
        voice(7, 0xe07f007f);
        run(17);
        const wave = Array.from({length: 8}, (_, i) => i >= 7 - duty && duty !== 7 ? 511 : -512);
        assert.deepEqual(left(samples), [0, ...wave, ...wave]);
        assert.ok(right(samples).every(x => x === 0));
    }
});

test("noise uses a 15-bit shift register and a channel restart resets the sequence", () => {
    const { samples, voice, run, write } = rig();
    voice(14, 0xe000007f);
    run(32);
    write(base + 224, 0);
    voice(14, 0xe000007f);
    run(64);
    assert.deepEqual(left(samples).slice(0,17), [0, ...Array(14).fill(-512), 511, 511]);
    assert.deepEqual(left(samples).slice(0,32), left(samples).slice(32));
});

test("master volume, divider, pan, bypass, direct selectors, bias and amplifier mute", () => {
    const { samples, voice, run, write, m } = rig();
    voice(1, 0xa840017f, constant(0x4000));
    voice(3, 0xa87f007f, constant(0x2000));
    run(4);
    write(control, 0xb040);
    run(5);
    write(control, 0xbd40);
    run(6);
    write(control + 4, 0x3ff);
    run(7);
    m.bus.peripherals.spi.power[0] |= 2;
    run(8);
    assert.deepEqual(samples.slice(3).map(s => s.slice(0,2)), [[64,192],[0,0],[32,96],[511,511],[0,0]]);
});

test("both captures run before master volume, from timers 1 and 3, and pack full words", () => {
    const { samples, voice, run, write, read, capture } = rig();
    write(control, 0x8000);
    voice(0, 0xa800007f, constant(0x2345));
    voice(2, 0xa87f007f, constant(-32768));
    capture(0, 0x84, 2);
    capture(1, 0x8c, 1, 1024);
    run(3);
    assert.equal(read(destination + 4), 0);
    run(4);
    assert.equal(read(destination + 4), 0x23450000);
    assert.equal(read(cap,16), 0x8c04);
    run(8);
    assert.equal(read(destination + 1024), 0x80808000);
    assert.equal(read(cap,16), 0x0c04);
    assert.ok(samples.every(([l,r]) => l === 0 && r === 0));
});

test("capture with zero length loops at one word and preserves direct-source hardware quirks", () => {
    for (const [flags, expected] of [[0x80, 0x80008000], [0x82, 0x80008000], [0x83, 0x40004000]]) {
        const { voice, capture, run, read } = rig();
        voice(0, 0xa800007f, constant(-0x6000));
        voice(1, 0xa800007f, constant(-0x6000));
        capture(0, flags, 0);
        run(6);
        assert.equal(read(destination), expected);
        assert.equal(read(destination + 4), 0);
        assert.ok(read(cap) & 128);
    }
});

test("capture can sample between DAC edges and ARM7 POWCNT2 gates sound independently of Wi-Fi", () => {
    const { m, voice, read, write, samples, capture } = rig();
    voice(0, 0xa800007f, constant(0x1000), 64);
    capture(0, 0x86, 4, 64);
    m.runTo(1024);
    assert.equal(read(destination + 4), 0x10000000);
    write(0x04000304, 2, 16);
    m.runTo(4096);
    assert.deepEqual(left(samples), [0,0]);
    assert.equal(read(0x04000304), 2);
    assert.equal(read(destination + 8), 0x10001000);
    assert.equal(read(cap) & 128, 0);
    write(0x04000304, 3, 16);
    m.runTo(6144);
    assert.equal(samples.at(-1)[0], 64);
});

test("ARM7 guest executes SoundBias SWI and a direct register write cancels the ramp", () => {
    const m = Machine.directBoot(fixture({code7:[0xef080000, 0xeafffffe]}));
    m.bus.io[9].halted = true;
    m.arm7.r[1] = 2;
    m.runTo(64);
    assert.equal(m.bus.read(m.arm7, control + 4, 16), 508);
    m.bus.write({id: 7, tick: m.tick}, control + 4, 16, 0x123);
    m.runTo(9000);
    assert.equal(m.bus.read(m.arm7, control + 4, 16), 0x123);
});

test("sleep freezes channel phase and emits no catch-up audio after lid wake", () => {
    const { m, samples, voice, run, write } = rig();
    voice(0, 0x9000007f, [0x7f00ff80, 0, 0, 0]);
    run(4);
    m.setInput({held:0, closed:true});
    m.bus.io[7].ie = 1 << 22;
    write(0x04000301, 0xc0, 8);
    run(1004);
    assert.equal(samples.length, 4);
    m.setInput({held:0, closed:false});
    run(1005);
    assert.deepEqual(left(samples), [0,0,0,-512,-4]);
});

test("guest ARM7 instructions start PCM and return the sound control byte", () => {
    // stmia r0, {r1-r3} / str r5,[r4] / ldrb r6,[r7,#1] / b .
    const samples = [];
    const m = Machine.directBoot(fixture({code7:[0xe880000e, 0xe5845000, 0xe5d76001, 0xeafffffe]}),
        {audio: l => samples.push(l)});
    m.bus.io[9].halted = true;
    m.bus.write(m.arm7, control, 16, 0x807f);
    m.bus.write(m.arm7, ram, 32, 0x80000340);
    m.arm7.r.set([base + 4, ram, 0xfe00, 4, base, 0x9000007f, 0, control]);
    m.runTo(7 * sampleTicks);
    assert.equal(m.arm7.r[6], 0x80);
    assert.deepEqual(samples, [0,0,0,0,256,12,0]);
});

test("mixed stereo and two RAM captures remain identical across arbitrary runTo boundaries", () => {
    assert.deepEqual(soundProbe(), expectedSound);
    assert.deepEqual(soundProbe(true), expectedSound);
});
