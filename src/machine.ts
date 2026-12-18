import { frameTicks } from "./video.js";
import { Arm } from "./arm.js";
import { Bus, busy, hex, type Trace } from "./bus.js";

export class TickLimit extends Error {}

export class Machine {
    readonly arm9: Arm;
    readonly arm7: Arm;

    private constructor(readonly bus: Bus, image: Uint8Array) {
        const entry = bus.loadCard(image);
        this.arm9 = new Arm(9, entry.arm9, bus);
        this.arm7 = new Arm(7, entry.arm7, bus);
    }

    static directEntry(image: Uint8Array, trace?: Trace) {
        return new Machine(new Bus(trace), image);
    }

    private now = 0;
    get tick() { return this.now; }

    private ready(cpu: Arm) {
        const port = this.bus.io[cpu.id];
        if (port.halted && !port.wake && !port.activeDma) return Infinity;
        return Math.max(this.now, cpu.tick);
    }

    private advance(next: number, limit: number) {
        const tick = Math.min(next, this.bus.deadline, limit);
        if (tick === Infinity) throw new Error("Both processors halted with no scheduled event");
        this.now = tick;
        this.bus.advance(this.now);
    }

    // Device edges precede requests at the same tick. A waiting master wins a
    // retry tie, otherwise ARM9 goes first. DMA replaces only its own CPU slot.
    private schedule(limit: number) {
        const bus = this.bus;
        const nine = this.ready(this.arm9), seven = this.ready(this.arm7);
        if (Math.min(nine, seven) > this.now) {
            this.advance(Math.min(nine, seven), limit);
            return;
        }
        const cpu = nine < seven || (nine === seven && bus.waiting !== 7) ? this.arm9 : this.arm7;
        const io = bus.io[cpu.id], dma = io.activeDma;
        cpu.tick = this.now;
        if (io.wake) io.halted = false;
        const master = dma ? { id: cpu.id, dma: dma.index, tick: this.now, pc: cpu.pc, opcode: cpu.opcode } : cpu;
        bus.begin(master);
        try {
            if (!dma) cpu.step();
            else {
                if (dma.data === undefined) dma.data = bus.read(master, dma.address, dma.width);
                else {
                    bus.write(master, dma.address, dma.width, dma.data);
                    if (dma.finishWrite()) io.raise(8 + dma.index);
                }
                cpu.tick += 2;
            }
        } catch (err) {
            if (err !== busy) throw err;
            cpu.tick = bus.retryAt;
        } finally {
            cpu.tick = bus.finish(cpu.tick);
        }
        const next = Math.min(this.ready(this.arm9), this.ready(this.arm7), bus.deadline);
        if (next !== Infinity) this.advance(next, limit);
    }

    step() { this.schedule(Infinity); }

    runFrame() {
        const video = this.bus.video, frame = video.frame;
        this.runUntil(() => video.frame !== frame, frameTicks * 2);
        return video;
    }

    runUntil(done: (machine: Machine) => boolean, budget = 100_000) {
        const end = this.tick + budget;
        if (!Number.isSafeInteger(budget) || budget < 0 || !Number.isSafeInteger(end)) {
            throw new RangeError("Tick budget must be a nonnegative safe integer");
        }
        while (!done(this)) {
            if (this.tick >= end) {
                throw new TickLimit(`Timeout at tick ${this.tick} — ARM9 PC ${hex(this.arm9.pc)}, ARM7 PC ${hex(this.arm7.pc)}`);
            }
            this.schedule(end);
        }
    }
}
