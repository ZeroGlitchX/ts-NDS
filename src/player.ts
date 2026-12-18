import { element } from "./dom.js";
import { frameMs } from "./session.js";
import type { setupAudio } from "./audioControls.js";
import type { Point } from "./inputState.js";
import type { Actions, Output } from "./worker.js";
import { GameSaves } from "./storage.js";
import { setupProgress, download, type Operation } from "./progress.js";
import code from "./core.worker.txt";

// Only one call can be in flight per worker. Ejecting a candidate also
// releases callers waiting on a slow card read.
class Core {
    private reject?: (error: Error) => void;
    constructor(private readonly worker: Worker) {}

    call<K extends keyof Actions>(name: K, ...args: Parameters<Actions[K]>) {
        return new Promise<Awaited<ReturnType<Actions[K]>>>((resolve, reject) => {
            if (this.reject) throw new Error("Card is busy.");
            this.reject = reject;
            this.worker.onmessage = ({ data }) => {
                this.reject = undefined;
                if (data.error) reject(new Error(data.error));
                else resolve(data.result);
            };
            this.worker.onerror = event => {
                event.preventDefault();
                this.reject = undefined;
                reject(new Error(event.message || "Unable to start the emulator worker."));
            };
            this.worker.postMessage({ name, arg: args[0] });
        });
    }

    close() {
        this.worker.terminate();
        this.reject?.(new Error("Cancelled."));
    }
}

interface Card {
    core: Core;
    name: string;
    saves: GameSaves;
}

function lcd(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d")!;
    const image = ctx.createImageData(canvas.width, canvas.height);
    const data = image.data;
    const expand = (n: number) => (n << 2) | (n >> 4);
    return (screen: Uint32Array) => {
        for (let i = 0, j = 0; i < screen.length; i++) {
            const pixel = screen[i];
            data[j++] = expand(pixel & 63);
            data[j++] = expand((pixel >> 6) & 63);
            data[j++] = expand((pixel >> 12) & 63);
            data[j++] = 255;
        }
        ctx.putImageData(image, 0, 0);
    };
}

export function setupPlayer(top: HTMLCanvasElement, bottom: HTMLCanvasElement,
    audio: ReturnType<typeof setupAudio>, setGame: (active: boolean) => void, report: (message?: string) => void) {
    const picker = element<HTMLInputElement>("rom-file");
    const load = element<HTMLButtonElement>("load-rom");
    const pause = element<HTMLButtonElement>("pause-btn");
    const reset = element<HTMLButtonElement>("reset-btn");
    const eject = element<HTMLButtonElement>("eject");
    const title = element("info-title");
    const metadata = element("metadata");
    const empty = metadata.textContent;
    const info = element("rom-info");
    const status = element("info-status");
    const upper = lcd(top), lower = lcd(bottom);
    let url: string | undefined;
    let current: Card | undefined, candidate: Core | undefined;
    let working = false;
    let flight = Promise.resolve();
    const progress = setupProgress(operate);
    let running = false, paused = false, failed = false, busy = false;
    let timer = 0, due = 0, staleAudio = false;
    let held = 0, pressed = 0, pen: Point | undefined, tap: Point | undefined;

    function update() {
        const active = !!current && !working && !candidate && !paused && !failed && !document.hidden && !document.querySelector("dialog[open]");
        const state = failed ? "Stopped" : active ? "Running" : "Paused";
        status.textContent = candidate ? "Loading" : state;
        status.hidden = eject.hidden = !current && !candidate;
        info.dataset.state = status.textContent;
        pause.disabled = !current || failed || working;
        load.disabled = eject.disabled = working;
        reset.disabled = !current || working || !!candidate;
        progress.refresh(current?.saves, working || !!candidate, failed);
        pause.querySelector("span")!.textContent = paused ? "Resume" : "Pause";
        pause.querySelector("path")!.setAttribute("d", paused ? "M7 5l11 7-11 7Z" : "M8 5v14M16 5v14");
        if (active === running) return;
        running = active;
        if (!active && busy) staleAudio = true;
        pressed = 0;
        tap = undefined;
        audio.play(active);
        clearTimeout(timer);
        due = performance.now() + frameMs;
        if (active && !busy) timer = window.setTimeout(pump, frameMs);
    }

    // Pace requests by the guest clock. A worker finishing just after a
    // display refresh can start its next frame without waiting for another
    // refresh. Keep one frame in flight and discard accumulated wall lag.
    function pump() {
        if (!running || !current || busy) return;
        const time = performance.now();
        if (time < due) {
            timer = window.setTimeout(pump, Math.ceil(due - time));
            return;
        }
        // Let one cheap frame recover time lost to a heavy one. Never
        // accumulate a backlog across sustained slowdown or a long stall.
        due = Math.max(time, due + frameMs);
        busy = true;
        flight = step(current);
        pressed = 0;
        tap = undefined;
    }

    function cancelLoad() {
        candidate?.close();
        candidate = undefined;
    }

    function present(frame: Output) {
        upper(frame.upper);
        lower(frame.lower);
        info.dataset.tick = String(frame.tick);
        if (running && !staleAudio) audio.submit(frame.audio);
    }

    function changed(card: Card, frame: Output) {
        if (!frame.save) return;
        void card.saves.changed(frame.save).then(() => {
            if (current === card && card.saves.warning) progress.refresh(card.saves, working || !!candidate, failed);
        });
    }

    async function step(card: Card) {
        try {
            const frame = await card.core.call("frame", { held: held | pressed, pen: pen ?? tap,
                closed: false, microphone: audio.microphone });
            changed(card, frame);
            if (running) present(frame);
        } catch (cause) {
            failed = true;
            audio.stopMic();
            update();
            report((cause as Error).message);
        } finally {
            busy = staleAudio = false;
            if (running) pump();
        }
    }

    async function open(file: File) {
        if (working) return;
        cancelLoad();
        report();
        if (!/\.nds$/i.test(file.name)) {
            update();
            return report("Choose an uncompressed .nds file.");
        }
        audio.unlock();
        let core: Core | undefined, saves: GameSaves | undefined;
        try {
            url ??= URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
            core = candidate = new Core(new Worker(url));
            update();
            const { card, id, size } = await core.call("inspect", file);
            await flight;
            await current?.saves.settled();
            if (core !== candidate) return;
            saves = new GameSaves(id, size);
            await saves.open();
            if (core !== candidate) return;
            const frame = await core.call("boot", saves.raw);
            if (core !== candidate) return;
            current?.core.close();
            if (current) audio.stopMic();
            current?.saves.close();
            current = { core, name: card.code.replace(/[^A-Za-z0-9_-]/g, "") || id.slice(0, 12), saves };
            candidate = undefined;
            paused = failed = false;
            title.textContent = card.title || file.name;
            title.title = file.name;
            metadata.textContent = [card.code, card.enhanced ? "DS mode" : "DS",
                (file.size / 1048576).toLocaleString("en", { maximumFractionDigits: 2 }) + " MiB"].filter(Boolean).join(" · ");
            setGame(true);
            bottom.focus({ preventScroll: true });
            report();
            update();
            changed(current, frame);
            present(frame);
        } catch (cause) {
            if (candidate !== core) return;
            cancelLoad();
            update();
            report((cause as Error).message);
        } finally {
            if (saves !== current?.saves) saves?.close();
        }
    }

    async function operate(op: Operation) {
        if (!current || working || candidate) return;
        const card = current, { core, saves, name } = card;
        working = true;
        update();
        progress.notice();
        report();
        try {
            await flight;
            await saves.settled();
            let frame: Output | undefined;
            if (op.kind === "export") return download(saves.raw, name);
            if (op.kind === "import") {
                if (!/\.sav$/i.test(op.file.name) || !saves.validSize(op.file.size)) {
                    throw new Error("Choose a raw .sav file" + (saves.raw.length ?
                        " of exactly " + saves.raw.length + " bytes." : " with a supported size."));
                }
                const raw = new Uint8Array(await op.file.arrayBuffer());
                if (!confirm("Replace the cartridge save and restart? Raw .sav files cannot verify the game. The previous save will be backed up.")) return;
                const backup = saves.baseline;
                if (backup.length) download(backup, name + "-backup");
                await core.call("stage", raw);
                try { await saves.replace(raw); }
                catch (error) {
                    await core.call("commit", false);
                    throw error;
                }
                frame = await core.call("commit", true);
                progress.notice("Cartridge save imported.");
            } else if (op.kind === "reset") {
                frame = await core.call("boot", saves.baseline);
                saves.reset();
            } else {
                const label = op.slot ? "Slot " + op.slot : "Quick state";
                if (op.kind === "save") {
                    if (failed) return;
                    if (op.slot && saves.slots.has(op.slot) && !confirm("Overwrite " + label + "?")) return;
                    await saves.state(op.slot, await core.call("snapshot"));
                    progress.notice(label + " saved.");
                    return;
                }
                frame = await core.call("restore", await saves.state(op.slot));
                saves.protect(frame.save!);
                progress.notice(label + " loaded.");
            }
            if (frame) {
                if (op.kind !== "load") changed(card, frame);
                setGame(true);
                failed = false;
                present(frame);
            }
        } catch (cause) {
            report((cause as Error).message);
        } finally {
            working = false;
            update();
            bottom.focus({ preventScroll: true });
        }
    }

    load.onclick = () => picker.click();
    picker.onchange = () => {
        if (picker.files?.[0]) open(picker.files[0]);
        picker.value = "";
    };
    window.addEventListener("dragover", e => e.preventDefault());
    window.addEventListener("drop", event => {
        event.preventDefault();
        if (working || document.querySelector("dialog[open]")) return;
        const files = event.dataTransfer?.files;
        if (files?.length === 1) open(files[0]);
        else {
            cancelLoad();
            update();
            report("Drop one .nds file at a time.");
        }
    });
    pause.onclick = () => {
        paused = !paused;
        update();
        if (!paused) bottom.focus({ preventScroll: true });
    };
    reset.onclick = () => void operate({ kind: "reset" });
    eject.onclick = async () => {
        cancelLoad();
        working = true;
        update();
        await flight;
        await current?.saves.settled();
        current?.core.close();
        current?.saves.close();
        current = undefined;
        working = false;
        paused = failed = busy = false;
        audio.stopMic();
        update();
        title.textContent = "No game card";
        title.title = "";
        metadata.textContent = empty;
        delete info.dataset.tick;
        setGame(false);
        report();
        load.focus();
    };
    update();
    document.addEventListener("visibilitychange", update);
    for (const dialog of document.querySelectorAll("dialog")) {
        new MutationObserver(update).observe(dialog, { attributes: true, attributeFilter: ["open"] });
    }
    window.addEventListener("pagehide", () => {
        if (current) paused = true;
        update();
    });

    // Latch brief presses until the next guest input sample.
    return (keys: number, point?: Point) => {
        if (running) {
            pressed |= keys & ~held;
            if (point) tap = point;
        }
        held = keys;
        pen = point;
    };
}
