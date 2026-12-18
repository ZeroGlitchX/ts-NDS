import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { hex } from "../dist/bus.js";
import { timeline } from "../tests/timing.mjs";

const rows = timeline(), reference = process.argv[2];
if (reference === "--json") {
    console.log(JSON.stringify(rows, null, 2));
} else if (reference) {
    const expected = JSON.parse(await readFile(reference, "utf8"));
    if (!Array.isArray(expected)) throw new TypeError("Expected an array of timing events");
    for (let i = 0; i < Math.max(rows.length, expected.length); i++) {
        if (!isDeepStrictEqual(rows[i], expected[i])) {
            console.error("First difference at event", i + 1);
            console.error("Reference", expected[i]);
            console.error("Model", rows[i]);
            process.exitCode = 1;
            break;
        }
    }
    if (!process.exitCode) console.log(rows.length, "events matched", reference);
} else {
    console.log("DS model ticks · synthetic programs · equal ticks in execution order");
    for (const e of rows) {
        const master = "ARM" + e.cpu + (e.dma === null ? "" : " DMA" + e.dma);
        console.log(e.probe.padEnd(9), String(e.tick).padStart(3), master.padEnd(10),
            e.kind.padEnd(9), e.width, hex(e.address), e.until === null ? hex(e.value) : "until " + e.until);
    }
}
