import assert from "node:assert/strict";
import { test } from "node:test";
import { Backup, capacities, saveSize } from "../dist/backup.js";
import { Bus } from "../dist/bus.js";
import { Session } from "../dist/session.js";
import { fixture } from "./fixture.mjs";
import { settings } from "./boot.mjs";
import { service } from "../dist/services.js";
import { relayCard } from "./relay.mjs";

function send(chip, ...values) {
    const response = values.map(v => chip.exchange(v));
    chip.deselect(100);
    return response.at(-1);
}
const commit = chip => chip.advance(chip.deadline);

test("card families select EEPROM or flash independently of file size", () => {
    const card = fixture();
    for (const [code, size] of [["YGHE", 512], ["C6QE", 512], ["YGXE", 8192], ["AFFE", 65536],
        ["AWRE", 262144], ["YW2P", 262144], ["AZEE", 524288], ["C6PE", 1048576], ["ZZZZ", 0]]) {
        card.set(new TextEncoder().encode(code), 12);
        assert.equal(saveSize(card), size);
    }
    assert.throws(() => new Backup(12345), /Unsupported/);
    assert.throws(() => new Session(relayCard(), undefined, new Uint8Array(512)), /size/);
    assert.equal(send(new Backup(0), 5, 0), 255);
});

test("EEPROM requires WREN, wraps within a page and publishes only completed writes", () => {
    for (const size of capacities.slice(0, 3)) {
        const chip = new Backup(size);
        const hi = size === 512, page = chip.page.length;
        const address = hi ? [page - 1] : [1, page - 1];
        const write = [hi ? 10 : 2, ...address, 37, 68];
        send(chip, ...write);
        assert.equal(chip.busy, false);
        send(chip, 6);
        assert.equal(send(chip, 5, 0), hi ? 0xf2 : 2);
        send(chip, ...write);
        assert.equal(send(chip, 5, 0), hi ? 0xf1 : 1);
        chip.advance(chip.deadline - 1);
        assert.equal(chip.bytes[256], 255);
        assert.equal(chip.revision, 0);
        commit(chip);
        assert.equal(send(chip, hi ? 11 : 3, ...address, 0), 37);
        assert.equal(send(chip, hi ? 11 : 3, ...address, 0, 0), 255);
        assert.equal(chip.bytes[256], 68);
        assert.equal(chip.revision, 1);
        assert.equal(chip.bytes[0], 255);
    }
});

test("EEPROM block protection and WRDI reject writes", () => {
    const chip = new Backup(8192);
    send(chip, 6);
    send(chip, 4);
    send(chip, 2, 0, 0, 18);
    assert.equal(chip.busy, false);
    send(chip, 6);
    send(chip, 1, 4);
    commit(chip);
    send(chip, 6);
    send(chip, 2, 0x18, 0, 18);
    assert.equal(chip.busy, false);
    send(chip, 6);
    send(chip, 2, 0, 0, 18);
    commit(chip);
    assert.equal(chip.bytes[0], 18);
    assert.equal(chip.bytes[0x1800], 255);
});

test("flash supports JEDEC ID, program, page rewrite, fast read and erase", () => {
    for (const size of capacities.slice(3)) {
        const chip = new Backup(size);
        const write = (...args) => {
            send(chip, 6);
            send(chip, ...args);
            assert.ok(chip.busy);
            commit(chip);
        };
        assert.equal(send(chip, 0x9f, 0, 0, 0), Math.log2(size));
        write(2, 1, 0, 0, 0xc0, 0xf1);
        write(2, 1, 0, 0, 0x0f);
        assert.equal(send(chip, 3, 1, 0, 0, 0), 0);
        write(10, 1, 0, 0, 0x80);
        assert.equal(send(chip, 11, 1, 0, 0, 0, 0), 0x80);
        assert.equal(chip.bytes[65537], 0xf1);
        write(2, 1, 1, 0, 34);
        write(0xdb, 1, 0, 1);
        assert.equal(chip.bytes[65536], 255);
        assert.equal(chip.bytes[65792], 34);
        write(0xd8, 1, 1, 0);
        assert.equal(chip.bytes[65792], 255);
    }
});

test("AUXSPI clocks bytes on the owner's bus with no ROM completion IRQ", () => {
    const bus = new Bus(), aux = 0x040001a0;
    bus.loadCard(relayCard());
    const cpu = { id: 9, tick: 0 }, other = { id: 7, tick: 0 };
    for (let speed = 0; speed < 4; speed++) {
        bus.write(other, aux, 32, 0x06a000);
        assert.equal(bus.slot.deadline, Infinity);
        bus.write(cpu, aux, 32, 0x06e000 | speed);
        const end = cpu.tick + (128 << speed);
        assert.equal(bus.slot.deadline, end);
        bus.advance(end - 1);
        assert.equal(bus.read(cpu, aux, 16) & 128, 128);
        bus.write(cpu, aux + 2, 8, 4);
        bus.advance(end);
        assert.equal(bus.read(cpu, aux, 16) & 128, 0);
        assert.equal(send(bus.slot.backup, 5, 0), 2);
        assert.equal(bus.io[9].flags, 0);
        cpu.tick = end;
    }
});

test("scratch SPI firmware writes leave the supplied bytes and card storage alone", () => {
    const firmware = settings();
    const bus = new Bus(undefined, { firmware }), spi = bus.peripherals.spi;
    bus.loadCard(relayCard());
    const chip = spi.firmware.flash;
    send(chip, 6);
    send(chip, 10, 3, 0xf0, 0, 0x33);
    bus.advance(chip.deadline);
    assert.equal(spi.firmware.read(0x3f000), 0x33);
    assert.equal(firmware[0x3f000], 0);
    assert.equal(bus.slot.backup.revision, 0);
    assert.ok(bus.slot.backup.bytes.every(v => v === 255));
});

test("ARM7 direct-boot audio services cover the table endpoints and reject out-of-range reads", () => {
    const { arm7, arm9 } = new Session(relayCard()).machine;
    for (const [op, max, last] of [[0x1a, 63, 32758], [0x1b, 767, 65418], [0x1c, 723, 127]]) {
        arm7.r[0] = 0;
        service(arm7, op);
        assert.equal(arm7.r[0], 0);
        arm7.r[0] = max;
        service(arm7, op);
        assert.equal(arm7.r[0], last);
        arm7.r[0] = max + 1;
        assert.throws(() => service(arm7, op), /Unsupported/);
        assert.throws(() => service(arm9, op), /Unsupported/);
    }
});
