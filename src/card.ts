// DS Cartridge Header, GBATEK. Preview only needs the first 512 bytes.
export const headerSize = 0x200;

export function crc16(data: Uint8Array) {
    let crc = 0xffff;
    for (const value of data) {
        crc ^= value;
        for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xa001 : 0);
    }
    return crc;
}

export function inspectCard(data: Uint8Array, fileSize: number) {
    if (data.length < headerSize || !Number.isSafeInteger(fileSize) || fileSize < headerSize) {
        throw new Error("Incomplete DS game card header.");
    }
    const view = new DataView(data.buffer, data.byteOffset, headerSize);
    const word = (offset: number) => view.getUint32(offset, true);
    const text = (start: number, end: number) =>
        String.fromCharCode(...data.subarray(start, end)).split("\0")[0].replace(/[^ -~]/g, "?").trim();
    const unit = data[0x12];
    if (unit === 3) throw new Error("This DSi-only card has no original DS mode.");
    if (unit !== 0 && unit !== 2) throw new Error("Unrecognized DS game card type.");
    if (crc16(data.subarray(0, 0x15e)) !== view.getUint16(0x15e, true)) {
        throw new Error("DS header checksum mismatch.");
    }

    // Check file ranges independently. Entry points and RAM mappings belong to the loader.
    function program(cpu: string, at: number) {
        const offset = word(at), size = word(at + 12);
        if (offset < headerSize || !size || size > fileSize - offset) {
            throw new Error(cpu + " program is empty or outside the file.");
        }
        return { offset, entry: word(at + 4), address: word(at + 8), size };
    }
    return {
        title: text(0, 12), code: text(12, 16), enhanced: unit === 2,
        arm9: program("ARM9", 0x20), arm7: program("ARM7", 0x30)
    };
}
