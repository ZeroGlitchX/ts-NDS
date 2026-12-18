import assert from "node:assert/strict";
import { test } from "node:test";
import { Bus } from "../dist/bus.js";
import { Machine } from "../dist/machine.js";
import { Firmware } from "../dist/spi.js";
import { ticksPerSecond } from "../dist/rtc.js";
import { settings } from "./boot.mjs";
import { fixture } from "./fixture.mjs";

const spi = 0x040001c0, rtc = 0x04000138, key = 0x04000130;
const seven = { id: 7, tick: 0 }, nine = { id: 9, tick: 0 };
function packet(bus, device, bytes, rate = 0) {
    const cpu = { id: 7, tick: bus.testTick ?? 0 };
    const reply = bytes.map((value, i) => {
        const hold = i !== bytes.length - 1 ? 0x800 : 0;
        bus.write(cpu, spi, 16, 0x8000 | device << 8 | hold | rate);
        bus.write(cpu, spi + 2, 8, value);
        cpu.tick += 128 << rate;
        bus.advance(cpu.tick);
        return bus.read(cpu, spi + 2, 8);
    });
    bus.testTick = cpu.tick;
    return reply;
}

test("newest valid firmware calibration wins across counter wrap, with fallback on CRC failure", () => {
    const image = settings();
    const m = Machine.directBoot(fixture(), { firmware: image });
    image[0x3ff01] ^= 1;
    assert.equal(m.bus.read(seven, 0x027ffcda, 16), 220 + 17 * 12);
    assert.equal(new Firmware(image).y(0), 180);
    const fw = m.bus.peripherals.spi.firmware;
    assert.equal(fw.x(255), 430);
    assert.equal(fw.y(191), 3467);
    assert.deepEqual(packet(m.bus, 1, [3, 3, 0xff, 0x5a, 0, 0]).slice(-2), [0xa8, 1]);
    image[0x3fe01] ^= 1;
    assert.throws(() => new Firmware(image), /CRC/);
    assert.throws(() => new Firmware(image.subarray(0, 0x10000)), /256 or 512/);
    assert.throws(() => new Firmware(new Uint8Array(0x40000)), /settings address/);
});

test("SPI busy timing, per-byte IRQ and chip-select hold preserve an ADC sample after release", () => {
    const bus = new Bus();
    bus.peripherals.input({ held: 0, pen: { x: 100, y: 42 }, closed: false });
    bus.write(seven, spi, 16, 0xca01);
    bus.write(seven, spi + 2, 16, 0xd0);
    bus.advance(255);
    assert.equal(bus.read(seven, spi, 16) & 128, 128);
    assert.equal(bus.io[7].flags, 0);
    bus.write(seven, spi + 2, 8, 0x90);
    bus.advance(256);
    assert.equal(bus.io[7].flags, 1 << 23);
    assert.equal(bus.read(seven, spi, 16) & 128, 0);
    bus.testTick = 256;
    bus.peripherals.input({ held: 0, closed: false });
    const [hi, lo] = packet(bus, 2, [0, 0], 1);
    assert.equal((hi << 5) | (lo >>> 3), 1564);
    assert.deepEqual(packet(bus, 2, [0x90, 0, 0]), [0, 127, 248]);
    assert.equal(bus.io[9].flags, 0);
});

test("PENIRQ is an active-low EXTKEYIN line gated by the touch control byte", () => {
    const bus = new Bus();
    const pen = { x: 103, y: 67 };
    bus.peripherals.input({ held: 0xc00, pen, closed: false });
    pen.y = 14;
    assert.equal(bus.read(seven, key + 6, 16), 0x3c);
    const [, high, low] = packet(bus, 2, [0x91, 0, 0]);
    assert.equal(high << 5 | low >>> 3, 128 + 20 * 67);
    assert.equal(bus.read(seven, key + 6, 16), 0x7c);
    const [, hi, lo] = packet(bus, 2, [0xd8, 0, 0]);
    assert.equal(hi << 5 | lo >>> 3, (64 + 103 * 15) & 0xff0);
    assert.equal(bus.read(seven, key + 6, 16), 0x3c);
    assert.equal(bus.io[7].flags, 0);
    assert.throws(() => bus.peripherals.input({ held: 0, pen: {x: 256, y: 0}, closed: false }), /lower LCD/);
});

test("power registers, firmware chip select and unsupported flash operations stay isolated", () => {
    const bus = new Bus();
    packet(bus, 0, [0, 0x2d], 2);
    assert.equal(packet(bus, 0, [0x80, 0], 2)[1], 0x2d);
    packet(bus, 0, [1, 1]);
    assert.equal(packet(bus, 0, [0x81, 0])[1], 0);
    assert.deepEqual(packet(bus, 1, [0x9f, 0, 0, 0]), [0, 0x20, 0x40, 0x12]);
    assert.deepEqual(packet(bus, 1, [3, 0, 0, 0x20, 0, 0]).slice(-2), [0xc0, 0x7f]);
    assert.throws(() => packet(bus, 1, [0xfe]), /Unsupported firmware SPI command/);
    bus.write(seven, 0x04000304, 16, 3);
    assert.equal(bus.read(seven, 0x04000304, 16), 3);
    assert.equal(bus.read(nine, 0x04000304, 16), 0x203);
    const m = Machine.directBoot(fixture());
    packet(m.bus, 0, [0, 64]);
    assert.throws(() => m.step(), /shut down/);
});

test("active-low keys, per-CPU OR and AND requests, acknowledgement and hinge rising edge", () => {
    const m = Machine.directBoot(fixture()), b = m.bus;
    b.write(nine, key + 2, 16, 0x4003);
    b.write(seven, key + 2, 16, 0xc003);
    m.setInput({ held: 1, closed: true });
    assert.equal(b.io[9].flags, 4096);
    assert.equal(b.io[7].flags, 0);
    assert.equal(b.read(seven, key + 6, 16), 255);
    assert.equal(b.read(nine, key, 16), 1022);
    b.write(nine, 0x04000214, 32, 4096);
    m.setInput({ held: 3, closed: false });
    assert.equal(b.io[9].flags, 0);
    assert.equal(b.io[7].flags, (1 << 22) | 4096);
    m.setInput({ held: 0, closed: false });
    m.setInput({ held: 2, closed: false });
    assert.equal(b.io[9].flags, 4096);
    assert.equal(b.read(seven, key, 32), 0xc00303fd);
});

// Bit-bang the serial GPIO from the ARM7 side. Parameters use LSB-first order.
function rtcPacket(bus, command, params) {
    const send = pins => bus.write(seven, rtc, 16, pins);
    const byte = value => {
        for (let bit = 0; bit < 8; bit++) {
            const data = value >>> bit & 1;
            send(0x74 | data); send(0x76 | data);
        }
    };
    send(0x72); send(0x76);
    byte(command);
    const result = [];
    if (typeof params === "number") {
        for (let i = 0; i < params; i++) {
            let data = 0;
            for (let bit = 0; bit < 8; bit++) {
                send(0x64); send(0x66);
                data |= (bus.read(seven, rtc, 8) & 1) << bit;
            }
            result.push(data);
        }
    } else params.forEach(byte);
    send(0x72);
    return result;
}

test("serial clock rolls over leap day with BCD reads and accepts both command orders", () => {
    const { bus } = Machine.directBoot(fixture(), { rtcSeconds: Date.UTC(2024,1,28,23,59,59) / 1000 });
    assert.deepEqual(rtcPacket(bus, 0xa6, 7), [0x24, 2, 0x28, 3, 0x63, 0x59, 0x59]);
    bus.advance(ticksPerSecond);
    assert.deepEqual(rtcPacket(bus, 0x65, 7), [0x24, 2, 0x29, 4, 0, 0, 0]);
    rtcPacket(bus, 0x06, [0]);
    rtcPacket(bus, 0x66, [0x41, 0x23, 0x45]);
    assert.deepEqual(rtcPacket(bus, 0xe6, 3), [0x41, 0x23, 0x45]);
    rtcPacket(bus, 0x06, [2]);
    assert.deepEqual(rtcPacket(bus, 0xe6, 3), [0x53, 0x23, 0x45]);
});

test("RTC wakes a sleeping machine while LCD, timers and CPUs keep their phase", () => {
    const m = Machine.directBoot(fixture(), {rtcSeconds: Date.UTC(2024, 1, 1, 11, 59, 59) / 1000});
    const b = m.bus;
    b.write(seven, key + 4, 16, 0x8100);
    rtcPacket(b, 0x46, [4]); // alarm 1
    rtcPacket(b, 0x16, [0, 0xd2, 0x80]);
    b.write(seven, 0x04000210, 32, 128);
    b.write(nine, 0x04000100, 32, 0xc0fffe);
    b.write(seven, 0x04000301, 8, 0xc0);
    m.runTo(ticksPerSecond - 1);
    assert.equal(m.sleeping, true);
    assert.equal(b.video.line, 0);
    assert.equal(b.io[9].flags, 0);
    m.runTo(ticksPerSecond);
    assert.equal(m.sleeping, false);
    assert.equal(b.io[7].flags, 128);
    assert.deepEqual(rtcPacket(b, 0x86, 1), [18]);
    assert.deepEqual(rtcPacket(b, 0x86, 1), [2]);
    m.runTo(ticksPerSecond + 4);
    assert.equal(b.io[9].flags, 8);
    assert.throws(() => m.runTo(0), /timestamp/);
});

test("microphone ADC samples only AUX, latches at the SPI edge and follows amplifier gain and clipping", () => {
    const ticks = [];
    let input = -0.25;
    const bus = new Bus(undefined, { microphone: tick => { ticks.push(tick); return input; } });
    const adc = (command = 0xe4) => {
        const [, hi, lo] = packet(bus, 2, [command, 0, 0]);
        return (hi << 5) | (lo >>> 3);
    };
    assert.equal(adc(), 1536);
    assert.deepEqual(ticks, [128]);
    packet(bus, 0, [3, 2]);
    assert.equal(adc(), 0);
    input = 0.5;
    assert.equal(adc(), 4095);
    assert.equal(adc(0xec), 4080);
    packet(bus, 0, [2, 0]);
    assert.equal(adc(), 2048);
    adc(0x90);
    assert.equal(ticks.length, 4);
    assert.deepEqual(packet(new Bus(), 2, [0xe4, 0, 0]), [0, 64, 0]);
});

test("ARM7 wireless startup latches are gated by power and cannot dispatch packets", () => {
    const bus = new Bus();
    const tx = 0x048080ae;
    bus.write(seven, tx, 16, 15);
    bus.write(seven, 0x04000304, 16, 3);
    assert.equal(bus.read(seven, tx + 2, 16), 16);
    bus.write(seven, 0x04000204, 32, 0xffff0037);
    assert.equal(bus.read(seven, 0x04000204, 32), 0x3f0037);
    bus.write(seven, tx, 16, 0xfffd);
    bus.write(seven, tx - 2, 16, 4);
    assert.equal(bus.read(seven, tx + 2, 16), 25);
    assert.equal(bus.io[7].flags, 0);
    assert.throws(() => bus.write(seven, 0x04808004, 16, 1), /Unsupported Wi-Fi/);
    bus.write(seven, 0x04000304, 16, 1);
    assert.equal(bus.read(seven, 0x04000206, 16), 0);
    assert.equal(bus.read(seven, tx + 2, 16), 0);
});

test("direct boot protects ARM7 BIOS data while keeping unmapped fetches diagnostic", () => {
    const { arm7, bus } = Machine.directBoot(fixture());
    assert.equal(bus.read(arm7, 0x04000308, 16), 0x1204);
    bus.write(arm7, 0x04000308, 16, 0);
    assert.equal(bus.read(arm7, 0x04000308, 16), 0x1204);
    assert.equal(bus.read(arm7, 2, 16), 0xffff);
    assert.equal(bus.read(arm7, 0x3ffc, 32), 0xffffffff);
    assert.throws(() => bus.fetch({ ...arm7, id: 7, pc: 0 }), /unmapped/);
});

test("ARM9 register clears skip only the gaps between mapped LCD controls", () => {
    const bus = new Bus();
    for (const offset of [0x58, 0x5c, 0x1004, 0x1058, 0x1068]) {
        bus.write(nine, 0x04000000 + offset, 32, 0);
        assert.throws(() => bus.read(nine, 0x04000000 + offset, 32), /Unmapped/);
    }
    assert.equal(bus.read(nine, 0x04004000, 8), 0);
    assert.throws(() => bus.write(nine, 0x04004000, 8, 1), /Unmapped/);
});
