import assert from "node:assert/strict";
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { frameTicks } from "../dist/video.js";
import { relayCard } from "../tests/relay.mjs";

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    frames: { type: "string", default: "120" }, skip: { type: "string", default: "0" },
    html: { type: "string", default: "dist/ts-NDS.html" }
} });
const frames = Number(values.frames), skip = Number(values.skip);
assert.ok(Number.isSafeInteger(frames) && frames >= 2 && Number.isSafeInteger(skip) && skip >= 0);
const browser = await chromium.launch({ channel: "chrome" });

async function measure(path) {
    // Each card gets a separate offline profile, fresh save and cold worker.
    const page = await browser.newPage({ offline: true });
    await page.addInitScript(() => {
        const start = AudioBufferSourceNode.prototype.start;
        let end = 0;
        window.sample = { time: [], blocks: 0, gaps: 0, skip: true };
        AudioBufferSourceNode.prototype.start = function (at) {
            if (!sample.skip) {
                if (end && at - end > 0.0001) sample.gaps++;
                sample.blocks++;
            }
            end = at + this.buffer.duration;
            return start.call(this, at);
        };
    });
    await page.goto(pathToFileURL(values.html).href);
    const header = Buffer.alloc(32);
    let input;
    if (path) {
        const file = await open(path);
        try { await file.read(header, 0, header.length, 0); }
        finally { await file.close(); }
        input = resolve(path);
    } else {
        const buffer = Buffer.from(relayCard());
        buffer.copy(header, 0, 0, header.length);
        input = { name: "relay.nds", mimeType: "application/octet-stream", buffer };
    }
    await page.click("#top");
    await page.evaluate(({ frames, skip, frameTicks }) => {
        const info = document.getElementById("rom-info");
        sample.skip = skip > 0;
        const observer = new MutationObserver(() => {
            const frame = Number(info.dataset.tick) / frameTicks;
            if (frame === skip) sample.skip = false;
            if (frame <= skip) return;
            if (frame !== skip + sample.time.length + 1) throw new Error("Unexpected frame number " + frame);
            sample.time.push(performance.now());
            if (sample.time.length === frames) {
                observer.disconnect();
                document.getElementById("pause-btn").click();
            }
        });
        observer.observe(info, { attributes: true, attributeFilter: ["data-tick"] });
        sample.start = performance.now();
    }, { frames, skip, frameTicks });
    await page.setInputFiles("#rom-file", input);
    await page.waitForFunction(n => sample.time.length === n || !document.getElementById("error").hidden,
        frames, { timeout: 120000 + (frames + skip) * 300 });
    const { time, start, blocks, gaps } = await page.evaluate(() => sample);
    assert.equal(time.length, frames, await page.textContent("#error"));
    const intervals = time.slice(1).map((t, i) => t - time[i]).sort((a, b) => a - b);
    const quantile = p => +intervals[Math.ceil(intervals.length * p) - 1].toFixed(2);
    console.log(JSON.stringify({ code: header.toString("ascii", 12, 16), revision: header[30], skip, frames,
        firstMeasuredMs: Math.round(time[0] - start), fps: +((frames - 1) * 1000 / (time.at(-1) - time[0])).toFixed(2),
        medianMs: quantile(0.5), p95Ms: quantile(0.95), blocks, gaps }));
    await page.close();
}

try {
    console.log("Chrome", browser.version(), "· offline · neutral input");
    for (const path of positionals.length ? positionals : [undefined]) await measure(path);
} finally {
    await browser.close();
}
