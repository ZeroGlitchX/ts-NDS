// "Valley lights" — a continuous landscape split across the two native LCDs.
// Draw once on startup. The preview has no animation loop or game clock.
export function standby(top: HTMLCanvasElement, bottom: HTMLCanvasElement) {
    let state = 76;
    function random(n: number) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return Math.floor(state * n / 4294967296);
    }
    const scene = document.createElement("canvas");
    scene.width = top.width;
    scene.height = top.height + bottom.height;
    const ctx = scene.getContext("2d")!;
    function box(color: string, x: number, y: number, w = 1, h = 1) {
        ctx.fillStyle = color;
        ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
    }
    function gradient(y: number, height: number, ...colors: string[]) {
        const ramp = ctx.createLinearGradient(0, y, 0, y + height);
        colors.forEach((color, i) => ramp.addColorStop(i / (colors.length - 1), color));
        ctx.fillStyle = ramp;
        ctx.fillRect(0, y, 256, height);
    }
    function disk(color: string, x: number, y: number, r: number) {
        for (let j = -r; j <= r; j++) {
            const dx = Math.round(Math.sqrt(r * r - j * j));
            box(color, x - dx, y + j, 2 * dx + 1);
        }
    }
    function pines(x: number, y: number, h: number, color: string) {
        box(color, x, y - h, 1, h);
        for (let i = 2; i < h - 1; i++) {
            const w = Math.round((i % 6 + 2) * i * .029);
            box(color, x - w, y - h + i, w * 2 + 1);
        }
    }
    function ridge(y: number, depth: number, color: string, trees = 0) {
        const seed = random(60);
        for (let x = 0; x < 256; x++) {
            const wave = Math.sin(x / 15 + seed) * 3 + Math.sin(x / 6 + seed) * 1.5 + Math.sin(x / 2) + random(2);
            const edge = Math.abs(x - 136) / 130;
            const height = Math.round(y - edge * depth + wave);
            box(color, x, height, 1, 192);
            if (trees && x % 3 === 0) pines(x, height + 2, 2 + random(trees), color);
        }
    }
    const ink = "#101735", sun = "#fff2b3";
    gradient(0, 249, "#202e73", "#5655ad", "#cc76ab", "#ff876d", "#ffbd73", "#ffe394");
    for (let i = 0; i < 85; i++) {
        const x = random(256), y = random(81);
        box("#ffebcf", x, y);
        if (i % 12 === 0) {
            box("#fff2bf99", x - 1, y, 3);
            box("#fff2bf99", x, y - 1, 1, 3);
        }
    }
    for (let i = 0; i < 23; i++) box("#fff2d0", 172 + i * 2, 20 - i, i < 6 ? 3 : 1);
    disk("#ffe59c44", 166, 142, 40);
    disk(sun, 166, 142, 31);
    for (let i = 0; i < 31; i++) {
        const x = random(330) - 60, y = 47 + random(125);
        for (let j = 0; j < 6; j++) {
            const size = 5 + random(31);
            box(y < 90 ? "#ffabb180" : "#ffc881", x + random(28), y + random(6), size, 1 + random(3));
        }
        box("#ffe09ca3", x, y + 7, 20 + random(40));
    }
    for (const [x, y] of [[125, 72], [135, 75], [140, 67], [116, 65]]) {
        box("#47346c", x, y, 2); box("#47346c", x + 2, y + 1); box("#47346c", x + 3, y, 2);
    }
    ridge(170, 62, "#bd637c");
    ridge(181, 55, "#885282");
    ridge(194, 46, "#54427a");
    ridge(213, 47, "#303164", 7);
    ridge(229, 48, "#19244b", 13);
    for (let i = 0; i < 33; i++) {
        const x = random(256);
        if (x < 30 || x > 226) pines(x, 248, 36 + random(65), ink);
    }

    function balloon(x: number, y: number, r: number, colors: string[]) {
        const neck = Math.round(r * 1.38);
        for (let j = -r; j <= neck; j++) {
            const t = j / r;
            const w = Math.round(r * (t < .6 ? Math.sqrt(1 - t * t) : 1.28 - .8 * t));
            for (let i = -w; i <= w; i++) {
                const u = i / Math.max(w, 1);
                const stripe = t > .79 && t < .93 || t > 1.22 || t < -.89;
                const index = stripe ? 2 : Math.abs(u) < .24 || Math.abs(u) > .72 ? 0 : 1;
                box(colors[index + (u < -.53 ? 3 : 0)], x + i, y + j);
            }
        }
        const b = Math.ceil(r / 5);
        box(ink, x - b, y + neck, 1, b + 2); box(ink, x + b, y + neck, 1, b + 2);
        box("#633145", x - b, y + neck + b, b * 2 + 1, b + 1);
        box("#ffc276", x, y + neck + b, b);
    }
    balloon(214, 74, 9, ["#287497", "#8ae7d4", sun, "#343473", "#44a0b3", "#ffb259"]);
    balloon(102, 111, 6, ["#cb4360", sun, "#f9a36b", "#803261", "#ffa964", "#a85463"]);
    balloon(64, 57, 24, ["#ef4546", "#ffdf85", "#622951", "#9e2755", "#fd8b52", "#452245"]);

    // Lake coordinates start at the top of the touch screen.
    ctx.translate(0, top.height);
    ridge(54, 29, "#141d41", 9);
    for (let i = 0; i < 107; i++) box(i % 3 ? "#ff854c" : sun, random(256), 40 + random(13), 1 + random(2));
    // A dark shoreline and its rippled reflection frame the last light on the lake.
    box("#1b2547", 0, 53, 256, 4);
    gradient(57, 135, "#ffb175", "#e57080", "#84549a", "#353b78", "#141e47");
    for (let i = 0; i < 1300; i++) {
        const x = random(256), y = random(136), near = Math.abs(x - 166) < random(10 + y * .41);
        box(near ? y < 35 ? sun : "#ffb275" : i % 3 ? "#ffb9954d" : "#39287370",
            x, y + 57, random(6 + y / 20) + 1);
    }
    for (let i = 0; i < 90; i++) box("#ffe79a", 151 + random(24), 57 + random(44), 2 + random(10));
    for (const [x, y, size] of [[88, 94, 29], [127, 75, 11]]) {
        for (let h = 0; h < size; h++) {
            box(sun, x - 2, y - size + h, -Math.floor(h * .56));
            box("#ff7650", x + 1, y - size + h, Math.floor(h * .34));
        }
        box(ink, x, y - size - 2, 1, size + 5);
        for (let j = 0; j < size / 6; j++) box(ink, x - size * .75 + j, y + 2 + j, size * 1.24 - 2 * j);
        for (let j = 0; j < 19; j++) box("#ffb580aa", x - random(14), y + 8 + random(15), random(8) + 1);
    }
    for (let x = 0; x < 256; x++) {
        const edge = Math.abs(x - 128) / 128;
        const y = Math.round(186 - edge * edge * 101 + Math.sin(x / 8) * 4 + random(4));
        box("#152949", x, y, 1, 192);
        if (x % 4 === 0) pines(x, y, 6 + random(35 * edge), "#152949");
    }
    for (const [x, h] of [[4, 159], [21, 134], [39, 84], [61, 46], [224, 86], [237, 102], [251, 171]]) {
        pines(x, 193, h, ink);
    }
    for (let i = 0; i < 44; i++) box(i % 2 ? "#61cbdc" : "#ffce76", random(256), 136 + random(55));

    top.getContext("2d")!.drawImage(scene, 0, 0);
    bottom.getContext("2d")!.drawImage(scene, 0, -top.height);
}
