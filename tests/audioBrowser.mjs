import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { relayCard } from "./relay.mjs";
import { liveBuffers } from "../dist/audio.js";
import { sampleRate } from "../dist/sound.js";

export async function verifyAudio(browser, file, rate) {
    const page = await browser.newPage({offline: true});
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await page.addInitScript(rate => {
        const devices = new EventTarget();
        Object.defineProperty(navigator, "mediaDevices", {value: devices});
        const probe = window.probe = {
            devices, requests: 0, mode: "deny", peak: 0, blocks: [], active: new Set()
        };
        devices.getUserMedia = async constraints => {
            probe.requests++;
            if (!constraints.audio || constraints.video) throw new Error("Unexpected media request");
            if (probe.mode === "deny") throw new DOMException("Denied", "NotAllowedError");
            const destination = probe.audio.createMediaStreamDestination();
            const signal = probe.audio.createConstantSource();
            signal.offset.value = 0.25;
            signal.connect(destination);
            signal.start();
            probe.track = destination.stream.getAudioTracks()[0];
            probe.track.addEventListener("ended", () => signal.stop());
            if (probe.mode === "wait") await new Promise(resolve => probe.grant = resolve);
            return destination.stream;
        };
        window.AudioContext = class extends AudioContext {
            constructor() {
                super({sampleRate: rate});
                probe.audio = this;
            }
            createBufferSource() {
                const source = super.createBufferSource();
                const start = source.start.bind(source);
                const disconnect = source.disconnect.bind(source);
                source.start = time => {
                    const b = source.buffer;
                    const peak = i => Math.max(...b.getChannelData(i).map(Math.abs));
                    probe.blocks.push([b.length, b.sampleRate, peak(0), peak(1), time]);
                    probe.active.add(source);
                    probe.peak = Math.max(probe.peak, probe.active.size);
                    start(time);
                };
                source.disconnect = () => {
                    probe.active.delete(source);
                    disconnect();
                };
                return source;
            }
        };
    }, rate);
    await page.goto(pathToFileURL(file).href);
    const test = page.locator("#sound-test");
    const mic = page.locator("#mic-toggle");
    const idle = async () => {
        await page.waitForSelector("#sound-test:enabled");
        assert.equal(await page.evaluate(() => probe.active.size), 0);
    };
    assert.equal(await page.evaluate(() => probe.requests), 0);
    await test.click();
    await idle();
    const stats = await page.evaluate(() =>
        ({ blocks: probe.blocks, peak: probe.peak, rate: probe.audio.sampleRate }));
    assert.equal(stats.rate, rate);
    assert.equal(stats.blocks.length, 47);
    assert.ok(stats.peak > 0 && stats.peak <= 4);
    const duration = 512 / sampleRate;
    for (const [i, [size, hz,,, time]] of stats.blocks.entries()) {
        assert.equal(size, 512);
        assert.ok(Math.abs(hz - sampleRate) < .01);
        if (i) assert.ok(time >= stats.blocks[i - 1][4] + duration - .000001);
    }
    const early = stats.blocks[1], late = stats.blocks[21];
    assert.ok(early[2] > early[3] * 4 && late[3] > late[2] * 4);
    assert.equal(await page.evaluate(() => probe.requests), 0);

    // Suspend the actual audio clock and ensure that resuming it plays no backlog.
    await test.click();
    await page.waitForFunction(() => probe.active.size > 0);
    await page.evaluate(() => probe.audio.suspend());
    await idle();
    const count = await page.evaluate(() => probe.blocks.length);
    await page.evaluate(() => probe.audio.resume());
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => probe.blocks.length), count);
    await idle();
    await test.click();
    await page.waitForFunction(() => probe.active.size > 0);
    await page.evaluate(() => probe.devices.dispatchEvent(new Event("devicechange")));
    await idle();

    await mic.click();
    await page.waitForFunction(() => !document.querySelector("#error").hidden);
    assert.match(await page.textContent("#error"), /Microphone/);
    assert.equal(await mic.getAttribute("aria-pressed"), "false");
    await page.evaluate(() => { probe.mode = "wait"; });
    await mic.click();
    await page.waitForFunction(() => probe.grant);
    await mic.click();
    await page.evaluate(() => probe.grant());
    await page.waitForFunction(() => probe.track.readyState === "ended");
    await page.evaluate(() => { probe.mode = "allow"; });
    await mic.click();
    await page.waitForFunction(() => document.getElementById("mic-level").value > 0);
    assert.equal(await mic.getAttribute("aria-pressed"), "true");
    assert.equal(await page.evaluate(() => probe.active.size), 0);
    await test.click();
    await page.waitForFunction(() => probe.active.size > 0);
    await page.evaluate(() => {
        Object.defineProperty(document, "hidden", {configurable: true, value: true});
        document.dispatchEvent(new Event("visibilitychange"));
    });
    await idle();
    assert.equal(await mic.getAttribute("aria-pressed"), "false");
    assert.equal(await page.evaluate(() => probe.track.readyState), "ended");
    assert.equal(await page.evaluate(() => document.getElementById("mic-level").value), 0);
    await page.reload();
    assert.equal(await page.evaluate(() => probe.requests), 0);
    assert.equal(await mic.getAttribute("aria-pressed"), "false");
    // The guest drives the actual output queue. The first launch note pans
    // left, and a hit on the first star moves the next one to the right.
    await page.setInputFiles("#rom-file", {
        name: "relay.nds", mimeType: "application/octet-stream", buffer: Buffer.from(relayCard())
    });
    await page.waitForSelector('[data-state="Running"]');
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => probe.blocks.some(([, , l, r]) => l > 4 * r));
    const glass = await page.locator("#bottom").boundingBox();
    await page.mouse.click(glass.x + glass.width * 158 / 256, glass.y + glass.height / 2);
    await page.waitForFunction(() => probe.blocks.some(([, , l, r]) => r > 4 * l));
    await page.click("#pause-btn");
    await idle();
    const paused = await page.evaluate(() => probe.blocks.length);
    await page.waitForTimeout(80);
    assert.equal(await page.evaluate(() => probe.blocks.length), paused);
    await page.click("#pause-btn");
    await page.waitForFunction(n => probe.blocks.length > n, paused);
    await page.evaluate(() => { probe.mode = "allow"; });
    await mic.click();
    await page.waitForFunction(() => document.getElementById("mic-level").value > 0);
    await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { configurable: true, value: true });
        document.dispatchEvent(new Event("visibilitychange"));
    });
    await idle();
    assert.equal(await page.evaluate(() => probe.track.readyState), "ended");
    assert.equal(await page.getAttribute("#rom-info", "data-state"), "Paused");
    const hidden = await page.getAttribute("#rom-info", "data-tick");
    await page.waitForTimeout(100);
    assert.equal(await page.getAttribute("#rom-info", "data-tick"), hidden);
    await page.evaluate(() => {
        delete document.hidden;
        document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForFunction(() => probe.active.size > 0);
    await page.click("#eject");
    await idle();
    assert.equal(await mic.getAttribute("aria-pressed"), "false");
    assert.ok(await page.evaluate(() => probe.peak) <= liveBuffers);
    assert.deepEqual(errors, []);
    console.log(file, rate, "Hz ·", stats.blocks.length, "blocks · peak", stats.peak,
        "queued · guest panning, pause, device change, hide, eject and simulated mic passed");
    await page.close();
}
