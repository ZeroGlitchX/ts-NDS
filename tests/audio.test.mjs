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

test("delayed onended notifications cannot flush audio that is still scheduled", () => {
    const { context, blocks, queue, send } = output();
    queue.resume();
    send(512 * maxBuffers, 12);
    context.currentTime = blocks[0].time + blocks[0].buffer.duration;
    send(512, 13);
    assert.equal(queue.queued, maxBuffers);
    assert.ok(blocks.every(b => !b.stopped));
    assert.equal(blocks.at(-1).time, blocks.at(-2).time + blocks.at(-2).buffer.duration);
});

test("live playback bridges a slow frame, keeps channel phase and drops the extension on pause", () => {
    const { context, blocks, queue } = output();
    const input = new Int16Array(1024);
    for (let n = 0; n < 512; n++) {
        input[n * 2] = Math.round(220 * Math.sin(2 * Math.PI * n / 64));
        input[n * 2 + 1] = -input[n * 2];
    }
    const original = input.slice();
    queue.resume();
    queue.submit(input);
    assert.equal(blocks[0].buffer.data[0].length, 512);
    context.currentTime += 0.036;
    queue.submit(input);
    const [l, r] = blocks[1].buffer.data;
    assert.equal(blocks[1].time, blocks[0].time + blocks[0].buffer.duration);
    assert.ok(l.length > 512 && l.length <= 2048);
    assert.equal(l.length, r.length);
    for (let i = 0; i < l.length; i++) {
        assert.ok(Math.abs(l[i] + r[i]) < 1e-6);
        assert.ok(Math.abs(l[i] - original[(i % 64) * 2] / 512) < 1e-6);
    }
    // An immediate catch-up frame uses a shorter overlap instead of
    // cancelling the older audio or leaving the extra latency in place.
    queue.submit(input);
    queue.submit(input);
    const short = blocks[3].buffer.data[0];
    assert.ok(short.length < 512);
    assert.equal(blocks[3].time, blocks[2].time + blocks[2].buffer.duration);
    assert.ok(blocks.every(b => !b.stopped));
    for (let i = 0; i < short.length; i++) {
        assert.ok(Math.abs(short[i] - original[(i % 64) * 2] / 512) < 1e-6);
    }
    assert.deepEqual(input, original);
    queue.pause();
    queue.resume();
    queue.submit(input);
    assert.equal(blocks[4].buffer.data[0].length, 512);
    assert.ok(blocks[1].stopped && blocks[1].disconnected);
});
