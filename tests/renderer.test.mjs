import assert from "node:assert/strict";
import { test } from "node:test";
import { Engine2D, rgb666 } from "../dist/engine2d.js";
import { Vram } from "../dist/vram.js";
import { Renderer, color3d } from "../dist/renderer.js";
import { texel } from "../dist/texture.js";

const opaque = 31 << 18, red = 63, green = 63 << 6, blue = 63 << 12;
const i = 6 * 256 + 6;

function triangle(id, color, depth, alpha = 31, extra = 0) {
    const vertices = [[0,0],[32,0],[0,32]].map(([x,y]) => ({
        x: x * 16, y: y * 16, z: depth, w: 4096, s: 0, t: 0,
        r: color & 63, g: (color >> 6) & 63, b: (color >> 12) & 63
    }));
    return { attr: id << 24 | alpha << 16 | extra, vertices, minY: 0, maxY: 512,
        translucent: alpha > 0 && alpha < 31, texture: 0, palette: 0 };
}
function setup(control = 0) {
    const vram = new Vram(), r = new Renderer(vram);
    r.access(0x60, 16, control);
    r.access(0x354, 16, 32767);
    return r;
}

test("texture and palette mappings select slots independently, including F/G slots 4 and 5", () => {
    const v = new Vram();
    v.registers(0x240,32,0x80808080);
    v.registers(0x244,32,0x808080);
    const lcd = 0x06800000;
    for (let i = 0; i < 4; i++) v.access(9,lcd + i * 0x20000,16,2 ** i);
    v.access(9,lcd + 0x80000,16,7);
    v.access(9,lcd + 0x90000,16,11);
    v.access(9,lcd + 0x94000,16,13);
    v.registers(0x240,32,0x83938b9b);
    v.registers(0x244,32,0x9b9383);
    assert.deepEqual([0,1,2,3].map(n=>v.texture.half(n * 0x20000)), [8,2,4,1]);
    assert.deepEqual([0,4,5].map(n=>v.textureColors.half(n * 0x4000)), [7,11,13]);
    assert.equal(v.access(9,lcd,16),0);
    v.registers(0x240,8,0x83);
    assert.equal(v.texture.half(0),9);
});

test("all indexed texture widths and A3I5/A5I3 decode palette base, index zero and alpha", () => {
    const v = new Vram();
    v.registers(0x240,8,0x83);
    v.registers(0x244,8,0x83);
    for (const [format, data, x, index, alpha] of [
        [1,0xa1,0,1,22], [2,0xc0,3,3,31], [3,0xd0,1,13,31], [4,0xe3,0,227,31], [6,0x8d,0,5,17]
    ]) {
        v.texture.write(0,8,data);
        v.textureColors.write((format === 2 ? 8 : 16) + index * 2,16,0x8456);
        assert.equal(texel(v,format << 26,1,x,0),0x456 | alpha << 16);
    }
    v.texture.write(0,8,0);
    assert.equal(texel(v,4 << 26 | 1 << 29,0,0,0),0);
    assert.equal(texel(v,4 << 26,0,0,0),31 << 16);
});

test("4 by 4 compressed texture blocks use paired slot metadata and both interpolators", () => {
    const v = new Vram();
    v.registers(0x240,32,0x00938b83);
    v.registers(0x244,8,0x83);
    v.textureColors.write(4,16,0x001f);
    v.textureColors.write(6,16,0x7c00);
    for (const slot of [0,2]) {
        const param = (5 << 26) | (slot << 14);
        v.texture.write(slot * 0x20000,8,0xe4);
        v.texture.write(0x20000 + slot * 32768,16,0x4001);
        assert.equal(texel(v,param,0,2,0),0x1f3c0f);
        assert.equal(texel(v,param,0,3,0),0);
        v.texture.write(0x20000 + slot * 32768,16,0xc001);
        assert.equal(texel(v,param,0,2,0),0x1f2c13);
        assert.equal(texel(v,param,0,3,0),0x1f4c0b);
    }
});

test("direct textures use a one-bit alpha and handle negative repeat, mirror and clamp", () => {
    const v = new Vram(), f = 7 << 26;
    v.registers(0x240,8,0x83);
    v.texture.write(0,16,0x801f);
    v.texture.write(14,16,0x83e0);
    v.texture.write(16,16,0x1234);
    assert.equal(texel(v,f,0,-1,-1),0x1f001f);
    assert.equal(texel(v,f | 0x10000,0,-1,0),0x1f03e0);
    assert.equal(texel(v,f | 0x50000,0,-1,0),0x1f001f);
    assert.equal(texel(v,f | 0x50000,0,8,0),0x1f03e0);
    assert.equal(texel(v,f,0,0,1) >>> 16,0);
});

test("depth and polygon ID suppress hidden fragments and repeated translucent blends", () => {
    const r = setup(8);
    const back = triangle(1,red,0x60000), front = triangle(2,green,0x50000,15);
    r.draw([front,back,triangle(3,blue,0x70000),front],0);
    assert.equal(r.color[i],opaque | 31 | 31 << 6);
    assert.equal(r.depth[i],0x60000);
    assert.equal(r.id[i],1);
    assert.equal(r.translucent[i],2);
    front.attr |= 0x800;
    r.draw([back,front,triangle(3,blue,0x58000,15)],1);
    assert.equal(r.depth[i],0x50000);
    assert.equal(r.translucent[i],2);
});

test("equal-depth tolerance is 512 for Z and 255 for W", () => {
    const r = setup();
    for (const mode of [0,2]) {
        const margin = mode ? 255 : 512;
        for (const diff of [margin, margin + 1]) {
            const a = triangle(1,red,4096), b = triangle(2,green,4096 + diff,31,0x4000);
            for (const v of b.vertices) v.w += diff;
            r.draw([a,b],mode);
            assert.equal(r.id[i], diff === margin ? 2 : 1);
        }
    }
});

test("alpha test discards before depth, wireframe omits the interior and edges use the ID group", () => {
    const r = setup(4 | 32);
    r.access(0x340,8,10);
    r.access(0x332,16,31 << 10);
    r.draw([triangle(8,red,100,10)],0);
    assert.equal(r.color[i],0);
    assert.equal(r.depth[i],0xffffff);
    r.draw([triangle(8,red,100,0)],0);
    assert.equal(r.color[i],0);
    assert.equal(r.color[5],opaque | blue);
    r.draw([triangle(8,red,100)],0);
    assert.equal(r.color[i],opaque | red);
    assert.equal(r.color[5],opaque | blue);
});

test("fog interpolates by depth, honors per-polygon enable and can affect only alpha", () => {
    const r = setup(128);
    r.access(0x358,32,31 << 10);
    r.access(0x361,8,127);
    const p = triangle(1,red,1536 * 512,31,0x8000);
    r.draw([p],0);
    assert.equal(r.color[i],(15 << 18) | 31 << 12 | 31);
    r.access(0x60,16,192);
    r.draw([p],0);
    assert.equal(r.color[i],(15 << 18) | red);
    p.attr &= ~0x8000;
    r.draw([p],0);
    assert.equal(r.color[i],opaque | red);
});

test("toon lookup and shadow pass leave surfaces with the shadow's polygon ID unchanged", () => {
    const r = setup();
    r.access(0x3be,16,31 << 5);
    const toon = triangle(2,red,200,31,32);
    r.draw([toon],0);
    assert.equal(r.color[i],opaque | green);
    const mask = triangle(0,red,300,31,48), shadow = triangle(2,blue,150,31,48);
    r.draw([toon,mask,shadow],0);
    assert.equal(r.color[i],opaque | green);
    shadow.attr += 1 << 24;
    r.draw([toon,mask,shadow],0);
    assert.equal(r.color[i],opaque | blue);
});

test("rear-plane bitmaps use slots 2 and 3 and wrapping scroll offsets", () => {
    const v = new Vram(), r = new Renderer(v);
    v.registers(0x240,16,0x9b93);
    v.texture.write(0x40000,16,0x801f);
    v.texture.write(0x60000,16,42);
    r.access(0x60,16,0x4000);
    r.access(0x356,16,0xffff);
    r.draw([],0);
    assert.equal(r.color[257],opaque | red);
    assert.equal(r.depth[257],42 * 512);
    assert.equal(r.color[0],0);
});

test("3D BG0 keeps RGB666, uses horizontal scroll only and respects windows and second targets", () => {
    const e = new Engine2D(new Vram(),0), buffer = new Uint32Array(256 * 192);
    buffer[1] = red | 15 << 18;
    buffer[2] = blue | opaque;
    e.palette.setUint16(0,31 << 5,true);
    e.access(0,32,0x10108);
    e.access(0x10,32,1 | 12 << 16);
    e.access(0x50,16,0x2000);
    e.draw(0,buffer);
    assert.equal(e.line[0],31 | 31 << 6);
    assert.equal(e.line[1],blue);
    assert.equal(e.line[2],rgb666(31 << 5));
    e.access(0,32,0x12108);
    e.access(0x40,16,1);
    e.access(0x44,16,1);
    e.access(0x48,32,0x3f0000);
    e.draw(0,buffer);
    assert.equal(e.line[0],rgb666(31 << 5));
    assert.equal(e.line[1],color3d(31 << 10));
});

test("the displayed list can be reused only while its register and VRAM inputs are unchanged", () => {
    const r = setup(1), v = r.vram;
    v.registers(0x240, 8, 0x83);
    v.registers(0x244, 8, 0x83);
    const p = triangle(1, 0x3ffff, 100);
    p.texture = 4 << 26;
    const list = [p];
    v.texture.write(0, 8, 1);
    v.textureColors.write(2, 16, 31);
    let draws = 0;
    const draw = r.draw.bind(r);
    r.draw = (...args) => { draws++; draw(...args); };
    r.display(list, 0);
    assert.equal(r.color[i], opaque | red);
    r.access(0x60, 16, 1);
    r.display(list, 0);
    assert.equal(draws, 1);
    v.textureColors.write(2, 16, 992);
    r.display(list, 0);
    assert.equal(r.color[i], opaque | green);
    v.registers(0x240, 8, 0x80);
    v.access(9, 0x06800000, 16, 0);
    v.registers(0x240, 8, 0x83);
    r.display(list, 0);
    assert.equal(r.color[i], opaque);
    r.access(0x60, 16, 0);
    r.display(list, 0);
    assert.equal(r.color[i], opaque | 0x3ffff);
    r.access(0x354, 16, 0);
    r.display(list, 0);
    assert.equal(r.color[i], 0);
    assert.equal(draws, 5);
});

test("texture sample cache separates palettes and coordinates sharing the same low bits", () => {
    const r = setup(1), v = r.vram;
    v.registers(0x240, 8, 0x83);
    v.registers(0x244, 8, 0x83);
    v.texture.write(0, 8, 1);
    v.texture.write(128, 8, 2);
    v.textureColors.write(2, 16, 31);
    v.textureColors.write(4, 16, 992);
    v.textureColors.write(18, 16, 0x7c00);
    const polys = [0, 128, 0].map((s, n) => {
        const p = triangle(n, 0x3ffff, 100);
        p.texture = (4 << 26) | (5 << 20);
        p.palette = n === 2 ? 1 : 0;
        for (const point of p.vertices) {
            point.x += n * 32 * 16;
            point.s = s * 16;
        }
        return p;
    });
    r.draw(polys, 0);
    assert.deepEqual([0,32,64].map(x => r.color[i+x]), [opaque | red, opaque | green, opaque | blue]);
});

test("grayscale interpolation retains perspective rounding on an untextured triangle", () => {
    const r = setup(), p = triangle(1, red | green | blue, 1);
    p.vertices[1].x = p.vertices[2].y = 32;
    p.vertices[2].w = 4108;
    r.draw([p], 0);
    assert.equal(r.color[0], opaque | 62 | 62 << 6 | 62 << 12);
    p.vertices[0].r = p.vertices[0].g = p.vertices[0].b = 0;
    r.draw([p], 0);
    assert.equal(r.color[0], opaque | 31 | 31 << 6 | 31 << 12);
});
