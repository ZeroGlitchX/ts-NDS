import { crc16 } from "../dist/card.js";

// Generated DS header and optional ARM words. No copyrighted logo, firmware or game data.
export function fixture({ unit = 0, arm9 = 0x4000, arm7 = 0x8000, code9, code7 } = {}) {
    const data = new Uint8Array(0x8100);
    data.set(new TextEncoder().encode("VALLEY LIGHTVNDE01"));
    const view = new DataView(data.buffer);
    data[0x12] = unit;
    for (const [at, offset, address, words] of [
        [0x20, arm9, 0x02000000, code9],
        [0x30, arm7, 0x03800000, code7]
    ]) {
        view.setUint32(at, offset, true);
        view.setUint32(at + 4, address, true);
        view.setUint32(at + 8, address, true);
        view.setUint32(at + 12, words ? 4 * words.length : 0x100, true);
        words?.forEach((word, i) => view.setUint32(offset + 4 * i, word, true));
    }
    view.setUint16(0x15e, crc16(data.subarray(0, 0x15e)), true);
    return data;
}
