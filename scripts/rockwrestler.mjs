// Optional external test card. Keep the ROM outside the source tree.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { bits } from "../dist/gamepads.js";
import { Session } from "../dist/session.js";

const card = await readFile(process.argv[2] ?? "roms/rockwrestler.nds");
const hash = data => createHash("sha256").update(data).digest("hex");
assert.equal(hash(card), "f905e16510b00500d432b62dbfafc33e9a7179187475981fe74d9e691a96069a",
    "This menu sequence expects the documented Rockwrestler build.");
const session = new Session(card);
function press(held, frames = 3) {
    let frame;
    for (let i = 0; i < frames; i++) frame = session.frame({ held: i ? 0 : held, closed: false });
    return frame.upper;
}

// Verify the selected menu row as well as the result. Otherwise a missed
// key could repeatedly run the same test and return the same OK screen.
function cursor(screen, row) {
    assert.equal(screen[(19 + row * 8) * 256 + 8], 0x14514, "unexpected cursor at row " + row);
    assert.equal(screen[255], 0xf80, "ARM7 ready light");
}

const groups = [["ARMv4", 1], ["ARMv5", 11], ["IPC", 3], ["Math", 5], ["Memory", 3]];
const ok = "78119a5224541c33345e87e2cdfb5bd5696fde8ca059e3dfb93b6c63f39a5733";
let menu = press(0, 5);
for (const [index, [group, count]] of groups.entries()) {
    if (index) menu = press(bits.down);
    cursor(menu, index);
    let submenu = press(bits.a);
    for (let i = 0; i < count; i++) {
        if (i) submenu = press(bits.down);
        cursor(submenu, i);
        assert.equal(hash(press(bits.a, 6)), ok, group + " test " + (i + 1));
        submenu = press(bits.b);
    }
    console.log(group, count, "passed");
    menu = press(bits.b);
}
