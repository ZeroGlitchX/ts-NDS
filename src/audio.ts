import { Sound, sampleRate, sampleTicks, type StereoSink } from "./sound.js";

const frames = 512;
export const maxBuffers = 4;

// One clock for the guest. Let Web Audio resample from the native rate.
// Stop AND disconnect outstanding nodes, including ones scheduled in the future.
export class StereoQueue {
    private readonly pending = new Set<AudioBufferSourceNode>();
    private readonly left = new Float32Array(frames);
    private readonly right = new Float32Array(frames);
    private count = 0;
    private cursor = 0;
    private paused = true;

    constructor(private readonly context: AudioContext, private readonly output: AudioNode) {}

    get queued() { return this.pending.size; }

    pause() {
        this.paused = true;
        this.count = this.cursor = 0;
        for (const source of this.pending) {
            source.onended = null;
            source.stop();
            source.disconnect();
        }
        this.pending.clear();
    }

    resume() { this.paused = false; }

    readonly sample: StereoSink = (left, right) => {
        if (this.paused) return;
        if (this.context.state !== "running") {
            this.pause();
            return;
        }
        this.left[this.count] = left / 512;
        this.right[this.count++] = right / 512;
        if (this.count !== frames) return;

        // If the host falls behind, retain only the newest complete block.
        if (this.queued === maxBuffers) {
            this.pause();
            this.resume();
        }
        this.count = 0;
        const buffer = this.context.createBuffer(2, frames, sampleRate);
        buffer.copyToChannel(this.left, 0);
        buffer.copyToChannel(this.right, 1);
        const source = this.context.createBufferSource();
        source.buffer = buffer;
        source.connect(this.output);
        source.onended = () => {
            source.disconnect();
            this.pending.delete(source);
        };
        const now = this.context.currentTime;
        if (this.cursor <= now) this.cursor = now + 0.006;
        source.start(this.cursor);
        this.cursor += buffer.duration;
        this.pending.add(source);
    };
}

// A three-note PCM16 test for the preview. Each call clocks one native block.
// The same sound registers and mixing code run in the headless machine.
export function chime(sink: StereoSink) {
    const words = 6656;
    const pcm = new Uint32Array(3 * words);
    for (const [i, hz] of [523.25, 659.25, 783.99].entries()) {
        for (let n = 0; n < words * 2; n++) {
            const t = n / sampleRate;
            const level = Math.min(t * 100, 1) * Math.exp(-16 * t);
            const sample = Math.round(Math.sin(2 * Math.PI * hz * t) * level * 8400);
            pcm[i * words + (n >> 1)] |= (sample & 65535) << ((n & 1) * 16);
        }
    }
    const sound = new Sound({ soundWord: address => pcm[address >>> 2] }, sink);
    sound.access(0x500, 16, 0, 0x807f);
    let block = 0;
    return () => {
        const tick = block * frames * sampleTicks;
        if (block === 0 || block === 10 || block === 20) {
            const i = block / 10, reg = 0x400 + i * 16;
            sound.access(reg + 4, 32, tick, i * words * 4);
            sound.access(reg + 8, 32, tick, 0xfe00);
            sound.access(reg + 12, 32, tick, words);
            sound.access(reg, 32, tick, 0xb000007f | [8,64,120][i] << 16);
        }
        sound.advance(tick + frames * sampleTicks);
        return ++block < 47;
    };
}
