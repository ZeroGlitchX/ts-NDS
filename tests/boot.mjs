import { Machine } from "../dist/machine.js";
import { frameTicks } from "../dist/video.js";
import { crc16 } from "../dist/card.js";
import { fixture } from "./fixture.mjs";
import { code9, code7 } from "./bootCode.mjs";

export const taps = [[0, 0], [255, 0], [0, 191], [255, 191], [128, 96]];
export const colors = [0x801f, 0x83e0, 0xfc00, 0x83ff, 0xffff, 0xffe0, 0x83ff, 0xfc1f, 0xffdf, 0xc23f];

// The first sector contains a FAT and ARM9 overlay record. The overlay points
// at file 0, a second sector containing the ten pixel colors used by ARM9.
export function bootCard() {
    const card = new Uint8Array(0x9400);
    card.set(fixture({ code9 }));
    const view = new DataView(card.buffer);
    const word = (at, n) => view.setUint32(at, n, true);
    code7.forEach((op, i) => word(0x8000 + 4 * i, op));
    word(0x3c, code7.length * 4);
    word(0x40, 0x9040); word(0x44, 17);
    word(0x48, 0x9000); word(0x4c, 8);
    word(0x50, 0x9020); word(0x54, 32);
    word(0x9000, 0x9200); word(0x9004, 0x9400);
    word(0x9020, 7); word(0x9024, 0x02002200); word(0x9028, 512);
    word(0x9040, 8);
    card[0x9046] = 1;
    card[0x9048] = 7;
    card.set(new TextEncoder().encode("tap.bin"), 0x9049);
    colors.forEach((color, i) => word(0x9200 + i * 4, color));
    view.setUint16(0x15e, crc16(card.subarray(0, 0x15e)), true);
    return card;
}

export function settings() {
    const image = new Uint8Array(0x40000);
    image.set([0xc0, 0x7f], 0x20);
    const v = new DataView(image.buffer);
    for (const base of [0x3fe00, 0x3ff00]) {
        const first = base === 0x3fe00;
        for (const [at, x, y] of [[base + 0x58, 12, 12], [base + 0x5e, 243, 179]]) {
            v.setUint16(at, 4000 - x * 14, true);
            v.setUint16(at + 2, (first ? 180 : 220) + 17 * y, true);
            image.set([x, y], at + 4);
        }
        image[base + 0x70] = first ? 127 : 0;
        v.setUint16(base + 0x72, crc16(image.subarray(base, base + 0x70)), true);
    }
    return image;
}

export function recording() {
    const inputs = [];
    for (const start of [840000, frameTicks + 840000]) {
        for (const [i, [x, y]] of taps.entries()) {
            const tick = start + i * 40000;
            inputs.push({ tick, held: 0, closed: false, pen: { x, y } },
                { tick: tick + 16000, held: 0, closed: false });
        }
    }
    inputs.push({ tick: frameTicks * 3 + 1000, held: 0, closed: true },
        { tick: frameTicks * 3 + 61000, held: 0, closed: false });
    return inputs;
}

export function bootProbe(inputs = recording(), firmware) {
    const events = [];
    const machine = Machine.directBoot(bootCard(), { firmware, trace: e => {
        if (e.kind === "write" && (e.dma !== undefined || e.address >= 0x06000000 ||
            [0x04000188, 0x04000304, 0x040001a4].includes(e.address))) events.push(e);
    }});
    const frames = [], sleep = [];
    let next = 0;
    for (let i = 1; i <= 3; i++) {
        const boundary = frameTicks * i;
        while (inputs[next]?.tick < boundary) {
            const input = inputs[next++];
            machine.runTo(input.tick);
            machine.setInput(input);
        }
        machine.runTo(boundary);
        if (i > 1) {
            const { upper, lower } = machine.bus.video;
            frames.push({ upper: upper.slice(), lower: lower.slice() });
        }
    }
    for (const input of inputs.slice(next)) {
        machine.runTo(input.tick);
        machine.setInput(input);
        machine.runTo(input.tick + 2000);
        sleep.push({ tick: machine.tick, sleeping: machine.sleeping, line: machine.bus.video.line });
    }
    return { machine, frames, events, sleep };
}
