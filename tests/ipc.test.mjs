import assert from "node:assert/strict";
import { test } from "node:test";
import { Ipc } from "../dist/ipc.js";

const sync = 0x04000180, control = 0x04000184;
const send = 0x04000188, receive = 0x04100000;

test("IPCSYNC combines the remote output nibble with the local writable fields", () => {
    const ipc = new Ipc();
    ipc.write(9, sync, 16, 0xfaff);
    ipc.write(7, sync, 16, 0x0500);
    assert.equal(ipc.read(7, sync, 16), 0x050a);
    assert.equal(ipc.read(9, sync, 16), 0x4a05);
    ipc.write(7, sync, 16, 0x000f);
    assert.equal(ipc.read(9, sync, 16), 0x4a00);
});

test("disabled sends are ignored and disabled receives peek without consuming", () => {
    const ipc = new Ipc();
    ipc.write(9, send, 32, 1);
    assert.equal(ipc.read(9, control, 16), 0x0101);
    assert.equal(ipc.read(7, control, 16), 0x0101);
    ipc.write(9, control, 16, 0x8000);
    ipc.write(9, send, 32, 0xffffffff);
    assert.equal(ipc.read(7, receive, 32), 0xffffffff);
    assert.equal(ipc.depth(9), 1);
    ipc.write(7, control, 16, 0x8000);
    assert.equal(ipc.read(7, receive, 32), 0xffffffff);
    assert.equal(ipc.depth(9), 0);
});

test("two 16-word FIFOs preserve order on wrap, ignore overflow and latch only the sender error", () => {
    const ipc = new Ipc();
    for (const id of [9, 7]) ipc.write(id, control, 16, 0x8000);
    ipc.write(7, send, 32, 777);
    for (let i = 0; i < 16; i++) ipc.write(9, send, 32, i);
    assert.equal(ipc.read(9, control, 16), 0x8002);
    assert.equal(ipc.read(7, control, 16), 0x8200);
    ipc.write(9, send, 32, 999);
    assert.equal(ipc.read(9, control, 16), 0xc002);
    assert.equal(ipc.read(7, control, 16), 0x8200);
    for (let i = 0; i < 8; i++) assert.equal(ipc.read(7, receive, 32), i);
    for (let i = 16; i < 24; i++) ipc.write(9, send, 32, i);
    for (let i = 8; i < 24; i++) assert.equal(ipc.read(7, receive, 32), i);
    assert.equal(ipc.read(9, receive, 32), 777);
    ipc.write(9, control, 16, 0x8000);
    assert.equal(ipc.read(9, control, 16), 0xc101);
    ipc.write(9, control, 16, 0xc000);
    assert.equal(ipc.read(9, control, 16), 0x8101);
});

test("empty receives repeat the last word and sender clear resets that latch and only its queue", () => {
    const ipc = new Ipc();
    for (const id of [9, 7]) ipc.write(id, control, 16, 0x8000);
    ipc.write(7, send, 32, 42);
    assert.equal(ipc.read(9, receive, 32), 42);
    assert.equal(ipc.read(9, receive, 32), 42);
    assert.equal(ipc.read(9, control, 16), 0xc101);
    ipc.write(9, control, 16, 0xc000);
    ipc.write(9, send, 32, 2);
    ipc.write(7, send, 32, 1);
    ipc.write(7, control, 16, 0x8008);
    assert.equal(ipc.read(9, receive, 32), 0);
    assert.equal(ipc.read(7, receive, 32), 2);
});

test("unsupported MMIO operations trap without affecting a pending message", () => {
    const ipc = new Ipc();
    ipc.write(9, control, 16, 0x8000);
    ipc.write(9, send, 32, 123);
    assert.throws(() => ipc.read(7, receive, 16), /Unsupported IPC read/);
    assert.throws(() => ipc.write(9, send, 16, 5), /Unsupported IPC write/);
    assert.throws(() => ipc.read(7, send, 32), /Unsupported IPC read/);
    assert.equal(ipc.depth(9), 1);
});
