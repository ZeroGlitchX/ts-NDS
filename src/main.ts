import { element, load, save } from "./dom.js";
import { headerSize, inspectCard } from "./card.js";
import { setupInput } from "./input.js";
import { extKeyInput, keyInput, type Point } from "./inputState.js";
import { setupStylus } from "./stylus.js";
import standby from "../assets/standby.webp";

const consoleBody = document.querySelector<HTMLElement>(".handheld")!;
const bottom = element<HTMLCanvasElement>("bottom");

// Expose the input samples for the preview's register monitor, independent of rendering.
let keys = 0, pen: Point | undefined;
function sample() {
    consoleBody.dataset.keyinput = keyInput(keys).toString(16);
    consoleBody.dataset.extkeyin = extKeyInput(keys, pen, false).toString(16);
}
sample();
setupInput(held => { keys = held; sample(); });

// Embed the same WebP in both builds so file:// canvases permit pixel reads.
const art = new Image();
art.onload = () => {
    const top = element<HTMLCanvasElement>("top");
    if (art.naturalWidth !== top.width || art.naturalHeight !== top.height + bottom.height) {
        report("Standby artwork must be 256 × 384 pixels.");
        return;
    }
    top.getContext("2d")!.drawImage(art, 0, 0);
    bottom.getContext("2d")!.drawImage(art, 0, -top.height);
    // Capture the Clear button’s baseline only after the artwork loads.
    setupStylus(bottom, point => { pen = point; sample(); });
};
art.onerror = () => report("Unable to load standby artwork.");
art.src = standby;

const theme = element("theme-toggle");
function setTheme(dark: boolean) {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.querySelector('meta[name="theme-color"]')!.setAttribute("content", dark ? "#202128" : "#e7e8eb");
    theme.setAttribute("aria-pressed", String(dark));
    theme.title = dark ? "Switch to light mode" : "Switch to dark mode";
}
setTheme(load("theme") === "dark");
theme.onclick = () => {
    setTheme(document.documentElement.dataset.theme !== "dark");
    save("theme", document.documentElement.dataset.theme!);
};

const modes = document.querySelectorAll<HTMLButtonElement>("[data-mode]");
function setMode(mode: string) {
    consoleBody.setAttribute("data-display", mode);
    for (const button of modes) button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
}
for (const button of modes) {
    const mode = button.dataset.mode!;
    if (load("display") === mode) setMode(mode);
    button.onclick = () => { setMode(mode); save("display", mode); };
}

const error = element("error");
const volume = element<HTMLInputElement>("volume");
const mute = element("mute");
const soundTest = element<HTMLButtonElement>("sound-test");
let context: AudioContext | undefined, gain: GainNode | undefined;
let muted = load("mute") === "true";
volume.value = load("volume") || "50";
function audioControls() {
    if (gain) gain.gain.value = muted ? 0 : volume.valueAsNumber / 100;
    const level = volume.value + "%";
    volume.style.setProperty("--level", level);
    element("volume-level").textContent = level;
    mute.setAttribute("aria-pressed", String(muted));
    mute.title = mute.ariaLabel = muted ? "Unmute" : "Mute";
}
volume.oninput = () => {
    muted = false;
    save("mute", "false");
    save("volume", volume.value);
    audioControls();
};
mute.onclick = () => {
    muted = !muted;
    save("mute", String(muted));
    audioControls();
};
audioControls();

function report(message = "") {
    error.textContent = message;
    error.hidden = !message;
}

// Browser output check only. Game audio will come from the ARM7 sound hardware.
soundTest.onclick = async () => {
    soundTest.disabled = true;
    soundTest.textContent = "…";
    try {
        context ??= new AudioContext();
        const audio = context;
        await audio.resume();
        if (!gain) {
            gain = audio.createGain();
            gain.connect(audio.destination);
        }
        if (muted) mute.click();
        audioControls();
        const start = audio.currentTime;
        for (const [i, frequency] of [523.25, 659.25, 783.99].entries()) {
            const tone = audio.createOscillator(), envelope = audio.createGain();
            const pan = audio.createStereoPanner(), t = start + i * .15;
            tone.frequency.value = frequency;
            pan.pan.value = (i - 1) * .85;
            envelope.gain.setValueAtTime(0, t);
            envelope.gain.linearRampToValueAtTime(.23, t + .01);
            envelope.gain.exponentialRampToValueAtTime(.0001, t + .4);
            tone.connect(envelope).connect(pan).connect(gain);
            tone.start(t);
            tone.stop(t + .41);
        }
        await new Promise(resolve => setTimeout(resolve, 730));
    } catch {
        report("Sound test unavailable. Check audio permissions for this page.");
    } finally {
        soundTest.textContent = "Test";
        soundTest.disabled = false;
    }
};

const picker = element<HTMLInputElement>("rom-file");
const eject = element("eject");
const title = element("info-title");
const metadata = element("metadata");
const status = element("info-status");
let request = 0;

async function preview(file: File) {
    const id = ++request;
    try {
        if (!/\.nds$/i.test(file.name)) throw new Error("Choose an uncompressed .nds file.");
        const bytes = new Uint8Array(await file.slice(0, headerSize).arrayBuffer());
        if (request !== id) return;
        const card = inspectCard(bytes, file.size);
        title.textContent = card.title || file.name;
        title.title = file.name;
        metadata.textContent = [card.code, card.enhanced ? "DS mode" : "DS",
            (file.size / 1048576).toLocaleString("en", { maximumFractionDigits: 2 }) + " MiB"].filter(Boolean).join(" · ");
        status.hidden = eject.hidden = false;
        element("rom-info").dataset.state = "selected";
        bottom.focus({ preventScroll: true });
        report();
    } catch (cause) {
        if (id === request) report(cause instanceof Error ? cause.message : "Could not read this file.");
    }
}

element("load-rom").onclick = () => picker.click();
picker.onchange = () => {
    if (picker.files?.[0]) void preview(picker.files[0]);
    picker.value = "";
};
eject.onclick = () => {
    request++;
    title.textContent = "No game card";
    title.title = "";
    metadata.textContent = "Preview a local .nds file";
    status.hidden = eject.hidden = true;
    delete element("rom-info").dataset.state;
    report();
    element("load-rom").focus();
};
window.addEventListener("dragover", e => e.preventDefault());
window.addEventListener("drop", event => {
    event.preventDefault();
    if (document.querySelector("dialog[open]")) return;
    const files = event.dataTransfer?.files;
    if (files?.length === 1) void preview(files[0]);
    else { request++; report("Drop one .nds file at a time."); }
});

const help = element<HTMLDialogElement>("help");
element("key-guide").append(...Array.from(document.querySelectorAll(".keyboard dl > div"), row => row.cloneNode(true)));
element("controls").onclick = () => help.showModal();
