import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { relayCard } from "./relay.mjs";
import { frameTicks } from "../dist/video.js";

export async function verifyProgress(browser, file) {
    const card = relayCard();
    const contexts = [];
    const errors = [];
    const make = async (blocked = false) => {
        const context = await browser.newContext({ offline: true });
        contexts.push(context);
        const page = await context.newPage();
        page.on("pageerror", e => errors.push(e.message));
        page.setDefaultTimeout(8000);
        if (blocked) await page.addInitScript(() => {
            Object.defineProperty(window, "indexedDB", { get() { throw new Error("blocked"); } });
        });
        await page.goto(pathToFileURL(file).href);
        return page;
    };
    const load = async (page, data = card, name = "relay.nds") => {
        await page.setInputFiles("#rom-file", { name, mimeType: "application/octet-stream", buffer: Buffer.from(data) });
        await page.waitForSelector('[data-state="Running"]');
        await frames(page, 3);
    };
    async function frames(page, count) {
        const now = Number(await page.getAttribute("#rom-info", "data-tick"));
        await page.waitForFunction(target => Number(document.getElementById("rom-info").dataset.tick) >= target,
            now + count * frameTicks);
    }
    const capture = page => page.locator("#top").evaluate(el => el.toDataURL());
    const extract = async (page, action = () => page.click("#export-save")) => {
        const [download] = await Promise.all([page.waitForEvent("download"), action()]);
        const result = await readFile(await download.path());
        await page.waitForSelector("#export-save:enabled");
        return result;
    };
    const upload = (page, buffer) => page.setInputFiles("#save-file", {
        name: "relay.sav", mimeType: "application/octet-stream", buffer
    });
    const confirm = (page, accept) => page.once("dialog", dialog => accept ? dialog.accept() : dialog.dismiss());
    const notice = (page, word) => page.waitForFunction(w => {
        const node = document.getElementById("save-notice");
        return !node.hidden && node.textContent.includes(w);
    }, word);
    const a = await make();
    await load(a);
    assert.equal(await a.locator("#save-slot option").count(), 10);
    const title = await capture(a);
    const lower = await a.locator("#bottom").evaluate(el => el.toDataURL());
    await a.click("#pause-btn");
    await a.selectOption("#save-slot", "9");
    await a.click("#save-state");
    await notice(a, "Slot 9 saved");
    assert.ok(await a.isEnabled("#load-state"));
    await a.click("#pause-btn");
    // The lower screen changes on Start. The upper changes on scoring.
    await a.keyboard.down("Enter");
    await a.waitForFunction(before => document.querySelector("#bottom").toDataURL() !== before, lower);
    await a.keyboard.up("Enter");
    await a.keyboard.down("ArrowRight");
    await a.waitForFunction(before => document.querySelector("#top").toDataURL() !== before, title);
    await frames(a, 2);
    await a.keyboard.up("ArrowRight");
    const score = await extract(a);
    assert.equal(score.length, 8192);
    assert.equal(score[0], 1);
    assert.ok(score.subarray(1).every(v => v === 255));
    await a.keyboard.press("F5");
    await notice(a, "Quick state saved");
    await a.keyboard.press("9");
    await notice(a, "Slot 9 loaded");
    assert.match(await a.textContent("#save-warning"), /protected/);
    assert.equal(await capture(a), title);
    assert.equal((await extract(a))[0], 255);
    await a.keyboard.press("F8");
    await notice(a, "Quick state loaded");
    assert.deepEqual(await extract(a), score);
    await a.click("#eject");
    await a.waitForSelector("#eject", { state: "hidden" });
    await a.reload();
    await load(a, card, "renamed.nds");
    assert.notEqual(await capture(a), title, "best score visible after restart");
    const best = await capture(a);
    assert.deepEqual(await extract(a), score);
    await a.selectOption("#save-slot", "0");
    assert.ok(await a.isDisabled("#load-state"));
    await a.selectOption("#save-slot", "9");
    assert.ok(await a.isEnabled("#load-state"));
    await a.click("#load-state");
    await notice(a, "Slot 9 loaded");
    await a.click("#reset-btn");
    await a.waitForSelector('[data-state="Running"]');
    await frames(a, 3);
    assert.deepEqual(await extract(a), score, "reset returns to the protected save");
    // Same code, title, filename and valid header. A single data edit isolates both stores.
    const other = card.slice();
    other[0x6000] ^= 1;
    await load(a, other);
    await a.selectOption("#save-slot", "9");
    assert.ok(await a.isDisabled("#load-state"));
    const empty = await extract(a);
    assert.ok(empty.every(v => v === 255));

    const b = await make();
    await load(b);
    await upload(b, Buffer.alloc(512));
    await b.waitForSelector("#error");
    assert.match(await b.textContent("#error"), /8192/);
    confirm(b, false);
    await upload(b, score);
    assert.deepEqual(await extract(b), empty);
    confirm(b, true);
    const backup = await extract(b, () => upload(b, score));
    assert.deepEqual(backup, empty);
    await notice(b, "imported");
    await b.reload();
    await load(b);
    assert.deepEqual(await extract(b), score);
    assert.equal(await capture(b), best);
    // Abort after both writes are queued. Neither candidate nor backup can
    // replace the previously committed battery if the transaction fails.
    await b.evaluate(() => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (value, key) {
            const result = put.call(this, value, key);
            if (String(key).endsWith("/battery")) this.transaction.abort();
            return result;
        };
    });
    confirm(b, true);
    assert.deepEqual(await extract(b, () => upload(b, empty)), score);
    await b.waitForSelector("#error");
    await b.reload();
    await load(b);
    assert.deepEqual(await extract(b), score);
    // A stale tab cannot replace a save committed elsewhere since it booted.
    const newer = await b.context().newPage();
    newer.setDefaultTimeout(8000);
    newer.on("pageerror", e => errors.push(e.message));
    await newer.goto(pathToFileURL(file).href);
    await load(newer);
    confirm(newer, true);
    assert.deepEqual(await extract(newer, () => upload(newer, empty)), score);
    await notice(newer, "imported");
    confirm(b, true);
    await extract(b, () => upload(b, score));
    await b.waitForSelector("#error");
    assert.match(await b.textContent("#error"), /Import failed/);
    assert.deepEqual(await extract(b), score);
    await b.reload();
    await load(b);
    assert.deepEqual(await extract(b), empty);
    const c = await make(true);
    await load(c);
    assert.match(await c.textContent("#save-warning"), /Storage unavailable/);
    confirm(c, true);
    await extract(c, () => upload(c, score));
    await notice(c, "imported");
    await c.keyboard.press("F5");
    await notice(c, "Quick state saved");
    await c.keyboard.press("F8");
    await notice(c, "Quick state loaded");
    assert.deepEqual(await extract(c), score);
    await c.click("#eject");
    // Eject waits for the in-flight frame and pending save writes.
    await c.waitForSelector("#eject", { state: "hidden" });
    await load(c);
    assert.deepEqual(await extract(c), score);
    assert.deepEqual(errors, []);
    for (const context of contexts) await context.close();
    console.log(file, "cartridge round trip, cancellation, rollback, blocked storage, slots, quick state and isolation passed");
}
