import { setupAudio } from "./audioControls.js";
import { element, load, save } from "./dom.js";
import { setupPlayer } from "./player.js";
import { setupInput } from "./input.js";
import { extKeyInput, keyInput, type Point } from "./inputState.js";
import { setupStylus } from "./stylus.js";
import standby from "../assets/standby.webp";

const consoleBody = document.querySelector<HTMLElement>(".handheld")!;
const top = element<HTMLCanvasElement>("top");
const bottom = element<HTMLCanvasElement>("bottom");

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
function report(message = "") {
    error.textContent = message;
    error.hidden = !message;
}

const art = new Image();
const labels = [top.ariaLabel, bottom.ariaLabel];
let ready = false, playing = false;
let keys = 0, pen: Point | undefined;

function restore() {
    if (!ready || playing) return;
    top.getContext("2d")!.drawImage(art, 0, 0);
    bottom.getContext("2d")!.drawImage(art, 0, -top.height);
}

const stylus = setupStylus(bottom, point => { pen = point; sample(); }, restore);
const send = setupPlayer(top, bottom, setupAudio(report), active => {
    playing = active;
    stylus(active);
    top.ariaLabel = active ? "Upper DS screen" : labels[0];
    bottom.ariaLabel = active ? "Lower DS touch screen" : labels[1];
    restore();
}, report);

function sample() {
    consoleBody.dataset.keyinput = keyInput(keys).toString(16);
    consoleBody.dataset.extkeyin = extKeyInput(keys, pen, false).toString(16);
    send(keys, pen);
}
sample();
setupInput(held => { keys = held; sample(); });

art.onload = () => {
    if (art.naturalWidth !== top.width || art.naturalHeight !== top.height + bottom.height) {
        report("Standby artwork must be 256 × 384 pixels.");
        return;
    }
    ready = true;
    restore();
};
art.onerror = () => report("Unable to load standby artwork.");
art.src = standby;

const help = element<HTMLDialogElement>("help");
element("key-guide").append(...Array.from(document.querySelectorAll(".keyboard dl > div"), row => row.cloneNode(true)));
element("controls").onclick = () => help.showModal();
