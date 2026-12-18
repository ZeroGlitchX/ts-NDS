import assert from "node:assert/strict";
import { test } from "node:test";
import { StereoQueue, maxBuffers } from "../dist/audio.js";

function output() {
    const blocks = [];
    const context = {
        currentTime: 1,
        state: "running",
        createBuffer(channels, length, sampleRate) {
            assert.equal(channels, 2);
            return { duration: length / sampleRate, data: [],
                copyToChannel(samples, side) { this.data[side] = samples.slice(); } };
        },
        createBufferSource() {
            return {
                connect() {},
                start(time) { this.time = time; blocks.push(this); },
                stop() { this.stopped = true; },
                disconnect() { this.disconnected = true; }
            };
        }
    };
    const queue = new StereoQueue(context, {});
    const send = (n, value) => {
        for (let i = 0; i < n; i++) queue.sample(value, -value, i);
    };
    return { context, blocks, queue, send };
}

test("pausing removes scheduled and partial audio before a new playback epoch", () => {
    const { context, blocks, queue, send } = output();
    queue.resume();
    send(800, 256);
    assert.equal(queue.queued, 1);
    queue.pause();
    assert.ok(blocks[0].stopped && blocks[0].disconnected);
    send(512, 100);
    context.currentTime = 12;
    queue.resume();
    send(511, -128);
    assert.equal(queue.queued, 0);
    send(1, -128);
    assert.equal(blocks.length, 2);
    assert.ok(blocks[1].time >= 12);
    assert.ok(blocks[1].buffer.data[0].every(v => v === -0.25));
    assert.ok(blocks[1].buffer.data[1].every(v => v === 0.25));
    blocks[1].onended();
    assert.equal(queue.queued, 0);
});

test("an overrun retains only the newest block and an interrupted device drops that block", () => {
    const { context, blocks, queue, send } = output();
    queue.resume();
    send(512 * maxBuffers, 32);
    assert.equal(queue.queued, maxBuffers);
    send(512, 384);
    assert.equal(queue.queued, 1);
    assert.ok(blocks.slice(0, -1).every(b => b.stopped && b.disconnected));
    assert.ok(blocks.at(-1).buffer.data[0].every(v => v === 0.75));
    context.state = "suspended";
    send(1, 384);
    assert.equal(queue.queued, 0);
    context.state = "running";
    send(512, 10);
    assert.equal(queue.queued, 0);
});
