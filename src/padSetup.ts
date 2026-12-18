import { element, load, save } from "./dom.js";
import { selectPad, bind, ButtonTest, controls, labels, maskFor, preset, profileId, readInputs, restore,
    type Control, type Profile } from "./gamepads.js";

interface Settings {
    desired: string;
    profiles: Record<string, Profile>;
}

interface Device {
    id: string;
    pad: Gamepad;
    inputs: string[];
    profile: Profile;
}

function settings(): Settings {
    try {
        const data = JSON.parse(load("gamepads"));
        if (typeof data.desired === "string" && data.profiles && typeof data.profiles === "object" && !Array.isArray(data.profiles)) return data;
    } catch { /* No settings yet or invalid JSON. */ }
    return { desired: "", profiles: {} };
}

function text(node: Node, value: string) {
    if (node.textContent !== value) node.textContent = value;
}

export function setupGamepads(output: (mask: number) => void) {
    const dialog = element<HTMLDialogElement>("pad-dialog");
    const select = element<HTMLSelectElement>("pad-select");
    const layout = element<HTMLSelectElement>("pad-layout");
    const startTest = element<HTMLButtonElement>("pad-test");
    const reset = element<HTMLButtonElement>("pad-defaults");
    const grid = element("bindings");
    const results = element("test-results");
    const help = element("pad-help");
    const status = element("gamepad");
    const buttons = new Map<Control, HTMLButtonElement>();
    const blocked = new Set<string>();
    let current = settings();
    let draft: Settings;
    let selected = "";
    let prior = "";
    let active: Device | undefined;
    let capture: Control | undefined;
    let test: ButtonTest | undefined;
    let frame = 0;
    let optionsKey = "";
    let warning = "";

    function showTest(next?: ButtonTest) {
        test = next;
        capture = undefined;
        text(element("pad-heading"), test ? "Button test" : "Gamepad setup");
        element("pad-options").hidden = element("pad-actions").hidden = !!test;
        element("button-test").hidden = !test;
        if (test) {
            results.replaceChildren(...controls.map(name => {
                const cell = document.createElement("div");
                cell.append(labels[name], document.createElement("small"));
                return cell;
            }));
            element("test-cancel").focus();
        } else if (dialog.open) startTest.focus();
    }

    function displayTest(trial: ButtonTest, inputs: string[]) {
        trial.sample(inputs);
        const step = trial.results.length;
        controls.forEach((_, i) => {
            const cell = results.children[i];
            if (i === step) cell.setAttribute("aria-current", "step");
            else cell.removeAttribute("aria-current");
            text(cell.lastChild!, i < step ? trial.results[i] || "Skip" : i === step ? "Press" : "—");
        });
        element<HTMLButtonElement>("test-back").disabled = !step;
        element("test-skip").hidden = !trial.current;
        element("test-apply").hidden = !!trial.current || trial.waiting;
        if (trial.waiting) text(help, "Release the controls to continue.");
        else if (trial.current) text(help, (trial.warning || (step + 1) + " of " + controls.length) + " · Press " + labels[trial.current] + ".");
        else text(help, "Review the results. Skipped controls keep any unused assignments.");
    }

    function monitor(devices: Device[], selected: Device | undefined, message: string) {
        const pinned = draft.desired;
        const key = JSON.stringify([pinned, ...devices.map(d => [d.id, d.pad.index])]);
        if (key !== optionsKey) {
            optionsKey = key;
            select.replaceChildren(new Option("Automatic · first available", ""));
            for (const { pad, id } of devices) {
                select.add(new Option((pad.index + 1) + " · " + pad.id.split(" (")[0] + " · " + (pad.mapping || "raw"), id));
            }
            if (pinned && !devices.some(d => d.id === pinned)) select.add(new Option("Selected pad disconnected", pinned));
            select.value = pinned;
        }
        const last = active;
        active = selected;
        if (last?.id !== active?.id || last?.pad.index !== active?.pad.index) {
            capture = undefined;
            if (test) {
                showTest();
                warning = "Controller changed. The test ended without saving.";
            }
        }
        const inputs = active?.inputs ?? [];
        text(element("pad-name"), active?.pad.id || "No controller detected");
        text(element("pad-signal"), inputs.length ? inputs.map(c => (c[0] === "B" ? "Button " : "Axis ") +
            c.slice(1)).join(" + ") : active ? "Waiting for input" : "No input");
        startTest.disabled = reset.disabled = layout.disabled = !active;
        grid.hidden = !active || !!test;
        if (!active) {
            text(help, message || warning || "Connect a pad and press a button. Choose a controller to use it exclusively.");
            return;
        }
        if (test) return displayTest(test, inputs);
        const profile = active.profile;
        if (capture) {
            const pressed = inputs.filter(c => !last?.inputs.includes(c));
            if (pressed.length === 1) {
                bind(profile.map, capture, pressed[0]);
                profile.layout = "custom";
                capture = undefined;
            }
        }
        if (layout.value !== profile.layout) layout.value = profile.layout;
        text(help, capture ? "Press an input for " + labels[capture] + ". Choose the same slot to cancel." :
            warning || "Select a slot to remap it. Apply saves the layout in this browser.");
        for (const [name, button] of buttons) {
            const codes = profile.map[name];
            button.classList.toggle("held", codes.some(code => inputs.includes(code)));
            const listening = String(name === capture);
            if (button.getAttribute("aria-pressed") !== listening) button.setAttribute("aria-pressed", listening);
            text(button.lastChild!, name === capture ? "Press…" : codes.join(" / ") || "Assign");
        }
    }

    // Keep identical pads in distinct slots while connected.
    const connected = new Map<number, string>();
    function update() {
        cancelAnimationFrame(frame);
        let pads: Gamepad[] = [], message = "";
        try {
            if (!navigator.getGamepads) message = "Gamepads need a supported browser on localhost, HTTPS or a local file.";
            else pads = Array.from(navigator.getGamepads()).filter((p): p is Gamepad => !!p?.connected);
        } catch { message = "The browser has blocked gamepad access."; }

        for (const index of connected.keys()) {
            if (!pads.some(p => p.index === index)) {
                blocked.delete(connected.get(index)!);
                connected.delete(index);
            }
        }
        const config = dialog.open ? draft : current;
        const devices = pads.map(pad => {
            const prefix = profileId(pad) + "|";
            let id = connected.get(pad.index);
            if (!id?.startsWith(prefix)) {
                let slot = 1;
                while ([...connected.values()].includes(prefix + slot)) slot++;
                id = prefix + slot;
                connected.set(pad.index, id);
                current.profiles[id] = restore(pad, current.profiles[id]);
                if (dialog.open) draft.profiles[id] = restore(pad, draft.profiles[id]);
            }
            const profile = config.profiles[id];
            return { pad, id, inputs: readInputs(pad), profile };
        });
        selected = selectPad(devices.map(d => d.id), config.desired, selected);
        const device = devices.find(d => d.id === selected);
        text(status, device ? device.pad.id.split(" (")[0] :
            message ? "Unavailable" : config.desired ? "Disconnected" : "Not connected");
        if (dialog.open) monitor(devices, device, message);
        const paused = document.hidden || !document.hasFocus() || !!document.querySelector("dialog[open]");
        let mask = 0;
        for (const d of devices) {
            const held = maskFor(d.profile.map, d.inputs);
            if (!held) blocked.delete(d.id);
            else if (paused) blocked.add(d.id);
            if (d === device && !paused && !blocked.has(d.id)) mask = held;
        }
        output(mask);
        if ((pads.length || dialog.open) && document.hasFocus() && !document.hidden) frame = requestAnimationFrame(update);
    }

    for (const name of controls) {
        const button = document.createElement("button");
        button.dataset.bind = name;
        button.append(labels[name], document.createElement("small"));
        button.onclick = () => { capture = capture === name ? undefined : name; update(); };
        buttons.set(name, button);
        grid.append(button);
    }
    element("pad-setup").onclick = () => {
        draft = structuredClone(current);
        prior = selected;
        warning = "";
        optionsKey = "";
        dialog.showModal();
        update();
    };
    select.onchange = () => {
        draft.desired = select.value;
        warning = "";
        update();
    };
    function useDefault(labels: boolean) {
        if (!active) return;
        draft.profiles[active.id] = preset(active.pad, labels ? "labels" : "position");
        capture = undefined;
        warning = "";
        update();
    }
    layout.onchange = () => useDefault(layout.value === "labels");
    reset.onclick = () => useDefault(false);
    startTest.onclick = () => {
        if (!active) return;
        showTest(new ButtonTest(active.inputs));
        update();
    };
    element("test-back").onclick = () => {
        if (!test) return;
        test.results.pop();
        test.warning = "";
        test.waiting = true;
        update();
    };
    element("test-skip").onclick = () => {
        if (!test?.current) return;
        test.results.push("");
        test.warning = "";
        test.waiting = true;
        update();
    };
    element("test-cancel").onclick = () => { showTest(); update(); };
    element("test-apply").onclick = () => {
        if (!test || !active) return;
        draft.profiles[active.id] = { layout: "custom", map: test.mapping(active.profile.map) };
        showTest();
        update();
    };
    element("pad-cancel").onclick = () => dialog.close();
    element("pad-apply").onclick = () => {
        current = draft;
        prior = selected;
        save("gamepads", JSON.stringify(current));
        dialog.close();
    };
    dialog.onclose = () => {
        if (dialog.open) return;
        showTest();
        active = undefined;
        selected = prior;
        update();
    };
    element("help").addEventListener("close", update);
    window.addEventListener("blur", () => {
        if (test) showTest();
        capture = undefined;
        cancelAnimationFrame(frame);
        if (selected) blocked.add(selected);
        output(0);
    });
    for (const type of ["focus", "gamepadconnected", "gamepaddisconnected"]) window.addEventListener(type, update);
    document.addEventListener("visibilitychange", update);
    update();
}
