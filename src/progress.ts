import { element } from "./dom.js";
import type { GameSaves } from "./storage.js";

export type Operation = { kind: "save" | "load"; slot: number } | { kind: "reset" } |
    { kind: "import"; file: File } | { kind: "export" };

export function download(bytes: Uint8Array, name: string) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([bytes.slice()]));
    link.download = name + ".sav";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function setupProgress(run: (operation: Operation) => void) {
    const slots = element<HTMLSelectElement>("save-slot");
    const save = element<HTMLButtonElement>("save-state");
    const load = element<HTMLButtonElement>("load-state");
    const upload = element<HTMLButtonElement>("import-save");
    const exportSave = element<HTMLButtonElement>("export-save");
    const picker = element<HTMLInputElement>("save-file");
    const warning = element("save-warning");
    const note = element("save-notice");
    let current: GameSaves | undefined, timer = 0;
    slots.replaceChildren();
    for (let n = 1; n <= 10; n++) slots.add(new Option("", String(n % 10)));

    function notice(text = "") {
        clearTimeout(timer);
        note.textContent = text;
        note.hidden = !text;
        if (text) timer = window.setTimeout(() => notice(), 3200);
    }

    function refresh(saves: GameSaves | undefined, busy: boolean, failed: boolean) {
        if (saves !== current) {
            current = saves;
            slots.value = "1";
            notice();
        }
        for (const option of slots.options) {
            const n = Number(option.value);
            option.text = (n ? "Slot " + n : "Quick") + (saves?.slots.has(n) ? " •" : "");
        }
        slots.disabled = !saves || busy;
        save.disabled = slots.disabled || failed;
        load.disabled = slots.disabled || !saves?.slots.has(Number(slots.value));
        upload.disabled = slots.disabled || !saves?.canImport;
        exportSave.disabled = slots.disabled || !saves?.raw.length;
        const size = saves?.raw.length;
        element("save-type").textContent = size ? (size < 1024 ? size + " B" : size / 1024 + " KiB") : "Cartridge";
        warning.textContent = saves?.warning || (saves && !size ? "Unknown save device. Import a supported raw .sav to set its size." : "");
        warning.hidden = !warning.textContent;
    }

    slots.onchange = () => { load.disabled = !current?.slots.has(Number(slots.value)); };
    save.onclick = () => run({ kind: "save", slot: Number(slots.value) });
    load.onclick = () => run({ kind: "load", slot: Number(slots.value) });
    exportSave.onclick = () => run({ kind: "export" });
    upload.onclick = () => picker.click();
    picker.onchange = () => {
        const file = picker.files?.[0];
        picker.value = "";
        if (file && !upload.disabled) run({ kind: "import", file });
    };
    window.addEventListener("keydown", event => {
        if (!current || event.ctrlKey || event.metaKey || event.altKey || document.querySelector("dialog[open]") ||
            (event.target instanceof HTMLElement && event.target.matches("input,select"))) return;
        const quick = event.code === "F5" || event.code === "F8";
        if (!quick && !/^Digit[1-9]$/.test(event.code)) return;
        event.preventDefault();
        if (event.repeat || slots.disabled) return;
        const write = quick ? event.code === "F5" : event.shiftKey;
        if (write && save.disabled) return;
        const slot = quick ? 0 : Number(event.code.slice(-1));
        slots.value = String(slot);
        run({ kind: write ? "save" : "load", slot });
    });
    return { refresh, notice };
}
