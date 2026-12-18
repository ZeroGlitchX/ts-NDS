import { Machine } from "./machine.js";
import type { InputSample } from "./peripherals.js";
import { sampleTicks } from "./sound.js";
import { frameTicks } from "./video.js";
import { ticksPerSecond } from "./rtc.js";

export const frameMs = 1000 * frameTicks / ticksPerSecond;

export interface FrameInput extends InputSample {
    microphone?: Float32Array;
}

export interface Frame {
    tick: number;
    upper: Uint32Array;
    lower: Uint32Array;
    audio: Int16Array;
}

// Each call advances a fixed amount of guest time, including while asleep.
// The LCD and audio buffers are borrowed until the next call.
export class Session {
    readonly machine: Machine;
    private readonly pcm = new Int16Array(2 * Math.ceil(frameTicks / sampleTicks));
    private length = 0;
    private mic?: Float32Array;
    private start = 0;

    constructor(card: Uint8Array, rtcSeconds?: number, save?: Uint8Array) {
        this.machine = Machine.directBoot(card, {
            rtcSeconds, save,
            audio: (left, right) => {
                this.pcm[this.length++] = left;
                this.pcm[this.length++] = right;
            },
            microphone: tick => {
                const samples = this.mic;
                if (!samples?.length) return 0;
                const elapsed = tick + this.machine.bus.peripherals.slept - this.start;
                return samples[Math.min(samples.length - 1, Math.floor(elapsed * samples.length / frameTicks))] ?? 0;
            }
        });
    }

    frame(input: FrameInput): Frame {
        const machine = this.machine;
        this.length = 0;
        this.mic = input.microphone;
        this.start = machine.tick;
        machine.setInput(input);
        machine.runTo(this.start + frameTicks);
        this.mic = undefined;
        const { upper, lower } = machine.bus.video;
        return { tick: machine.tick, upper, lower, audio: this.pcm.subarray(0, this.length) };
    }
}
