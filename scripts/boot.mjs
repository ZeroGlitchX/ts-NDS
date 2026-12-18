import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Machine } from "../dist/machine.js";
import { NitroFiles } from "../dist/nitro.js";
import { bootCard, bootProbe, recording, taps } from "../tests/boot.mjs";
import { digest } from "../tests/display.mjs";

const { values } = parseArgs({ options: {
    library: { type: "string" }, card: { type: "string" }, ticks: { type: "string" }, firmware: { type: "string" },
    bios9: { type: "string" }, bios7: { type: "string" }
}});
const reset = !!(values.bios9 || values.bios7);
if (reset && !(values.firmware && values.bios9 && values.bios7)) {
    throw new Error("Firmware reset requires --bios9, --bios7 and --firmware");
}
const ticks = Number(values.ticks ?? 100_000);
if (!Number.isSafeInteger(ticks) || ticks < 0) throw new Error("Invalid --ticks budget");

if (values.library) {
    if (values.card || values.firmware || reset) throw new Error("Use --library with --ticks only");
    const entries = await readdir(values.library, {withFileTypes: true});
    const cards = entries.filter(e => e.isFile() && /\.nds$/i.test(e.name));
    if (!cards.length) throw new Error("No .nds files in that directory");
    let reached = 0;
    for (const [i, entry] of cards.entries()) {
        try {
            const machine = Machine.directBoot(await readFile(join(values.library, entry.name)));
            machine.runTo(ticks);
            reached++;
        } catch (error) {
            console.error("Card", i + 1, error.message);
            process.exitCode = 1;
        }
    }
    console.log(reached, "of", cards.length, "cards reached tick", ticks);
} else if (values.card || values.firmware || reset) {
    const card = values.card ? await readFile(values.card) : bootCard();
    const firmware = values.firmware ? await readFile(values.firmware) : undefined;
    const machine = reset ? Machine.firmwareBoot(card, {
        firmware, bios9: await readFile(values.bios9), bios7: await readFile(values.bios7)
    }) : Machine.directBoot(card, { firmware });
    machine.runTo(ticks);
    const pc = arm => "0x" + arm.pc.toString(16).padStart(8, "0");
    console.log(reset ? "BIOS reset" : "Direct boot", "reached tick", machine.tick,
        "ARM9", pc(machine.arm9), "ARM7", pc(machine.arm7));
} else {
    if (values.ticks) throw new Error("Use --ticks with a local card or firmware image");
    const files = new NitroFiles(bootCard());
    const file = files.path("tap.bin");
    assert.deepEqual(files.overlay(9, 7).file, file);
    const inputs = recording();
    const a = bootProbe(inputs), b = bootProbe(structuredClone(inputs));
    assert.deepEqual(a.events, b.events);
    assert.deepEqual(a.sleep, b.sleep);
    assert.deepEqual(a.frames, b.frames);
    assert.deepEqual(a.sleep.map(s => s.sleeping), [true, false]);
    const dma = a.events.filter(e => e.dma === 0);
    assert.equal(dma.length, 256);
    const sector = new DataView(file.bytes.buffer, file.bytes.byteOffset, file.bytes.length);
    for (const [i, e] of dma.slice(128).entries()) assert.equal(e.value, sector.getUint32(i * 4, true));
    console.log("Slot-1 read two 512-byte sectors via", dma.length, "DMA writes");
    console.log("ARM9 overlay 7 points to tap.bin at 0x" + file.start.toString(16));
    const received = a.events.filter(e => e.address === 0x04000188);
    assert.equal(received.length, 10);
    assert.deepEqual(a.frames[0].lower, a.frames[1].upper);
    for (const [i, frame] of a.frames.entries()) {
        for (const [j, [x, y]] of taps.entries()) {
            const pos = y * 256 + x;
            assert.equal(received[i * 5 + j].value, pos);
            const color = sector.getUint16((i * 5 + j) * 4, true);
            assert.equal(frame.lower[pos], ((color & 31) << 1) | ((color & 992) << 2) | ((color & 31744) << 3));
        }
        console.log(i ? "After swap" : "Before swap", "· five lower LCD taps ·", digest(frame.lower));
    }
    console.log("Lid wake after", a.machine.bus.peripherals.slept, "suspended ticks");
    console.log(inputs.length, "timestamped inputs replayed with identical transfers and LCDs");
}
