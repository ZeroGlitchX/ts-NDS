import { Machine } from "../dist/machine.js";
import { fixture } from "./fixture.mjs";

const loop = 0xeafffffe, ram = 0x02002000;
function setup(code9, code7) {
    const events = [];
    const machine = Machine.directEntry(fixture({code9, code7}), event => events.push(event));
    return { machine, events };
}

export function conflict() {
    const probe = setup([0xe5801000, loop], [0xe5901000, loop]); // STR vs LDR
    const {arm7, arm9} = probe.machine;
    arm9.r.set([ram, 42]);
    arm7.r[0] = ram;
    probe.machine.runUntil(() => arm7.pc === 0x03800004, 32);
    return probe;
}

export function masked() {
    // ARM7 polls IF, enables IE and then IME. The next instruction should vector.
    const probe = setup([0xe5801000, loop], [
        0xe5902014, // LDR r2,[r0,#0x14]
        0xe5803010, // STR r3,[r0,#0x10]
        0xe5804008, // STR r4,[r0,#8]
        loop
    ]);
    const {arm7, arm9, bus} = probe.machine;
    bus.write(arm9, 0x04000184, 16, 0x8000);
    bus.write(arm7, 0x04000184, 16, 0x8400);
    arm9.r.set([0x04000188, 42]);
    arm7.cpsr = 0x1f;
    arm7.r.set([0x04000200, 0, 0, 1 << 18, 1]);
    probe.events.length = 0;
    probe.machine.runUntil(() => arm7.pc === 0x18, 32);
    return probe;
}

export function ownerDma() {
    // ARM9 arms DMA0 with a register store. ARM7 increments a counter in a private loop.
    const probe = setup([0xe5801000, 0xe3a02001, loop], [0xe2822001, 0xeafffffd]);
    const {arm9, bus} = probe.machine;
    bus.write(arm9, 0x040000e0, 32, 0x12345678);
    bus.write(arm9, 0x040000b0, 32, 0x040000e0);
    bus.write(arm9, 0x040000b4, 32, ram);
    arm9.r.set([0x040000b8, 0xc5000004]); // IRQ, fixed source, 32 bits, four words
    probe.events.length = 0;
    probe.machine.runUntil(() => arm9.r[2] === 1, 64);
    return probe;
}

export function timeline() {
    return [conflict, masked, ownerDma].flatMap(probe => probe().events.map(e => ({
        probe: probe.name, tick: e.tick, cpu: e.cpu, dma: e.dma ?? null, kind: e.kind,
        address: e.address, width: e.width, value: e.value, until: e.until ?? null
    })));
}
