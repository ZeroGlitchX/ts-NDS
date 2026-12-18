import { keyInput, extKeyInput, stylusPixel } from "../dist/inputState.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { bits, controls, preset, selectPad, bind, readInputs, maskFor, restore, ButtonTest } from "../dist/gamepads.js";

function pad(id, mapping = "standard") {
    return { id, mapping, buttons: Array.from({length: 17}, () => ({pressed: false})), axes: Array(8).fill(0) };
}
for (const id of ["Xbox Wireless Controller", "8BitDo Pro 2"]) {
    test(id + " uses physical DS positions on standard mapping", () => {
        const {map} = preset(pad(id));
        const order = ["b","a","y","x","l","r","select","start","up","down","left","right"];
        [0,1,2,3,4,5,8,9,12,13,14,15].forEach((button, i) =>
            assert.equal(maskFor(map, ["B"+button]), bits[order[i]]));
    });
}
test("label preset follows Xbox lettering without changing shoulders", () => {
    const {map} = preset(pad("Xbox"), "labels");
    assert.equal(maskFor(map, ["B0", "B3", "B4"]), bits.a | bits.y | bits.l);
});
test("raw directions, dead zone and simultaneous inputs", () => {
    const p = pad("8BitDo", "");
    p.buttons[0].pressed = p.buttons[2].pressed = p.buttons[5].pressed = true;
    p.axes[0] = .35;
    p.axes[6] = -1;
    p.axes[7] = 1;
    assert.equal(maskFor(preset(p).map, readInputs(p)), bits.b | bits.y | bits.r | bits.left | bits.down);
    p.axes[6] = p.axes[7] = 0;
    assert.equal(maskFor(preset(p).map, readInputs(p)), bits.b | bits.y | bits.r);
});
test("key status is active low, with R below L and all ten keys usable", () => {
    assert.equal(keyInput(0), 0x3ff);
    assert.equal(keyInput(bits.a | bits.r | bits.left), 0x2de);
    assert.equal(keyInput(bits.b | bits.l | bits.start | bits.down), 0x175);
    assert.equal(keyInput(0xffff), 0);
});
test("single-console assignment is stable and waits for a pinned controller", () => {
    assert.equal(selectPad(["one", "two"], "", ""), "one");
    assert.equal(selectPad(["two", "one"], "", "one"), "one");
    assert.equal(selectPad(["two"], "one", "one"), "");
    assert.equal(selectPad(["two", "one"], "one", ""), "one");
    assert.equal(selectPad(["two"], "", "one"), "two");
});
test("manual remapping exchanges occupied inputs and rejects broken profiles", () => {
    const p = pad("Xbox");
    const {map} = preset(p);
    bind(map, "a", "B0");
    assert.equal(maskFor(map, ["B1"]), bits.b);
    assert.equal(restore(p, {layout:"custom", map}).layout, "custom");
    map.right = ["A12+"];
    assert.deepEqual(restore(p, {layout:"custom", map}), preset(p));
});
test("guided test waits for release and prevents duplicate assignments", () => {
    const t = new ButtonTest(["A2-"]);
    for (const inputs of [["B3"], [], ["A2-", "B3"], ["B3"], [], ["B3"]]) t.sample(inputs);
    assert.deepEqual(t.results, ["B3"]);
    assert.match(t.warning, /Up/);
    t.sample([]);
    t.sample(["B1","B2"]);
    assert.match(t.warning, /one control/);
    t.results = controls.map((_,i) => "B"+i);
    const mapping = t.mapping(preset(pad("USB")).map);
    assert.equal(maskFor(mapping, ["B1"]), bits.down);
    assert.equal(maskFor(mapping, t.results), 0xfff);
});
test("raw two-axis pad keeps its D-pad if a direction button is reassigned", () => {
    const p = pad("USB");
    p.axes = [0, 0];
    const { map } = preset(p);
    bind(map, "l", "B12");
    assert.equal(maskFor(map, ["A1-", "B12"]), bits.up | bits.l);
    assert.equal(maskFor(map, ["B4"]), bits.up);
});
test("guided test retains only unused bindings when skipping prompts", () => {
    const t = new ButtonTest([]);
    t.results = ["B1", "", "", "", "", "B6"];
    const map = t.mapping(preset(pad("USB")).map);
    assert.equal(maskFor(map, ["B1"]), bits.up);
    assert.equal(maskFor(map, ["B6"]), bits.a);
    assert.equal(maskFor(map, ["A0+"]), bits.right);
});
test("X, Y, pen and lid only affect the secondary sample", () => {
    const point = {x: 0, y: 0};
    assert.equal(keyInput(bits.x | bits.y), 0x3ff);
    assert.equal(extKeyInput(0, undefined, false), 0x7f);
    assert.equal(extKeyInput(bits.x | bits.b, undefined, false), 0x7e);
    assert.equal(extKeyInput(bits.y, point, false), 0x3d);
    assert.equal(extKeyInput(bits.y | bits.x, point, true), 0xbc);
});
test("stylus coordinates scale to the native screen and saturate on captured drags", () => {
    assert.deepEqual(stylusPixel(192,144,384,288), {x:128, y:96});
    assert.deepEqual(stylusPixel(-1,-2,193,144.75), {x:0, y:0});
    assert.deepEqual(stylusPixel(195,145,193,144.75), {x:255, y:191});
});
