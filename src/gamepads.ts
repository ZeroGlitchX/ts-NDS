// The low ten bits follow KEYINPUT. X and Y are packed above them on the host.
export const bits = {
    a: 1, b: 2, select: 4, start: 8, right: 16, left: 32, up: 64, down: 128, r: 256, l: 512, x: 1024, y: 2048
} as const;
export type Control = keyof typeof bits;
export const controls: Control[] = ["up", "down", "left", "right", "b", "a", "y", "x", "l", "r", "select", "start"];
export const labels = {
    up: "Up", down: "Down", left: "Left", right: "Right", a: "A", b: "B", x: "X", y: "Y",
    select: "Select", start: "Start", l: "L", r: "R"
};

export type Bindings = Record<Control, string[]>;
export interface Profile { layout: "position" | "labels" | "custom"; map: Bindings }
export interface Pad {
    id: string;
    mapping: string;
    buttons: ReadonlyArray<{ pressed: boolean }>;
    axes: readonly number[];
}

export function profileId(pad: Pad) {
    return [pad.id, pad.mapping, pad.buttons.length, pad.axes.length].join("|");
}

export function readInputs(pad: Pad): string[] {
    const inputs: string[] = [];
    pad.buttons.forEach((button, i) => { if (button.pressed) inputs.push("B" + i); });
    pad.axes.forEach((value, i) => {
        if (Math.abs(value) > 0.5 && Math.abs(value) <= 1) inputs.push("A" + i + (value < 0 ? "-" : "+"));
    });
    return inputs;
}

function available(pad: Pad, code: string) {
    if (/^B\d+$/.test(code)) return +code.slice(1) < pad.buttons.length;
    return /^A\d+[+-]$/.test(code) && +code.slice(1, -1) < pad.axes.length;
}

export function preset(pad: Pad, layout: "position" | "labels" = "position"): Profile {
    // Standard browser numbering follows physical positions, regardless of the printed legends.
    const face = layout === "position" ? ["B1", "B0", "B3", "B2"] : ["B0", "B1", "B2", "B3"];
    function direction(button: number, axis: number, sign: string) {
        const codes = ["B" + button, "A" + axis + sign];
        if (pad.mapping !== "standard" && pad.axes.length >= 8) codes.push("A" + (axis + 6) + sign);
        return codes;
    }
    const map: Bindings = {
        up: direction(12, 1, "-"), down: direction(13, 1, "+"),
        left: direction(14, 0, "-"), right: direction(15, 0, "+"),
        a: [face[0]], b: [face[1]], x: [face[2]], y: [face[3]],
        l: ["B4"], r: ["B5"], select: ["B8"], start: ["B9"]
    };
    for (const key of controls) map[key] = map[key].filter(code => available(pad, code));
    return { layout, map };
}

export function restore(pad: Pad, value?: Profile): Profile {
    if (value?.layout === "custom" && controls.every(key => Array.isArray(value.map?.[key]) &&
        value.map[key].every(code => typeof code === "string" && available(pad, code)))) return value;
    return preset(pad, value?.layout === "labels" ? "labels" : "position");
}

export function bind(map: Bindings, key: Control, code: string) {
    const other = controls.find(k => map[k].includes(code));
    if (other === key) return;
    if (other) {
        const remaining = map[other].filter(input => input !== code);
        map[other] = [...remaining, ...map[key]];
    }
    map[key] = [code];
}

export function maskFor(map: Bindings, inputs: string[]) {
    let mask = 0;
    for (const key of controls) {
        if (map[key].some(code => inputs.includes(code))) mask |= bits[key];
    }
    return mask;
}

// A pinned controller waits for reconnect. Automatic selection stays stable.
export function selectPad(ids: string[], pinned: string, previous: string) {
    if (pinned) return ids.includes(pinned) ? pinned : "";
    return ids.includes(previous) ? previous : ids[0] ?? "";
}

export class ButtonTest {
    results: string[] = [];
    waiting = true;
    warning = "";
    private readonly rest: string[];

    constructor(inputs: string[]) {
        // Unpressed analog triggers on some raw devices report minus one.
        this.rest = inputs.filter(code => /^A[2-5]-$/.test(code));
    }
    get current() { return controls[this.results.length]; }

    sample(inputs: string[]) {
        const active = inputs.filter(code => !this.rest.includes(code));
        if (!active.length) { this.waiting = false; return; }
        if (this.waiting || !this.current) return;
        this.waiting = true;
        const prior = this.results.indexOf(active[0]);
        if (active.length > 1) this.warning = "Press one control at a time.";
        else if (prior >= 0) this.warning = "Already assigned to " + labels[controls[prior]] + ".";
        else {
            this.warning = "";
            this.results.push(active[0]);
        }
    }

    mapping(original: Bindings): Bindings {
        const map = { ...original };
        // Keep a secondary directional input unless it has been reassigned.
        controls.forEach((key, i) => {
            const code = this.results[i];
            map[key] = code && !original[key].includes(code) ? [code] :
                original[key].filter(c => c === code || !this.results.includes(c));
        });
        return map;
    }
}
