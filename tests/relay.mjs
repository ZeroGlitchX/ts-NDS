import { crc16 } from "../dist/card.js";
import { fixture } from "./fixture.mjs";
import { code9, code7 } from "./relayCode.mjs";

// Star Relay is a self-contained generated NTR card. No host drawing or
// register patches after boot. The programs copy all of these assets themselves.
export const targets = [[158, 96], [54, 48], [203, 131], [115, 62], [41, 145], [219, 62], [142, 148], [86, 103]];
const rgb = (r, g, b) => 0x8000 | r | g << 5 | b << 10;
const ice = rgb(25, 31, 31), teal = rgb(7, 28, 28), gold = rgb(31, 26, 11), ink = rgb(2, 3, 9);
const font = {
    A: "699f99", B: "e9e99e", C: "788887", D: "e9999e", E: "f8e88f", F: "f8e888", G: "788b97",
    H: "99f999", I: "e4444e", L: "88888f", M: "9ff999", N: "9ddbb9", O: "699996", P: "e99e88",
    R: "e99ea9", S: "78611e", T: "f44444", U: "999996", V: "999966", W: "999ff9", Y: "996444"
};

function bitmap(view, offset, page) {
    function rect(x, y, w, h, color) {
        for (let j = y; j < y + h; j++) {
            for (let i = x; i < x + w; i++) view.setUint16(offset + (j * 256 + i) * 2, color, true);
        }
    }
    function text(message, top, scale, color) {
        let at = Math.floor((256 - (message.length * 5 - 1) * scale) / 2);
        for (const letter of message) {
            if (letter !== " ") for (const [y, row] of [...font[letter]].entries()) {
                for (let x = 0; x < 4; x++) {
                    if (parseInt(row, 16) & (8 >> x)) rect(at + x * scale, top + y * scale, scale, scale, color);
                }
            }
            at += scale * 5;
        }
    }
    for (let y = 0; y < 192; y++) {
        const tone = page ? 191 - y : y;
        rect(0, y, 256, 1, rgb(2 + (tone >> 5), 3 + (tone >> 6), 9 + (tone >> 4)));
    }
    for (let i = 1; i < 136; i++) {
        const x = 2 + (71 * i % 251), y = 2 + ((i * i * 17 + 31 * i) % 187);
        rect(x, y, 1, 1, i % 4 ? rgb(11, 13, 22) : ice);
        if (!(i % 17)) {
            rect(x - 2, y, 5, 1, teal);
            rect(x, y - 2, 1, 5, ice);
        }
    }
    if (page === 0) {
        // Ringed planet, thin atmosphere and two moons above the score lamps.
        for (let y = -28; y <= 28; y++) for (let x = -62; x <= 62; x++) {
            const d = x * x + y * y;
            const orbit = x * x + (y * 6 + x * 1.5) ** 2;
            let color = d <= 784 ? (x - y > 15 ? rgb(17, 8, 22) :
                [rgb(31, 15, 15), gold, rgb(29, 11, 15)][Math.floor((y + 32) / 8) % 3]) : 0;
            if (orbit < 3800 && orbit > 2400 && (!color || y + x * .25 > 0)) color = orbit < 3400 ? ice : teal;
            if (color) rect(x + 128, y + 47, 1, 1, color);
        }
        text("STAR RELAY", 93, 4, ink);
        text("STAR RELAY", 90, 4, ice);
        for (let i = 0; i < 8; i++) {
            rect(34 + 24 * i, 146, 20, 12, rgb(14, 16, 24));
            rect(36 + 24 * i, 148, 16, 8, ink);
        }
    } else if (page === 2) {
        for (let i = 16; i < 256; i += 16) {
            for (let j = 16; j < 192; j += 16) rect(i, j, 1, 1, rgb(8, 12, 18));
        }
        text("CATCH THE STARS", 8, 1, teal);
    } else {
        const won = page === 3;
        text(won ? "ALL LIT" : "LIGHT THE STARS", 39, won ? 4 : 3, gold);
        text(won ? "EIGHT STARS" : "TOUCH OR STEER", 80, 2, ice);
        rect(43, 118, 170, 38, ink);
        rect(43, 115, 170, 38, teal);
        text(won ? "START TO RETRY" : "TAP OR START", 128, 2, ink);
    }
}

export function relayCard(unit = 0) {
    const card = new Uint8Array(0x69000);
    const view = new DataView(card.buffer);
    card.set(fixture({ unit }));
    card.set(new TextEncoder().encode("STAR RELAY  ZRLE00"));
    card[0x1e] = 1; // Revision 1 saves the best score to EEPROM.
    const word = (at, n) => view.setUint32(at, n, true);
    word(0x2c, 0x60530);
    word(0x30, 0x68000);
    word(0x3c, code7.length * 4);
    code9.forEach((op, i) => word(0x4000 + i * 4, op));
    code7.forEach((op, i) => word(0x68000 + i * 4, op));
    for (let page = 0; page < 4; page++) bitmap(view, 0x4400 + page * 0x18000, page);
    // A hollow teal reticle and gold star, each in four 4bpp tiles.
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        const dx = Math.abs(2 * x - 15), dy = Math.abs(2 * y - 15);
        const at = 0x64400 + (x >> 3) * 32 + (y >> 3) * 64 + (y & 7) * 4 + ((x & 7) >> 1);
        const cursor = Math.max(dx, dy) >= 13 && Math.min(dx, dy) > 5 ? 1 : 0;
        const star = dx + dy <= 10 ? 2 : Math.max(dx, dy) + 2 * Math.min(dx, dy) <= 17 ? 3 : 0;
        card[at] |= cursor << (x % 2 * 4);
        card[at + 128] |= star << (x % 2 * 4);
    }
    [0, teal, ice, gold].forEach((color, i) => view.setUint16(0x64500 + i * 2, color, true));
    card.set(targets.flat(), 0x64520);
    view.setUint16(0x15e, crc16(card.subarray(0, 0x15e)), true);
    return card;
}
