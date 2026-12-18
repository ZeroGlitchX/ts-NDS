import { element } from "./dom.js";
import { stylusPixel, type Point } from "./inputState.js";

export function setupStylus(canvas: HTMLCanvasElement, sample: (point?: Point) => void, restore: () => void) {
    const ctx = canvas.getContext("2d")!;
    let inGame = false;
    const prompt = element("prompt");
    const readout = element("coords");
    const clear = element<HTMLButtonElement>("clear");
    let owner: number | undefined, last: Point | undefined;

    function ink(p: Point) {
        ctx.beginPath();
        ctx.moveTo((last ?? p).x + .5, (last ?? p).y + .5);
        ctx.lineTo(p.x + .5, p.y + .5);
        ctx.lineCap = "round";
        ctx.lineWidth = 3;
        ctx.strokeStyle = "#213b6a";
        ctx.stroke();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = "#cfffff";
        ctx.stroke();
    }

    function draw(event: PointerEvent) {
        const rect = canvas.getBoundingClientRect();
        const p = stylusPixel(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height);
        if (p.x === last?.x && p.y === last.y) return;
        if (!inGame) ink(p);
        last = p;
        sample(p);
        readout.textContent = `X ${p.x} · Y ${p.y}`;
    }

    function release() {
        if (owner === undefined) return;
        owner = last = undefined;
        sample();
    }

    canvas.onpointerdown = event => {
        if (owner !== undefined || event.button !== 0) return;
        event.preventDefault();
        canvas.focus({ preventScroll: true });
        owner = event.pointerId;
        canvas.setPointerCapture(owner);
        prompt.hidden = true;
        clear.disabled = inGame;
        draw(event);
    };
    canvas.onpointermove = event => {
        if (event.pointerId === owner) draw(event);
    };
    canvas.onpointerup = canvas.onpointercancel = canvas.onlostpointercapture = event => {
        if (event.pointerId === owner) release();
    };
    canvas.oncontextmenu = e => e.preventDefault();
    clear.onclick = () => {
        release();
        restore();
        readout.textContent = "Touch lower screen";
        canvas.focus({ preventScroll: true });
        clear.disabled = true;
        prompt.hidden = false;
    };
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", release);
    for (const dialog of document.querySelectorAll("dialog")) dialog.addEventListener("beforetoggle", release);

    return (active: boolean) => {
        release();
        inGame = active;
        prompt.hidden = clear.hidden = active;
        clear.disabled = true;
        readout.textContent = "Touch lower screen";
    };
}
