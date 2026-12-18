import { verifyProgress } from "./progressBrowser.mjs";
import { verifyAudio } from "./audioBrowser.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { relayCard, targets } from "./relay.mjs";
import { Session } from "../dist/session.js";
import { frameTicks } from "../dist/video.js";
import { fixture } from "./fixture.mjs";

const standby = "data:image/webp;base64," + await readFile("assets/standby.webp", "base64");
const browser = await chromium.launch({ channel: "chrome" });
const sizes = [[1440, 900], [1280, 720], [1024, 768], [768, 1024], [390, 844], [320, 640]];

async function verify(file) {
    const page = await browser.newPage({ offline: true, hasTouch: true });
    page.setDefaultTimeout(5000);
    const failures = [];
    page.on("pageerror", e => failures.push(e.message));
    page.on("request", r => {
        if (r.url().startsWith("http") || file.startsWith("dist/") && !r.isNavigationRequest() && !r.url().startsWith("blob:")) failures.push(r.url());
    });
    await page.addInitScript(() => {
        window.pads = [];
        if (window.testBlockedPad) return;
        Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => window.pads });
    });
    await page.goto(pathToFileURL(file).href);
    await page.evaluate(() => document.fonts.ready);
    const wait = (selector, text) => page.waitForFunction(([s, t]) =>
        document.querySelector(s)?.textContent.includes(t), [selector, text]);
    const held = async (...names) => {
        const sorted = names.sort().join();
        await page.waitForFunction(expected => [...document.querySelectorAll("[data-pad].held")]
            .map(node => node.dataset.pad).sort().join() === expected, sorted);
        assert.equal(await page.locator("kbd.held").count(), names.length);
    };
    const pad = async (index, buttons = [], axes = []) => {
        await page.evaluate(([i, b, a]) => {
            const p = window.pads[i];
            p.buttons.forEach((button, j) => button.pressed = b.includes(j));
            p.axes = p.axes.map((_, j) => a[j] ?? 0);
        }, [index, buttons, axes]);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const connect = (index, id, mapping = "standard") => page.evaluate(([i, name, mapping]) => {
        window.pads[i] = name ? {
            index: i, id: name, mapping, connected: true, axes: Array(8).fill(0),
            buttons: Array.from({length: 17}, () => ({ pressed: false }))
        } : null;
        window.dispatchEvent(new Event(name ? "gamepadconnected" : "gamepaddisconnected"));
    }, [index, id, mapping]);
    const drop = (name, data) => page.evaluate(([name, bytes]) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([new Uint8Array(bytes)], name));
        window.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, cancelable: true }));
    }, [name, Array.from(data)]);

    const canvas = id => page.locator(id).evaluate(el => el.toDataURL());
    const read = name => page.locator(".handheld").getAttribute("data-" + name);
    // Compare each screen with the checked-in WebP. Contributors can re-encode
    // it at any quality without changing the PNG master or updating a fixed hash.
    const expected = await page.evaluate(async url => {
        const image = new Image();
        image.src = url;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = 256;
        canvas.height = 192;
        const context = canvas.getContext("2d");
        const half = y => {
            context.clearRect(0, 0, 256, 192);
            context.drawImage(image, 0, y, 256, 192, 0, 0, 256, 192);
            return canvas.toDataURL();
        };
        return { size: [image.naturalWidth, image.naturalHeight], top: half(0), bottom: half(192) };
    }, standby);
    assert.deepEqual(expected.size, [256, 384]);
    const top = await canvas("#top"), lake = await canvas("#bottom");
    assert.ok(top === expected.top, "Upper LCD must match rows 0–191 of the standby WebP");
    assert.ok(lake === expected.bottom, "Touch LCD must match rows 192–383 of the standby WebP");
    const checkDivider = async () => {
        const finish = selector => page.locator(selector).evaluate(el => getComputedStyle(el).backgroundImage);
        const silver = await finish(".handheld");
        assert.notEqual(silver, "none");
        assert.equal(await finish(".glass"), silver);
    };
    await checkDivider();
    for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        const a = await page.locator("#top").boundingBox();
        const b = await page.locator("#bottom").boundingBox();
        assert.equal(a.width, b.width);
        assert.equal(a.height, b.height);
        assert.ok(Math.abs(a.width * .75 - a.height) < .1);
        const divider = b.y - a.y - a.height;
        assert.ok(divider > 0 && divider <= 6, `${width} thin screen divider`);
        const shoulder = await page.locator("[data-pad=l]").boundingBox();
        const dpad = await page.locator(".dpad").boundingBox();
        const actions = await page.locator(".actions").boundingBox();
        assert.ok(shoulder.y > b.y + b.height);
        assert.ok(shoulder.y + shoulder.height < Math.min(dpad.y, actions.y));
        assert.ok(Math.max(dpad.y + dpad.height, actions.y + actions.height) <= height);
        assert.ok(Math.abs(a.x - b.x) < .1);
        if (width === 1440) assert.ok(Math.abs(a.width - 384) < .1);
        const panel = await page.locator(".panel").boundingBox();
        assert.ok(width >= 1000 ? panel.x > b.x + b.width : panel.y > b.y + b.height);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        assert.ok(await page.evaluate(() => [...document.querySelectorAll("[data-pad]")].every(button => {
            const r = button.getBoundingClientRect();
            const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return hit?.closest("[data-pad]") === button;
        })), `${width} control hit areas`);
    }
    await page.setViewportSize({width: 1280, height: 800});
    for (const control of ["#pause-btn", "#reset-btn", "#save-state", "#load-state", "#clear"]) {
        assert.ok(await page.isDisabled(control));
    }
    await page.click("#theme-toggle");
    await page.click("[data-mode=lcd]");
    await page.click("#mute");
    await page.locator("#volume").evaluate(el => { el.value = "36"; el.dispatchEvent(new Event("input")); });
    await page.reload();
    assert.equal(await page.getAttribute("html", "data-theme"), "dark");
    await checkDivider();
    assert.equal(await page.getAttribute(".handheld", "data-display"), "lcd");
    assert.equal(await page.inputValue("#volume"), "36");
    assert.equal(await page.getAttribute("#mute", "aria-pressed"), "false");
    assert.equal(await canvas("#top"), top);
    assert.equal(await canvas("#bottom"), lake);
    await page.click("#sound-test");
    await page.waitForSelector("#sound-test:enabled");
    assert.equal(await page.isVisible("#error"), false);

    const card = relayCard();
    const tick = () => page.locator("#rom-info").evaluate(el => Number(el.dataset.tick));
    const after = value => page.waitForFunction(t => Number(document.getElementById("rom-info").dataset.tick) > t, value);
    const state = text => wait("#info-status", text);
    const load = buffer => page.setInputFiles("#rom-file", {
        name: "probe.NDS", mimeType: "application/octet-stream", buffer: Buffer.from(buffer)
    });
    await load(card);
    await state("Running");
    await after(frameTicks);
    assert.equal(await page.textContent("#info-title"), "STAR RELAY");
    assert.ok(await page.isHidden("#clear") && await page.isHidden("#prompt"));
    assert.ok(await page.isEnabled("#pause-btn") && await page.isEnabled("#reset-btn"));
    assert.ok(await page.isDisabled("#sound-test"));
    const session = new Session(card);
    const rest = { held: 0, closed: false };
    session.frame(rest);
    const check = async frame => {
        for (const [id, screen] of [["#top", frame.upper], ["#bottom", frame.lower]]) {
            const pixels = await page.locator(id).evaluate(el =>
                Array.from(el.getContext("2d").getImageData(0, 0, 256, 192).data));
            for (let i = 0; i < screen.length; i++) {
                for (let j = 0; j < 3; j++) {
                    const value = (screen[i] >>> (6 * j)) & 63;
                    assert.equal(pixels[i * 4 + j], (value << 2) | (value >> 4));
                }
                assert.equal(pixels[i * 4 + 3], 255);
            }
        }
    };
    await check(session.frame(rest));
    await page.keyboard.press("Enter");
    await after(await tick() + frameTicks * 3);
    session.frame({ ...rest, held: 8 });
    await check(session.frame(rest));
    const first = await canvas("#top");
    const glass = await page.locator("#bottom").boundingBox();
    const tap = ([x, y]) => page.mouse.click(glass.x + (x + .5) * glass.width / 256,
        glass.y + (y + .5) * glass.height / 192);
    await tap(targets[0]);
    await after(await tick() + frameTicks * 4);
    assert.notEqual(await canvas("#top"), first);
    session.frame({ ...rest, pen: { x: 158, y: 96 } });
    session.frame(rest);
    await check(session.frame(rest));
    await page.click("#pause-btn");
    await state("Paused");
    const stopped = await tick(), frozen = await canvas("#bottom");
    await tap(targets[1]);
    await page.waitForTimeout(80);
    assert.equal(await tick(), stopped);
    assert.equal(await canvas("#bottom"), frozen);
    assert.ok(await page.isEnabled("#sound-test"));

    // Fail at header, memory validation and guest execution, preserving the
    // paused session and its LCDs throughout. Never install a stale candidate.
    await drop("corrupt.nds", [3, 2, 1]);
    await wait("#error", "Incomplete");
    await drop("other.nds", fixture({unit: 3}));
    await wait("#error", "DSi-only");
    await drop("test.zip", []);
    await wait("#error", ".nds");
    await drop("misaligned.nds", fixture({arm9: 0x4001}));
    await wait("#error", "word-aligned");
    await drop("failed.nds", fixture({code9: [0xef420000]}));
    await wait("#error", "SWI");
    assert.equal(await page.textContent("#info-title"), "STAR RELAY");
    assert.equal(await tick(), stopped);
    assert.equal(await canvas("#bottom"), frozen);
    await page.click("#pause-btn");
    await after(stopped);
    await drop("failed.nds", fixture({code9: [0xef430000]}));
    await wait("#error", "0x43");
    await after(await tick());
    await page.click("#controls");
    await state("Paused");
    const modal = await tick();
    await page.waitForTimeout(80);
    assert.equal(await tick(), modal);
    await page.keyboard.press("Escape");
    await after(modal);
    await page.click("#pause-btn");
    await page.click("#reset-btn");
    await page.waitForFunction(t => Number(document.getElementById("rom-info").dataset.tick) === t, frameTicks);
    await state("Paused");
    await page.click("#pause-btn");
    await after(frameTicks);
    const reset = new Session(card, undefined, session.machine.bus.slot.backup.bytes);
    reset.frame(rest);
    await check(reset.frame(rest));
    const menu = await canvas("#bottom");
    await connect(0, "Test pad");
    await pad(0, [9]);
    await pad(0);
    await after(await tick() + 3 * frameTicks);
    assert.notEqual(await canvas("#bottom"), menu);
    await connect(0, null);
    // The first VBlank wakes ARM9. The next one raises a runtime error.
    const waitForBlank = [0xe3a00301, 0xe3a01001, 0xe5801210, 0xe3a01008, 0xe1c010b4, 0xef050000];
    await drop("late.nds", fixture({unit: 2, code9: [...waitForBlank, 0xef050000, 0xef440000], code7: [0xef060000]}));
    await wait("#metadata", "DS mode");
    await state("Stopped");
    await wait("#error", "0x44");
    assert.ok(await page.isDisabled("#pause-btn"));
    assert.ok(await page.isEnabled("#reset-btn"));
    await page.click("#eject");
    await wait("#info-title", "No game card");
    assert.equal(await canvas("#top"), top);
    assert.equal(await canvas("#bottom"), lake);
    assert.equal(await page.isVisible("#error"), false);
    await page.evaluate(() => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([new Uint8Array(5)], "cancel.nds"));
        window.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, cancelable: true }));
        document.getElementById("eject").click();
    });
    await page.waitForTimeout(60);
    assert.ok(await page.isHidden("#error"));
    assert.equal(await page.textContent("#info-title"), "No game card");

    const rect = await page.locator("#bottom").boundingBox();
    await page.mouse.move(rect.x + 4, rect.y + 4);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width + 5, rect.y + rect.height + 6);
    await wait("#coords", "255 · Y 191");
    assert.equal(await read("extkeyin"), "3f");
    await page.mouse.up();
    assert.equal(await read("extkeyin"), "7f");
    assert.notEqual(await canvas("#bottom"), lake);
    assert.equal(await canvas("#top"), top);
    await page.click("#clear");
    assert.equal(await canvas("#top"), top);
    assert.equal(await canvas("#bottom"), lake);
    await page.keyboard.down("a");
    await page.keyboard.down("s");
    await held("x", "y");
    assert.equal(await read("extkeyin"), "7c");
    assert.equal(await read("keyinput"), "3ff");
    await page.keyboard.up("s");
    await page.keyboard.up("a");
    for (const code of ["ArrowLeft", "z", "w", "Enter"]) await page.keyboard.down(code);
    assert.equal(await read("keyinput"), "2d5");
    await held("left", "b", "r", "start");
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await held();
    for (const code of ["ArrowLeft", "z", "w", "Enter"]) await page.keyboard.up(code);
    await page.keyboard.down("q");
    await page.click("#controls");
    await held();
    await page.keyboard.up("q");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#help", { state: "hidden" });

    const client = await page.context().newCDPSession(page);
    async function touch(selector, id, x = .5, y = .5) {
        const rect = await page.locator(selector).boundingBox();
        return { x: rect.x + rect.width * x, y: rect.y + rect.height * y, id };
    }
    const points = [await touch(".dpad", 1, .5, .15), await touch("[data-pad=b]", 2), await touch("[data-pad=l]", 3), await touch("#bottom", 4), await touch("#bottom", 5, .9, .1)];
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points });
    await held("up", "b", "l");
    assert.equal(await read("extkeyin"), "3f");
    assert.match(await page.textContent("#coords"), /X 12[78] · Y 9[56]/);
    points[0] = await touch(".dpad", 1, .79, .22);
    await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points });
    await held("up", "right", "b", "l");
    await client.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await held();
    await client.detach();
    assert.equal(await read("extkeyin"), "7f");

    await connect(0, "Xbox Wireless Controller");
    await connect(1, "8BitDo Pro 2", "");
    await pad(0, [0, 4, 9]);
    await held("b", "l", "start");
    await page.keyboard.down("z");
    await pad(0);
    await held("b");
    await page.keyboard.up("z");
    await held();
    await page.click("#pad-setup");
    await page.selectOption("#pad-layout", "labels");
    await page.click("#pad-cancel");
    await pad(0, [0]);
    await held("b");
    await pad(0);
    await page.click("#pad-setup");
    await page.selectOption("#pad-layout", "labels");
    await page.click("#pad-apply");
    await pad(0, [0]);
    await held("a");
    await pad(0);
    await page.click("#pad-setup");
    await page.selectOption("#pad-select", { index: 2 });
    await wait("#pad-name", "8BitDo");
    await page.click("[data-bind=a]");
    await pad(1, [7]);
    await wait("#pad-signal", "Button 7");
    await wait("[data-bind=a] small", "B7");
    await pad(1);
    await page.click("#pad-test");
    for (const button of [12, 13, 14, 15, 2, 3, 0, 1, 4, 5, 8, 9]) {
        await pad(1, [button]);
        await pad(1);
    }
    await page.click("#test-apply");
    await page.click("#pad-apply");
    await pad(1, [3], [0, 0, 0, 0, 0, 0, -1, 1]);
    await held("a", "left", "down");
    await connect(1, null);
    await held();
    await pad(0, [0]);
    await held();
    await connect(2, "8BitDo Pro 2", "");
    await pad(2, [2, 5]);
    await held("b", "r");
    await page.reload();
    await connect(0, "Xbox Wireless Controller");
    await pad(0, [0]);
    await held();
    await connect(1, "8BitDo Pro 2", "");
    await pad(1, [3]);
    await held("a");
    await pad(1);
    await page.click("#pad-setup");
    await page.click("#pad-defaults");
    await page.click("#pad-apply");
    await pad(1, [1]);
    await held("a");
    await pad(1);
    await held();
    // Restricted browsing contexts must keep keyboard and on-screen input available.
    await page.addInitScript(() => {
        window.testBlockedPad = true;
        Object.defineProperty(window, "localStorage", { get() { throw new Error("Storage blocked"); } });
        Object.defineProperty(navigator, "getGamepads", { value: undefined });
    });
    await page.reload();
    await wait("#gamepad", "Unavailable");
    await page.click("#theme-toggle");
    assert.ok(await page.isVisible("#storage-warning"));
    await page.click("#pad-setup");
    await wait("#pad-help", "HTTPS");
    assert.ok(await page.isDisabled("#pad-test"));
    await page.keyboard.press("Escape");
    await page.waitForSelector("#pad-dialog", { state: "hidden" });
    await page.keyboard.down("x");
    await held("a");
    await page.keyboard.up("x");
    await held();
    assert.deepEqual(failures, []);
    console.log(file, "passed offline layout, standby, native LCDs, playback, replacement, pause/reset/eject, inputs and controllers");
    await page.close();
}

try {
    console.log("Chrome", browser.version());
    for (const bundle of ["dist/app.js", "dist/ts-NDS.html"]) {
        const output = await readFile(bundle, "utf8");
        assert.equal(output.split(standby).length - 1, 1, bundle + " must embed the original WebP once");
    }
    for (const file of ["index.html", "dist/ts-NDS.html"]) await verify(file);
    await verifyProgress(browser, "dist/ts-NDS.html");
    await verifyAudio(browser, "index.html", 44100);
    await verifyAudio(browser, "dist/ts-NDS.html", 48000);
    const portable = await readFile("dist/ts-NDS.html", "utf8");
    assert.equal(portable, await readFile("dist/app/index.html", "utf8"));
    assert.ok(portable.includes(await readFile("assets/press-start-2p-LICENSE.txt", "utf8")));
    assert.ok(portable.includes(await readFile("assets/press-start-2p.woff2", "base64")));
} finally {
    await browser.close();
}
