import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { headerSize, inspectCard } from "../dist/card.js";

const counts = { original: 0, enhanced: 0, failed: 0 };
async function inspect(path) {
    const file = await open(path, "r");
    try {
        const header = Buffer.alloc(headerSize);
        const { bytesRead } = await file.read(header, 0, headerSize, 0);
        const card = inspectCard(header.subarray(0, bytesRead), (await file.stat()).size);
        if (card.enhanced) counts.enhanced++;
        else counts.original++;
    } catch (error) {
        console.error(path, error.message);
        counts.failed++;
        process.exitCode = 1;
    } finally {
        await file.close();
    }
}

async function scan(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
        const name = join(path, entry.name);
        if (entry.isDirectory()) await scan(name);
        else if (entry.isFile() && /\.nds$/i.test(name)) await inspect(name);
    }
}

const path = process.argv[2] ?? "roms";
if ((await stat(path)).isDirectory()) await scan(path);
else await inspect(path);
console.log("DS headers only", counts);
