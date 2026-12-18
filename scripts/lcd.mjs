import { crc32, deflateSync } from "node:zlib";

// Encode the raw LCD pair at native size. No canvas, scaling, color correction or shell.
function chunk(name, data) {
    const result = Buffer.alloc(12 + data.length);
    result.writeUInt32BE(data.length);
    result.write(name, 4);
    data.copy(result, 8);
    result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
    return result;
}

export function image({ upper, lower }) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(256, 0);
    header.writeUInt32BE(384, 4);
    header[8] = 8;
    header[9] = 2;
    const rows = Buffer.alloc(384 * (1 + 256 * 3));
    let out = 0;
    for (const screen of [upper, lower]) {
        for (let i = 0; i < screen.length; i++) {
            if ((i & 255) === 0) out++; // unfiltered row
            for (let shift = 0; shift <= 12; shift += 6) {
                const channel = (screen[i] >>> shift) & 63;
                rows[out++] = (channel << 2) | (channel >> 4);
            }
        }
    }
    return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
        chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
