import { Machine } from "../dist/machine.js";
import { frameTicks, lineTicks } from "../dist/video.js";
import { fixture } from "./fixture.mjs";
import { digest } from "./display.mjs";

const io = 0x04000000, source = 0x02020000, lcd = 0x06800000;
export const xy = (x,y) => (x & 65535) | y << 16;
export const rgb = (r,g,b) => r | g << 5 | b << 10;
const square = n => n * n;

// Pack commands four at a time. Only parameters occupy the following words.
export function pack(commands) {
    const words = [];
    for (let i = 0; i < commands.length; i += 4) {
        const group = commands.slice(i, i + 4);
        words.push(group.reduce((value, [op], j) => value | op << (8 * j), 0));
        for (const [, ...params] of group) words.push(...params);
    }
    return words;
}

function scene() {
    const commands = [[0x60, 0xbfff0000], [0x10,0], [0x15], [0x10,2], [0x15], [0x20,0x7fff]];
    function triangle(id, alpha, texture, color, positions) {
        commands.push([0x29, (id << 24) | alpha << 16 | 0x80c0], [0x2a, texture],
            [0x40,0], [0x20,color]);
        for (const [x, y, z, s, t] of positions) {
            commands.push([0x22, xy(s * 16,t * 16)], [0x23,xy((x - 128) * 32, Math.round((96 - y) * 4096 / 96)),z]);
        }
        commands.push([0x41]);
    }
    // Two opposing depth gradients. Each wins part of the overlap.
    triangle(8, 31, 7 << 26 | 0xf0000, 0x7fff, [
        [16,144,-3072,0,40], [112,12,0,32,0], [240,144,3072,64,40]
    ]);
    triangle(16, 31, 4 << 26 | 0x30000 | 16, 0x7fff, [
        [16,48,3072,0,0], [240,48,-3072,56,0], [144,180,0,32,40]
    ]);
    triangle(24, 15, 0, rgb(31,18,26), [
        [40,162,-3584,0,0], [130,66,-3584,0,0], [206,162,-3584,0,0]
    ]);
    commands.push([0x50,0]);
    return pack(commands);
}

// A separate 2D reference grid with the two opaque depth gradients in profile.
function grid(x, y, plot) {
    let c = rgb(2, 3 + (y >> 6), 7 + (y >> 5));
    if (!(x % 16) || !(y % 16)) c = rgb(4,7,12);
    if (plot && x >= 16 && x < 240 && y >= 28 && y <= 164) {
        const a = 32 + Math.floor((x - 16) * 4 / 7), b = 192 - a;
        if (y >= Math.min(a,b)) c = a < b ? rgb(2,11,15) : rgb(13,7,10);
        if (Math.abs(y - a) < 2) c = rgb(7,29,31);
        if (Math.abs(y - b) < 2) c = rgb(31,17,9);
        const d = square(x - 128) + square(y - 96);
        if (d <= 49) c = d <= 16 ? rgb(31,28,24) : rgb(2,4,8);
    }
    return c | 0x8000;
}

export function geometryProbe() {
    const words = scene();
    let transfers = 0;
    const machine = Machine.directEntry(fixture({
        code9: [0xe5801000, 0xee070f90, 0xeafffffe], // Enable geometry DMA, then WFI
        code7: [0xe5c01000, 0xeafffffe] // HALTCNT
    }), e => { if (e.kind === "write" && e.dma === 0) transfers++; });
    const { arm9, arm7, bus } = machine, gx = bus.video.gx;
    arm9.r.set([io + 0xb8, 0xbc400000 | words.length]);
    arm7.r.set([io + 0x301, 0x80]);
    const write = (address, value, width = 32) => bus.write(arm9, address, width, value);
    write(io + 0x304, 0x20f);
    write(io + 0x240, 0x80808080);
    write(io + 0x244, 0x80, 8);
    for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
            const i = y * 8 + x;
            const c = (x < 4) === (y < 4) ? rgb(4,25,26) : rgb(4,17,23);
            write(lcd + i * 2, c | 0x8000, 16);
            if (!(x & 1)) write(lcd + 128 + i, (x + y) & 4 ? 0x0201 : 0x0302, 16);
        }
    }
    for (const [i,c] of [0, rgb(31,17,7), rgb(28,10,8), rgb(31,21,12)].entries()) write(lcd + 0x80000 + 2 * i,c,16);
    for (let y = 0; y < 192; y++) {
        for (let x = 0; x < 256; x++) {
            const at = lcd + (y * 256 + x) * 2;
            write(at + 0x20000, grid(x,y,false), 16);
            write(at + 0x40000, grid(x,y,true), 16);
        }
    }
    write(io + 0x240, 0x80848183); // A texture, B main BG, C sub BG, D LCD capture
    write(io + 0x244, 0x83, 8); // E texture palette
    write(io, 0x1050d);
    write(io + 8, 0, 16);
    write(io + 12, 0x4085, 16);
    write(io + 0x50, 0x0400, 16); // BG2 is a second target for 3D alpha
    write(io + 0x1000, 0x10405);
    write(io + 0x100c, 0x4084, 16);
    write(io + 0x60, 0xa9, 16);
    write(io + 0x332, rgb(16,31,31),16);
    write(io + 0x334, rgb(31,25,17),16);
    write(io + 0x354, 0x7fff);
    write(io + 0x358, rgb(9,7,23) | 31 << 16);
    for (let i = 0; i < 32; i++) write(io + 0x360 + i, i * 2, 8);
    words.forEach((word, i) => write(source + i * 4, word));
    write(io + 0xb0, source);
    write(io + 0xb4, io + 0x400);
    machine.runTo(lineTicks * 192 - 1);
    const count = bus.read(arm9, io + 0x604, 32);
    machine.runTo(lineTicks * 192);
    const polygons = gx.submitted.map(p => [p.attr >>> 24, p.vertices.length, p.translucent]);
    const frames = [], captures = [];
    for (let i = 0; i < 2; i++) {
        write(io + 0x304, i ? 0x820f : 0x20f);
        write(io + 0x64, i ? 0x81330000 : 0x80330000); // Engine A, then the raw 3D layer
        machine.runTo((i + 1) * frameTicks + 192 * lineTicks);
        frames.push({lower: bus.video.lower.slice(), upper: bus.video.upper.slice()});
        captures.push(Uint16Array.from({length: 256 * 192}, (_, n) => bus.read(arm9, lcd + 0x60000 + n * 2, 16)));
    }
    const image = gx.renderer;
    const points = [[80,84], [176,84], [128,96], [62,155], [0,0]].map(([x,y]) => {
        const i = y * 256 + x;
        return [image.id[i], image.translucent[i], image.depth[i], image.color[i] >>> 18];
    });
    const hashes = frames.map(f => [digest(f.upper), digest(f.lower)]);
    return { machine, words: words.length, transfers, count, polygons, frames, captures, points, hashes };
}

export const expected = {
    words: 54,
    count: (9 << 16) | 3,
    polygons: [[8,3,false], [16,3,false], [24,3,true]],
    // Opaque ID, translucent ID (255 = none), stored depth and final alpha.
    points: [[8,255,6124976,31],[16,255,5912196,31],[16,24,8690242,31],
        [0,24,16777215,15],[0,255,16777215,0]],
    grid: "54bb7f67e1c19c9c5e69cceca11e042cee15ce1a5eeccdaae9690ea03ced77ce",
    scene: "409dae024543f0eb71d81cdcebd8b8cc401a913972c1d54059ba0d666c8ec5a4"
};

// An actual ARM9 store, with or without a saturated FIFO. The following
// marker store makes a dropped, duplicated or early command observable.
export function pressure(full) {
    const events = [];
    const machine = Machine.directEntry(fixture({
        code9: [0xe5801000, 0xe5823000, 0xee070f90], code7: [0xeafffffe]
    }), e => { if (e.kind === "stall" || e.kind === "write") events.push(e); });
    const {bus,arm9} = machine;
    bus.io[7].halted = true;
    arm9.r.set([io + 0x444, 0, source, 42]); // PUSH, then the RAM marker
    bus.write(arm9, io + 0x304, 16, 0x20f);
    if (full) for (let i = 0; i < 260; i++) bus.write(arm9, io + 0x454, 32, 0);
    events.length = 0;
    machine.runUntil(() => bus.peekWord(9,source) === 42, 1024);
    const status = bus.read(arm9, io + 0x600, 32);
    return {events, status, tick: machine.tick};
}
