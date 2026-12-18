import { merge } from "./devices.js";
import type { Width } from "./ipc.js";
import { ticksPerSecond } from "./rtc.js";

export const sampleTicks = 2048;
export const sampleRate = ticksPerSecond / sampleTicks;
// Signed, centered 10-bit DAC codes. Time is measured on the running machine clock.
export type StereoSink = (left: number, right: number, tick: number) => void;
export interface SoundMemory {
    soundWord(address: number, value?: number): number;
}

// Normalized mono input, relative to full scale at the lowest amplifier gain.
// A missing input is quiet. No host device or wall clock is required.
export type MicrophoneSource = (tick: number) => number;

export function microphoneAdc(sample: number, gain = 0) {
    return Math.max(0, Math.min(4095, 2048 + Math.round(sample * (2048 << (gain & 3)))));
}

const steps = new Uint16Array([
    7,8,9,10,11,12,13,14,16,17,19,21,23,25,28,31,34,37,41,45,50,55,60,66,73,80,88,
    97,107,118,130,143,157,173,190,209,230,253,279,307,337,371,408,449,494,544,598,
    658,724,796,876,963,1060,1166,1282,1411,1552,1707,1878,2066,2272,2499,2749,
    3024,3327,3660,4026,4428,4871,5358,5894,6484,7132,7845,8630,9493,10442,11487,
    12635,13899,15289,16818,18500,20350,22385,24623,27086,29794,32767
]);
const indexDelta = [-1, -1, -1, -1, 2, 4, 6, 8];
const divisors = [1, 2, 4, 16];
const factor = (v: number) => v === 127 ? 128 : v;
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const start = 0x80000000;

class Channel {
    control = 0;
    source = 0;
    timing = 0;
    length = 0;
    next = Infinity;
    private phase = 0;
    private sample = 0;
    private noise = 0x7fff;
    private word = 0;
    private predictor = 0;
    private index = 0;
    private loopValue = 0;
    private loopIndex = 0;

    constructor(readonly id: number) {}

    get period() { return (0x10000 - (this.timing & 0xffff)) * 4; }
    private get format() { return (this.control >>> 29) & 3; }
    private get loop() { return this.timing >>> 16; }
    get playing() { return this.next < Infinity || !!(this.control & 0x8000); }
    get pan() { return factor((this.control >>> 16) & 127); }
    get volume() {
        return this.sample * factor(this.control & 127) / (128 * divisors[(this.control >>> 8) & 3]);
    }

    enable(tick: number, enabled: boolean) {
        this.next = Infinity;
        if (!enabled || !(this.control & start)) {
            if (!(this.control & 0x8000) || !enabled) this.sample = 0;
            return;
        }
        this.noise = 0x7fff;
        this.phase = this.format === 3 ? -1 : -3;
        if (this.format === 3 ? this.id < 8 : this.loop + this.length < 4) {
            this.sample = 0; // Short PCM transfers stay busy without producing data.
            return;
        }
        this.next = tick + this.period;
    }

    write(reg: number, offset: number, width: Width, data: number, tick: number, enabled: boolean) {
        switch (reg) {
            case 0: {
                const old = this.control;
                this.control = merge(old, offset, width, data) & 0xff7f837f;
                if ((this.control ^ old) & start) this.enable(tick, enabled);
                else if (!(this.control & (start | 0x8000)) && this.next === Infinity) this.sample = 0;
                break;
            }
            case 4: this.source = merge(this.source, offset, width, data) & 0x07fffffc; break;
            case 8: this.timing = merge(this.timing, offset, width, data); break;
            case 12: this.length = merge(this.length, offset, width, data) & 0x3fffff; break;
        }
    }

    private adpcm(code: number) {
        const step = steps[this.index];
        // Each addend is truncated separately on DS hardware.
        let diff = step >> 3;
        if (code & 1) diff += step >> 2;
        if (code & 2) diff += step >> 1;
        if (code & 4) diff += step;
        this.predictor = clamp(this.predictor + (code & 8 ? -diff : diff), -32767, 32767);
        this.index = clamp(this.index + indexDelta[code & 7], 0, 88);
        return this.predictor;
    }

    clock(memory: SoundMemory) {
        if (!(this.control & start)) {
            // Busy cleared at the beginning of the last period.
            this.next = Infinity;
            if (!(this.control & 0x8000)) this.sample = 0;
            return;
        }
        this.next += this.period;
        if (this.phase < 0) {
            this.sample = 0;
            this.phase++;
            return;
        }
        const format = this.format;
        if (format === 3) {
            if (this.id < 14) {
                const duty = (this.control >>> 24) & 7;
                this.sample = duty < 7 && this.phase >= 7 - duty ? 32767 : -32767;
                this.phase = (this.phase + 1) & 7;
            } else {
                const low = this.noise & 1;
                this.noise = (this.noise >>> 1) ^ (low ? 0x6000 : 0);
                this.sample = low ? -32767 : 32767;
            }
            return;
        }

        const perWord = format === 0 ? 4 : format === 1 ? 2 : 8;
        const word = Math.floor(this.phase / perWord), lane = this.phase % perWord;
        if (!lane) {
            this.word = memory.soundWord((this.source + word * 4) & 0x07fffffc);
            if (format === 2) {
                if (!word) {
                    this.predictor = (this.word << 16) >> 16;
                    this.index = Math.min(88, (this.word >>> 16) & 127);
                }
                if (word === this.loop) {
                    this.loopValue = this.predictor;
                    this.loopIndex = this.index;
                }
            }
        }
        if (format === 0) this.sample = ((this.word >>> (lane * 8)) << 24) >> 16;
        else if (format === 1) this.sample = (this.word << (16 - lane * 16)) >> 16;
        else this.sample = word === 0 ? 0 : this.adpcm((this.word >>> (lane * 4)) & 15);

        const repeat = (this.control >>> 27) & 3;
        if (++this.phase >= (this.loop + this.length) * perWord) {
            if (repeat === 1 && this.length) {
                this.phase = this.loop * perWord;
                this.predictor = this.loopValue;
                this.index = this.loopIndex;
            } else if (repeat === 2) this.control &= ~start;
            else this.phase = 0; // Manual playback continues until stopped by software.
        }
    }
}

class Capture {
    control = 0;
    destination = 0;
    length = 0;
    next = Infinity;
    private position = 0;
    private word = 0;

    constructor(readonly timer: Channel) {}

    enable(tick: number, enabled: boolean) {
        this.next = enabled && this.control & 128 ? tick + this.timer.period : Infinity;
        this.position = this.word = 0;
    }

    clock(memory: SoundMemory, mixer: number, a: number, b: number) {
        let value = clamp(mixer, -32768, 32767);
        // Direct capture has two NTR quirks. The adder wraps, and two
        // negative inputs without addition force the minimum sample.
        if (this.control & 2) value = this.control & 1 ? a + b : a < 0 && b < 0 ? -32768 : a;
        const small = !!(this.control & 8);
        const sample = Math.trunc(value / (small ? 256 : 1));
        this.word |= (sample & (small ? 255 : 65535)) << ((this.position & 3) * 8);
        this.position += small ? 1 : 2;
        this.next += this.timer.period;
        if (this.position & 3) return;
        memory.soundWord((this.destination + this.position - 4) & 0x07fffffc, this.word >>> 0);
        this.word = 0;
        if (this.position >= (this.length || 1) * 4) {
            this.position = 0;
            if (this.control & 4) {
                this.control &= 0x7f;
                this.next = Infinity;
            }
        }
    }
}

// All channel clocks use ARM7/2. Only the DAC is sampled at a fixed rate.
// Capture can observe intermediate channel values between two DAC samples.
export class Sound {
    private readonly channels = Array.from({length: 16}, (_, i) => new Channel(i));
    private readonly captures = [new Capture(this.channels[1]), new Capture(this.channels[3])];
    private readonly levels = new Float64Array(16);
    private control = 0;
    private bias = 512;
    private biasTarget = 512;
    private biasPeriod = 0;
    private biasNext = Infinity;
    private output: number;
    deadline: number;

    constructor(private readonly memory: SoundMemory, private readonly sink?: StereoSink) {
        this.deadline = this.output = sink ? sampleTicks : Infinity;
    }

    private get enabled() { return !!(this.control & 0x8000); }
    private schedule() {
        let next = Math.min(this.output, this.biasNext, this.captures[0].next, this.captures[1].next);
        for (const channel of this.channels) next = Math.min(next, channel.next);
        this.deadline = next;
    }

    private restart(tick: number) {
        for (const ch of this.channels) ch.enable(tick, this.enabled);
        for (const cap of this.captures) cap.enable(tick, this.enabled);
        this.schedule();
    }

    // Direct-boot SWI 08. Delay is a provisional four ARM7 cycles per loop.
    rampBias(tick: number, up: boolean, delay: number) {
        this.biasTarget = up ? 512 : 0;
        this.biasPeriod = 8 * Math.max(1, delay);
        const count = Math.abs(this.bias - this.biasTarget);
        this.biasNext = count ? tick + this.biasPeriod : Infinity;
        this.schedule();
        return count * this.biasPeriod / 2;
    }

    access(offset: number, width: Width, tick: number, value?: number) {
        const reg = offset & ~3;
        if (reg < 0x500) {
            const ch = this.channels[(reg >> 4) & 15];
            if (value !== undefined) {
                ch.write(reg & 15, offset, width, value, tick, this.enabled);
                this.schedule();
            }
            return reg & 15 ? 0 : ch.control;
        }
        if (reg === 0x500) {
            const old = this.enabled;
            if (value !== undefined) this.control = merge(this.control, offset, width, value) & 0xbf7f;
            if (old !== this.enabled) this.restart(tick);
            return this.control;
        }
        if (reg === 0x504) {
            if (value !== undefined) {
                this.bias = merge(this.bias, offset, width, value) & 1023;
                this.biasNext = Infinity;
                this.schedule();
            }
            return this.bias;
        }
        if (reg === 0x508) {
            const [a, b] = this.captures;
            if (value !== undefined) {
                const data = merge(a.control | b.control << 8, offset, width, value);
                for (const [i, cap] of this.captures.entries()) {
                    const old = cap.control;
                    cap.control = (data >>> (i * 8)) & 0x8f;
                    if ((old ^ cap.control) & 128) cap.enable(tick, this.enabled);
                }
                this.schedule();
            }
            return a.control | b.control << 8;
        }
        if (reg >= 0x510 && reg <= 0x51c) {
            const cap = this.captures[(reg >> 3) & 1];
            if (reg & 4) {
                if (value !== undefined) cap.length = merge(cap.length, offset, width, value) & 65535;
                return 0;
            }
            if (value !== undefined) cap.destination = merge(cap.destination, offset, width, value) & 0x07fffffc;
            return cap.destination;
        }
        return 0; // unused 0x50c
    }

    private dac(selector: number, mixer: number, side: number) {
        const volume = factor(this.control & 127);
        let value = mixer;
        if (selector) {
            value = 0;
            for (let id = 1; id <= 3; id += 2) {
                if (!(selector & ((id + 1) >> 1))) continue;
                const pan = this.channels[id].pan;
                value += Math.floor(this.levels[id] * (side ? pan : 128 - pan) * 2);
            }
        }
        return clamp(Math.floor(value * volume / (256 * 128 * 64)) + this.bias, 0, 1023) - 512;
    }

    private mix(tick: number, audible: boolean) {
        // Preserve 11 fractional bits through volume and 8 after panning.
        const levels = this.levels, caps = this.captures;
        let left = 0, right = 0;
        for (let i = 0; i < 16; i++) levels[i] = this.enabled ? this.channels[i].volume : 0;
        for (let i = 0; i < 16; i++) {
            let value = levels[i];
            if (i < 4) {
                const pair = i >> 1, bypass = this.control & (0x1000 << pair);
                const add = (caps[pair].control & 0x81) === 0x81;
                if (i & 1) {
                    if (add || bypass) continue;
                } else if (add && !bypass && this.channels[i].playing) value += levels[i + 1];
            }
            const pan = this.channels[i].pan;
            left += Math.floor(value * (128 - pan) * 2);
            right += Math.floor(value * pan * 2);
        }
        if (caps[0].next === tick) caps[0].clock(this.memory, left / 256, levels[0], levels[1]);
        if (caps[1].next === tick) caps[1].clock(this.memory, right / 256, levels[2], levels[3]);
        if (tick === this.output) {
            this.output += sampleTicks;
            this.sink!(audible ? this.dac((this.control >> 8) & 3, left, 0) : 0,
                audible ? this.dac((this.control >> 10) & 3, right, 1) : 0, tick);
        }
    }

    advance(until: number, audible = true) {
        while (this.deadline !== Infinity && this.deadline <= until) {
            const tick = this.deadline;
            if (tick === this.biasNext) {
                this.bias += Math.sign(this.biasTarget - this.bias);
                this.biasNext = this.bias === this.biasTarget ? Infinity : tick + this.biasPeriod;
            }
            for (const ch of this.channels) if (ch.next === tick) ch.clock(this.memory);
            if (tick === this.output || tick === this.captures[0].next || tick === this.captures[1].next) {
                this.mix(tick, audible);
            }
            this.schedule();
        }
    }
}
