import { Sound, sampleRate, sampleTicks, type StereoSink } from "./sound.js";

const frames = 512;
const liveLead = 0.034, lowLead = 0.022, restartLead = 0.004;
export const maxBuffers = 4;
// Shortened blocks can overlap in the queue during recovery.
export const liveBuffers = 8;

// Adjust a block where both channels match. Overlap-add keeps the
// playback rate and the first and last samples intact. Nothing here
// feeds back into guest timing, recordings or the native mixer.
function retime(left: Float32Array, right: Float32Array, extra: number) {
    const fade = 96, repeats = extra < 0 ? -1 : Math.ceil(extra / 320);
    const target = Math.round(extra / repeats);
    let lag = target, best = Infinity;
    for (let n = Math.max(fade, target - 56); n <= Math.min(frames - fade, target + 56); n++) {
        const at = (frames - n - fade) >> 1;
        let score = 0;
        for (let i = at; i < at + fade; i += 2) {
            const l = left[i] - left[i + n], r = right[i] - right[i + n];
            score += l * l + r * r;
        }
        // Prefer the requested duration when several offsets sound alike.
        score += (n - target) ** 2 * 0.000001;
        if (score < best) { best = score; lag = n; }
    }
    const at = (frames - lag - fade) >> 1;
    function stretch(input: Float32Array) {
        const out = new Float32Array(frames + repeats * lag);
        const from = extra < 0 ? at : at + lag, next = extra < 0 ? at + lag : at;
        out.set(input.subarray(0, from));
        let to = from;
        for (let k = 0; k < Math.abs(repeats); k++) {
            for (let i = 0; i < fade; i++) {
                const weight = i / fade;
                out[to + i] = input[from + i] * (1 - weight) + input[next + i] * weight;
            }
            if (k + 1 === Math.abs(repeats)) out.set(input.subarray(next + fade), to + fade);
            else out.set(input.subarray(next + fade, from), to + fade);
            to += lag;
        }
        return out;
    }
    return [stretch(left), stretch(right)];
}

// One clock for the guest. Let Web Audio resample from the native rate.
// Stop AND disconnect outstanding nodes, including ones scheduled in the future.
export class StereoQueue {
    private readonly pending = new Map<AudioBufferSourceNode, number>();
    private readonly left = new Float32Array(frames);
    private readonly right = new Float32Array(frames);
    private count = 0;
    private cursor = 0;
    private lastSubmit?: number;
    private extendBelow = lowLead;
    private paused = true;

    constructor(private readonly context: AudioContext, private readonly output: AudioNode) {}

    get queued() { return this.pending.size; }

    pause() {
        this.paused = true;
        this.count = this.cursor = 0;
        this.lastSubmit = undefined;
        this.extendBelow = lowLead;
        for (const source of this.pending.keys()) {
            source.onended = null;
            source.stop();
            source.disconnect();
        }
        this.pending.clear();
    }

    resume() { this.paused = false; }

    submit(audio: Int16Array) {
        if (this.paused || !audio.length) return;
        // The audio clock can advance in larger steps than the frame timer.
        // Cover a recent jump with one normal block plus the restart margin.
        // Ease back by 1 ms per submission, without raising the startup lead.
        const now = this.context.currentTime;
        if (this.lastSubmit !== undefined) {
            const needed = now - this.lastSubmit + restartLead - frames / sampleRate;
            this.extendBelow = Math.min(liveLead, Math.max(lowLead, needed, this.extendBelow - 0.001));
        }
        this.lastSubmit = now;
        for (let i = 0; i < audio.length; i += 2) this.push(audio[i], audio[i + 1], true);
    }

    readonly sample: StereoSink = (left, right) => this.push(left, right, false);

    private push(left: number, right: number, live: boolean) {
        if (this.paused) return;
        if (this.context.state !== "running") {
            this.pause();
            return;
        }
        this.left[this.count] = left / 512;
        this.right[this.count++] = right / 512;
        if (this.count !== frames) return;

        // onended runs on the main thread and may arrive after the sound
        // finished. Reap those nodes before deciding the queue overflowed.
        const limit = live ? liveBuffers : maxBuffers;
        if (this.queued >= limit) {
            for (const [source, end] of this.pending) {
                if (end > this.context.currentTime) break;
                source.onended = null;
                source.disconnect();
                this.pending.delete(source);
            }
        }
        // If the host falls behind, retain only the newest complete block.
        if (this.queued >= limit) {
            this.pause();
            this.resume();
        }
        this.count = 0;
        const now = this.context.currentTime, reserve = live ? liveLead : frames / sampleRate + 0.008;
        if (this.cursor <= now) this.cursor = now + (live && this.cursor ? restartLead : reserve);
        const lead = this.cursor - now;
        // Recover from a late response, then gradually give back any
        // excess lead when fast frames follow. Keep ordinary blocks intact.
        const seconds = lead < this.extendBelow ? 0.040 - lead : lead > 0.060 ? -0.006 : 0;
        const [l, r] = live && seconds ? retime(this.left, this.right, Math.round(seconds * sampleRate))
            : [this.left, this.right];
        const buffer = this.context.createBuffer(2, l.length, sampleRate);
        buffer.copyToChannel(l, 0);
        buffer.copyToChannel(r, 1);
        const source = this.context.createBufferSource();
        source.buffer = buffer;
        source.connect(this.output);
        source.onended = () => {
            source.disconnect();
            this.pending.delete(source);
        };
        source.start(this.cursor);
        this.cursor += buffer.duration;
        this.pending.set(source, this.cursor);
    }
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
