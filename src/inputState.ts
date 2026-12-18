// Host-side samples. The pen coordinates are LCD pixels, before SPI calibration.
export interface Point { x: number; y: number }

export function stylusPixel(x: number, y: number, width: number, height: number): Point {
    return {
        x: Math.min(255, Math.max(0, Math.floor(256 * x / width))),
        y: Math.min(191, Math.max(0, Math.floor(192 * y / height)))
    };
}

export function keyInput(held: number) {
    return ~held & 0x03ff;
}

// ARM7 EXTKEYIN. X, Y and pen are active low. The hinge reports one when closed.
export function extKeyInput(held: number, pen: Point | undefined, closed: boolean) {
    return 0x3c | (~(held >>> 10) & 3) | (pen ? 0 : 0x40) | (closed ? 0x80 : 0);
}
