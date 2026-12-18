import assert from "node:assert/strict";
import { test } from "node:test";
import { Bus } from "../dist/bus.js";

const bg = 0x06000000, obj = 0x06400000, pal = 0x05000000, oam = 0x07000000;
const io = 0x04000000, lcd = 0x06800000, banks = io + 0x240;
const red = 31, green = 31 << 5, blue = 31 << 10;

function setup(sub = false) {
    const bus = new Bus(), base = io + (sub ? 4096 : 0);
    const cpu = { id: 9, tick: 0 };
    const put = (address, value, width = 16) => bus.write(cpu, address, width, value);
    const reg = (offset, value, width = 16) => put(base + offset, value, width);
    const show = value => reg(0, 0x10000 | value, 32);
    const screen = sub ? bus.video.upper : bus.video.lower;
    put(banks, 0x84848281, 32);
    put(pal, green);
    put(pal + 2, red);
    put(pal + 4, blue);
    put(pal + 514, blue);
    for (let n = 0; n < 128; n++) put(oam + n * 8, 0x200);
    const draw = (line = 0) => {
        bus.advance(4260 * line + 3212);
        cpu.tick = 4260 * line + 3212;
        // Compare palette entries independently of the six-bit effect stage.
        return screen.subarray(line * 256, (line + 1) * 256).map(c =>
            ((c >> 1) & 31) | ((c >> 2) & 992) | ((c >> 3) & 31744));
    };
    return { bus, put, reg, show, draw };
}

test("4bpp text scrolls across screen blocks with flipped tiles, palette banks and transparent pen zero", () => {
    const { show, reg, put, draw } = setup();
    show(0x100);
    reg(8, 0x5000);
    reg(0x10, 255);
    put(bg + 0x8000 + 62, 0x1400);
    put(bg + 0x8800, 0x0800);
    put(pal + 34, blue);
    put(bg, 1);
    put(bg + 28, 1);
    assert.deepEqual([...draw().slice(0, 3)], [blue, red, green]);
});

test("8bpp text uses the selected extended slot and separate 64 KiB map and character bases", () => {
    const { show, reg, put, draw } = setup();
    put(banks + 4, 0x80, 8);
    put(lcd + 0x80000 + 2 * 8192 + 3 * 512 + 2, blue);
    put(banks + 4, 0x84, 8);
    show(0x41000100);
    reg(8, 0x2080);
    put(bg, 0x3000);
    put(bg + 0x10000, 0x0001);
    assert.deepEqual([...draw().slice(0, 2)], [blue, green]);
});

test("affine BG3 interprets signed reference points, matrix steps and area overflow", () => {
    const { show, reg, put, draw } = setup();
    show(0x801);
    reg(0x0e, 0x1000);
    reg(0x38, -256, 32);
    reg(0x32, -256);
    put(bg + 0x8000, 1);
    put(bg + 0x800e, 0x0200);
    put(bg + 64, 1);
    put(bg + 128 + 14, 0x0200);
    assert.deepEqual([...draw().slice(0, 2)], [green, red]);
    reg(0x0e, 0x3000);
    assert.deepEqual([...draw(1).slice(0, 2)], [green, blue]);
    reg(0x38, 0, 32);
    reg(0x3c, 0, 32);
    assert.equal(draw(2)[0], red);
});

test("mode 2 affine BG2 and mode 3 extended BG3 use different map entry widths", () => {
    const { show, reg, put, draw } = setup();
    show(0x402);
    reg(0x0c, 0x1000);
    put(bg + 0x8000, 0x0100);
    put(bg + 64, 1);
    assert.equal(draw()[8], red);
    show(0x803);
    reg(0x0e, 0x1000);
    put(bg + 0x8002, 0x0401);
    put(bg + 64 + 14, 0x0200);
    assert.equal(draw(1)[8], blue);
});

test("mode 4 combines affine and extended backgrounds by priority, with alpha and index zero transparency", () => {
    const { show, reg, put, draw } = setup();
    show(0xc04);
    reg(0x0c, 0x1001);
    reg(0x0e, 0x0184);
    put(bg, 0x0101);
    put(bg + 0x4000, blue);
    put(bg + 0x4002, blue | 0x8000);
    assert.deepEqual([...draw().slice(0, 3)], [red, blue, green]);
    reg(0x0e, 0x0180);
    put(bg + 0x4000 + 128, 0x0002);
    assert.deepEqual([...draw(1).slice(0, 2)], [blue, green]);
});

test("mode 5 sub engine uses its own VRAM, palette and master brightness", () => {
    const { show, reg, put, draw } = setup(true);
    show(0x405);
    reg(0x0c, 0x80);
    put(pal + 1024, blue);
    put(pal + 1026, red);
    put(0x06200000, 1);
    assert.deepEqual([...draw().slice(0, 2)], [red, blue]);
    reg(0x6c, 0x401f);
    assert.equal(draw(1)[13], 0x7fff);
    reg(0x6c, 0x8010);
    assert.equal(draw(2)[5], 0);
});

test("mode 6 large BG2 spans four banks and ignores screen base", () => {
    const { show, reg, put, draw } = setup();
    put(banks, 0x99918981, 32);
    show(0x406);
    reg(0x0c, 0x1f00);
    reg(0x2c, 1023 << 8, 32);
    reg(0x28, 511 << 8, 32);
    put(bg + 0x7fffe, 0x0200);
    assert.deepEqual([...draw().slice(0, 2)], [blue, green]);
    reg(0x0c, 0x6000);
    put(bg + 510, 0x0100);
    assert.equal(draw(1)[0], red);
});

test("rectangular windows wrap, select layers before blending and gate effects", () => {
    const { show, reg, put, draw } = setup();
    show(0x2100);
    reg(8, 0x1000);
    put(bg, 0x11111111, 32);
    reg(0x40, 0xfe02);
    reg(0x44, 0x0008);
    reg(0x48, 1);
    reg(0x4a, 0x21);
    reg(0x50, 0x2041);
    reg(0x52, 0x0808);
    const row = draw();
    assert.equal(row[0], red);
    assert.equal(row[2], 15 | 15 << 5);
    assert.equal(row[254], red);
    reg(0x48, 0);
    reg(0x50, 0x81);
    reg(0x54, 16);
    put(bg + 4, 0x11111111, 32);
    assert.deepEqual([...draw(1).slice(0, 3)], [green, green, 0x7fff]);
});

test("mosaic repeats a source dot horizontally and vertically", () => {
    const { show, reg, put, draw } = setup();
    show(0x100);
    reg(8, 0x1040);
    reg(0x4c, 0x11);
    put(bg, 0x0201);
    const expected = [red, red, blue, blue];
    assert.deepEqual([...draw().slice(0, 4)], expected);
    assert.deepEqual([...draw(1).slice(0, 4)], expected);
    assert.equal(draw(2)[0], green);
});

test("OBJ wins an equal BG priority, ranks before OAM order and blends only with the next visible layer", () => {
    const { show, reg, put, draw } = setup();
    show(0x1110);
    reg(8, 0x1000);
    put(bg, 0x1111);
    put(obj, 0x1111);
    put(obj + 32, 0x0222);
    put(pal + 516, green);
    put(oam, 0);
    put(oam + 4, 0x400);
    put(oam + 8, 0x400);
    put(oam + 12, 1);
    reg(0x50, 0x0100);
    reg(0x52, 0x0808);
    assert.deepEqual([...draw().slice(0, 4)], [0x1ef, 0x1ef, 0x1ef, red]);
});

test("object windows clip BGs independently of visible sprites", () => {
    const { show, reg, put, draw } = setup();
    show(0x9100);
    reg(8, 0x1000);
    put(bg, 0x1111);
    put(obj, 0x1010);
    put(oam, 0x800);
    reg(0x4a, 0x0100);
    assert.deepEqual([...draw().slice(0, 4)], [green, red, green, red]);
});

test("bitmap OBJ alpha uses the OAM factor and skips pixels with bit 15 clear", () => {
    const { show, reg, put, draw } = setup();
    show(0x1040);
    put(oam, 0xc00);
    put(oam + 4, 0x7001);
    put(obj + 128, 0x001f801f, 32);
    reg(0x50, 0x2000);
    assert.deepEqual([...draw().slice(0, 2)], [0x1ef, green]);
});

test("affine OBJ applies a signed matrix and 1D tile boundary with an extended OBJ palette", () => {
    const { show, put, draw } = setup();
    put(banks + 5, 0x80, 8);
    put(lcd + 0x90000 + 512 + 2, red);
    put(banks + 5, 0x85, 8);
    show(0x80201010);
    put(oam, 0x2100);
    put(oam + 4, 0x1001);
    put(oam + 6, -256);
    put(oam + 30, 256);
    put(obj + 128 + 6, 0x0100);
    assert.deepEqual([...draw().slice(0, 3)], [green, red, green]);
});

test("forced blank, display off and power gates are local to the selected engine", () => {
    const { show, put, draw, bus } = setup();
    show(0x80);
    put(io + 0x1000, 1 << 16, 32);
    put(pal + 1024, blue);
    assert.equal(draw()[0], 0x7fff);
    show(0);
    put(io + 0x304, 3);
    assert.equal(draw(1)[0], green);
    assert.equal(bus.video.upper[256], 0x3ffff);
    put(io, 0, 32);
    assert.equal(draw(2)[0], 0x7fff);
});

test("six-bit components survive alpha blending and master brightness until the final LCD", () => {
    const { bus, show, reg, put, draw } = setup();
    show(0x100);
    reg(8, 0x1000);
    reg(0x50, 0x2041);
    reg(0x52, 0x0808);
    put(bg, 1);
    put(bg + 4, 1);
    draw();
    assert.equal(bus.video.lower[0], 31 | 31 << 6);
    reg(0x6c, 0x4008);
    draw(1);
    assert.equal(bus.video.lower[256], 47 | 47 << 6 | 31 << 12);
});

test("whole tile fetches preserve both words, flip order, transparent pen and next-line writes", () => {
    const { show, reg, put, draw } = setup();
    show(0x100);
    reg(8, 0x1080);
    put(bg + 0x8000, 0x400);
    put(bg, 0x01000201, 32);
    put(bg + 4, 0x02000102, 32);
    assert.deepEqual([...draw().slice(0, 8)], [blue, green, red, blue, red, green, blue, red]);
    put(bg + 8, 0x02020202, 32);
    put(bg + 12, 0x01010101, 32);
    put(pal + 2, blue);
    put(pal + 4, red);
    assert.deepEqual([...draw(1).slice(0, 8)], [blue, blue, blue, blue, red, red, red, red]);
});
