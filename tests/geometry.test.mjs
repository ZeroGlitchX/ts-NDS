import assert from "node:assert/strict";
import { test } from "node:test";
import { Bus } from "../dist/bus.js";
import { Machine } from "../dist/machine.js";
import { Geometry } from "../dist/geometry.js";
import { dot } from "../dist/matrices.js";
import { rgb555 } from "../dist/engine2d.js";
import { lineTicks } from "../dist/video.js";
import { fixture } from "./fixture.mjs";
import { expected, geometryProbe, pack, pressure, xy } from "./geometry.mjs";

const io = 0x04000000, fifo = 0x400, status = 0x600;
function board() {
    const bus = new Bus(), cpu = {id: 9, tick: 0};
    const write = (offset, value, width = 32) => bus.write(cpu, io + offset, width, value);
    const read = (offset, width = 32) => bus.read(cpu, io + offset, width);
    const direct = (op, ...args) => {
        for (const v of args.length ? args : [0]) write(fifo + op * 4, v);
    };
    const send = commands => pack(commands).forEach(w => write(fifo, w));
    const run = tick => {
        cpu.tick = tick;
        bus.advance(tick);
    };
    write(0x304, 0x20f, 16);
    return {bus, gx: bus.video.gx, read, write, send, direct, run};
}

test("geometry DMA produces two intersecting textured surfaces and a translucent edge on either LCD", () => {
    const {machine,words,transfers,count,polygons,frames,hashes,captures,points} = geometryProbe();
    assert.equal(words, expected.words);
    assert.equal(transfers, words);
    assert.equal(count, expected.count);
    assert.deepEqual(polygons, expected.polygons);
    assert.deepEqual(points, expected.points);
    assert.deepEqual(hashes, [[expected.grid,expected.scene], [expected.scene,expected.grid]]);
    assert.deepEqual(frames[0].lower, frames[1].upper);
    assert.deepEqual(frames[0].upper, frames[1].lower);
    const raw = machine.bus.video.gx.renderer.color;
    for (let i = 0; i < raw.length; i++) {
        assert.equal(captures[0][i], rgb555(frames[0].lower[i]) | 32768);
        assert.equal(captures[1][i], rgb555(raw[i]) | (raw[i] >>> 18 ? 32768 : 0));
    }
    assert.equal(captures[1][0], 0);
    assert.notEqual(captures[0][0], 0);
    assert.equal(machine.bus.read(machine.arm9,io + 0x64,32) >>> 31, 0);
});

test("a full FIFO stalls the guest store and commits it once on retry", () => {
    const free = pressure(false), full = pressure(true);
    assert.equal(free.tick, 6);
    assert.equal(full.tick, 45);
    assert.deepEqual(full.events.map(e => [e.kind,e.tick,e.address]), [
        ["stall",0,io + 0x444], ["stall",2,io + 0x444], ["stall",38,io + 0x444],
        ["write",40,io + 0x444], ["write",41,0x02020000]
    ]);
    assert.equal(full.events[0].until, 2);
    assert.equal((full.status >>> 16) & 511, 255);
});

test("packed zero-parameter commands and multiword arguments match direct commands", () => {
    for (const packed of [false,true]) {
        const {send, direct, run, read} = board();
        const commands = [[0x10,2],[0x15],[0x11],[0x1c,4096,-4096,8192],[0x1b,8192,4096,2048],
            [0x71,xy(2048,-1024),4096],[0x72,0x100 | (0x300 << 10)]];
        if (packed) send(commands);
        else for (const [op,...params] of commands) direct(op,...params);
        assert.ok(read(status) & 0x08004001);
        run(2000);
        assert.equal(read(status), 0x6000100);
        assert.deepEqual([0,4,8,12].map(i => read(0x620 + i) | 0), [8192,-5120,10240,4096]);
        assert.equal(read(0x630), xy(2048,-2048) >>> 0);
        assert.equal(read(0x640), 8192);
        assert.equal(read(0x680), 4096);
        direct(0x12,1);
        run(2200);
        assert.equal(read(status), 0x6000000);
        assert.equal(read(0x670), 0);
        assert.equal(read(0x640), 4096);
    }
});

test("signed fixed-point matrix products retain carries and low bits across large cancellation", () => {
    const m = new Int32Array(16);
    m[0] = 2048; m[4] = 2048;
    assert.equal(dot(m,0,1,1,0,0), 1);
    assert.equal(dot(m,0,0,-1,0,0), -1);
    m[0] = 0x7fffffff; m[4] = -0x7ffffffe;
    assert.equal(dot(m,0,0x7fffffff,0x7fffffff,0,0), 524287);
    const {direct,read,run} = board();
    direct(0x17,4096,0,0, 0,4096,0, 0,0,4096, 0,0,2048);
    direct(0x10,1);
    direct(0x1a,0,-4096,0, 4096,0,0, 0,0,4096);
    direct(0x71,xy(4096,2048),0);
    run(500);
    assert.deepEqual([0,4,8,12].map(i => read(0x620 + i) | 0), [2048,-4096,2048,4096]);
});

test("matrix stack overflow is sticky until an explicit high-byte acknowledgement", () => {
    const {direct,read,write,run} = board();
    direct(0x11);
    direct(0x11);
    run(80);
    assert.equal(read(status) & 0x8000, 0x8000);
    write(status + 3, 0, 8);
    assert.ok(read(status) & 0x8000);
    write(status + 1, 128, 8);
    assert.equal(read(status) & 0xa000, 0);
    direct(0x10, 1);
    direct(0x13,31);
    run(200);
    assert.ok(read(status) & 0x8000);
});

test("FIFO count excludes four pipeline entries and level IRQ 21 stays asserted until its condition clears", () => {
    const {write,direct,read,run} = board();
    const mask = 1 << 21;
    write(status + 3, 64, 8);
    assert.equal(read(0x214), mask);
    write(0x214, mask);
    assert.equal(read(0x214), mask);
    for (let i = 0; i < 132; i++) direct(0x15);
    assert.equal((read(status) >>> 16) & 511, 128);
    assert.equal(read(status) & (1 << 25), 0);
    write(0x214, mask);
    assert.equal(read(0x214), 0);
    run(40);
    assert.equal((read(status) >>> 16) & 511, 126);
    assert.equal(read(0x214), mask);
    write(status, 2 << 30);
    write(0x214, mask);
    assert.equal(read(0x214), 0);
    run(5000);
    assert.equal(read(0x214), mask);
    assert.equal(read(status) & 0xc000000, 0xc000000);
    run(5100);
    assert.equal(read(status) & 0xc000000, 0x4000000);
});

test("geometry DMA pauses after 112-word bursts and resumes at its source without repeating writes", () => {
    const writes = [];
    const m = Machine.directEntry(fixture(), e => {
        if (e.dma === 0 && e.kind === "write") writes.push([e.tick,e.value]);
    });
    const {bus,arm9} = m;
    bus.io[7].halted = bus.io[9].halted = true;
    const write = (addr,value) => bus.write(arm9,addr,32,value);
    const base = 0x02010000;
    write(io + 0x304,0x20f);
    for (let i = 0; i < 300; i++) write(base + i * 4,i);
    write(io + 0xb0,base);
    write(io + 0xb4,io + 0x454);
    write(io + 0xb8,0xfc400000 | 300);
    m.runTo(1500);
    assert.equal(writes.length, 224);
    assert.ok(bus.io[9].dma[0].control >>> 31);
    assert.equal(bus.io[9].flags, 0);
    m.runTo(15000);
    assert.deepEqual(writes.map(e => e[1]), Array.from({length:300},(_,i)=>i));
    assert.ok(writes[224][0] - writes[223][0] > 2000);
    assert.equal(bus.io[9].flags, 256);
    assert.equal(bus.io[9].dma[0].control >>> 31, 0);
});

test("SWAP waits for vertical blank and holds later geometry for 392 bus clocks", () => {
    const {direct,run,read,gx} = board();
    direct(0x50,0);
    direct(0x1c,4096,0,0);
    const blank = lineTicks * 192;
    run(blank - 1);
    assert.equal(read(0x670),0);
    assert.ok(read(status) & 0x8000000);
    run(blank);
    assert.equal(gx.deadline, blank + 784);
    run(blank + 784);
    assert.equal(read(0x670),0);
    run(blank + 828);
    assert.equal(read(0x670),4096);
    assert.equal(read(status) & 0x8000000,0);
});

test("box and position tests return signed clip coordinates without emitting polygons", () => {
    const {send,run,read} = board();
    send([[0x70,xy(-2048,-2048),xy(-2048,4096),xy(4096,4096)],[0x71,xy(-1024,0),256]]);
    run(400);
    assert.equal(read(status) & 3,2);
    assert.equal(read(0x620) | 0,-1024);
    send([[0x70,xy(8192,0),xy(0,1024),xy(1024,1024)]]);
    run(800);
    assert.equal(read(status) & 3,0);
    assert.equal(read(0x604),0);
});

test("triangle strips share vertices, alternate winding, and latch attributes only at BEGIN", () => {
    const {send,run,read,gx} = board();
    send([[0x29,0x011f0080],[0x40,2],[0x29,0x021f0040],
        [0x25,xy(-2048,-2048)],[0x25,xy(2048,-2048)],[0x25,xy(-2048,2048)],[0x25,xy(2048,2048)],[0x41]]);
    run(200);
    assert.equal(read(0x604), 0x40002);
    assert.deepEqual(gx.geometry.polygons.map(p=>p.attr >>> 24),[1,1]);
});

test("clipping interpolates vertex colors and honors far-plane rejection and face culling", () => {
    const {send,run,gx} = board();
    for (const attr of [0x80,0x1080,0x1040]) {
        send([[0x29,attr],[0x40,0],[0x20,31],[0x23,xy(-2048,-2048),0],[0x23,xy(2048,-2048),0],
            [0x20,31 << 10],[0x23,xy(0,2048),8192],[0x41]]);
    }
    run(500);
    assert.equal(gx.geometry.polygons.length,1);
    const vertices = gx.geometry.polygons[0].vertices;
    assert.equal(vertices.length,4);
    assert.equal(vertices.filter(v => v.r === 31 && v.b === 31).length,2);
    assert.ok(vertices.every(v => v.z >= 0 && v.z <= 0xffffff));
});

test("lighting combines enabled diffuse light and emission before vertex submission", () => {
    const {send,run,gx} = board();
    send([[0x30,31],[0x31,31 << 21],[0x32,512 << 20],[0x33,31],[0x29,0x1f00c1],[0x40,0],
        [0x21,511 << 20],[0x24,0],[0x24,32],[0x24,32 << 10],[0x41]]);
    run(300);
    const p = gx.geometry.polygons[0];
    assert.deepEqual(p.vertices.map(v => [v.r,v.g,v.b]), Array(3).fill([59,63,0]));
});

test("polygon and vertex RAM stop accepting primitives at capacity", () => {
    const g = new Geometry(), cmd = (op,value) => g.execute(op, Int32Array.of(value));
    cmd(0x29, 0x1f00c0);
    cmd(0x40, 0);
    for (let i = 0; i < 2049; i++) {
        cmd(0x24,0); cmd(0x24,32); cmd(0x24,32 << 10);
    }
    assert.equal(g.vertices,6144);
    assert.equal(g.polygons.length,2048);
    assert.equal(g.overflow,true);
    g.swap();
    assert.equal(g.vertices,0);
    assert.equal(g.polygons.length,0);
});

test("DMA retry keeps a packed word whole when it expands to four FIFO entries", () => {
    let stalls = 0, reads = 0, writes = 0;
    const m = Machine.directEntry(fixture(), e => {
        if (e.dma !== 0) return;
        if (e.kind === "stall") stalls++;
        if (e.kind === "read") reads++;
        if (e.kind === "write") writes++;
    });
    const { bus, arm9 } = m, src = 0x02004000;
    bus.io[9].halted = bus.io[7].halted = true;
    const write = (address, value) => bus.write(arm9,address,32,value);
    write(io + 0x304,0x20f);
    // 280 identity operations, then a position translation that must run once.
    for (let i = 0; i < 70; i++) write(src + i * 4,0x15151515);
    [0x1c,4096,0,0].forEach((w,i) => write(src + (70 + i) * 4,w));
    write(io + 0xb0,src);
    write(io + 0xb4,io + fifo);
    write(io + 0xb8,0xbc400000 | 74);
    m.runTo(12000);
    assert.ok(stalls > 0);
    assert.deepEqual([reads,writes],[74,74]);
    assert.equal(bus.read(arm9,io + 0x670,32),4096);
    assert.equal(bus.read(arm9,io + status,32) & (1 << 27),0);
});

test("power gates the command and rendering ports separately from the ARM7 mixer", () => {
    const {write,read,send,run,bus} = board();
    write(0x304,0x207);
    send([[0x1c,4096,0,0]]);
    write(0x350,0x001f001f);
    write(0x354,32767);
    write(0x304,0x20b);
    write(0x350,0x001f03e0);
    send([[0x50,0]]);
    run(500);
    assert.equal(read(0x670),0);
    write(0x304,0x20f);
    run(lineTicks * 192);
    assert.equal(bus.video.gx.renderer.color[0], 31 << 18 | 63);
    assert.equal(bus.read({id:7,tick:0},io + 0x500,16),0);
});

test("texture matrix transforms keep signed UVs on a quad built with partial coordinates", () => {
    const {send,run,gx} = board();
    send([[0x10,3],[0x1b,8192,2048,4096],[0x2a,1 << 30],[0x22,xy(-16,32)],
        [0x29,0x1f00c0],[0x40,1],[0x23,xy(-1024,-1024),0],
        [0x26,xy(1024,0)],[0x27,xy(1024,0)],[0x25,xy(-1024,1024)],[0x41]]);
    run(500);
    const [quad] = gx.geometry.polygons;
    assert.equal(quad.vertices.length,4);
    for (const v of quad.vertices) assert.deepEqual([v.s,v.t],[-32,16]);
});

test("vector results sign-extend at bit 12 and projection pop ignores its parameter", () => {
    const {send,run,read} = board();
    send([[0x11],[0x1c,256,0,0],[0x12,0],[0x10,2],[0x1a,8192,0,0,0,4096,0,0,0,4096],[0x72,256]]);
    run(400);
    assert.equal(read(0x630,16),0xf000);
    assert.equal(read(0x670),0);
    assert.equal(read(status) & 0xa000,0);
});

test("POS_TEST seeds relative vertices with signed 12-bit fractions", () => {
    const {send,run,gx} = board();
    send([[0x71,xy(0,-2048),0],[0x29,0x1f00c0],[0x40,0],[0x28,0x300],[0x28,0x1ff],[0x25,xy(0,2048)]]);
    run(300);
    const [p] = gx.geometry.polygons;
    assert.equal(p.vertices[0].x,120 * 16);
    assert.equal(p.vertices[0].y,144 * 16);
});

test("vertices on the six planes survive strip reuse, while zero W is discarded", () => {
    const g = new Geometry(), cmd = (op, ...args) => g.execute(op, Int32Array.from(args));
    cmd(0x29, 0x1f00c0);
    cmd(0x40, 2);
    cmd(0x23, xy(-4096, -4096), -4096);
    cmd(0x23, xy(4096, -4096), 4096);
    cmd(0x23, xy(-4096, 4096), 0);
    cmd(0x23, xy(4096, 4096), 0);
    const submitted = g.swap();
    assert.deepEqual(submitted.map(p => p.vertices.length), [3, 3]);
    assert.deepEqual(submitted[0].vertices.map(v => [v.x, v.y]), [[0, 3072], [4096, 3072], [0, 0]]);
    cmd(0x16, ...new Int32Array(16)); // Zero projection maps all corners to (0,0,0,0).
    cmd(0x70, 0, 0, 0);
    assert.equal(g.boxInside, false);
});
