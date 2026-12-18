import { frameTicks } from "./video.js";
import { Arm } from "./arm.js";
import type { InputSample } from "./peripherals.js";
import { Bus, busy, hex, type BootOptions, type SystemImages, type Trace } from "./bus.js";

export class TickLimit extends Error {}

export class Machine {
    readonly arm9: Arm;
    readonly arm7: Arm;

    private constructor(readonly bus: Bus, entry: { arm9: number; arm7: number }) {
        this.arm9 = new Arm(9, entry.arm9, bus);
        this.arm7 = new Arm(7, entry.arm7, bus);
    }

    static directEntry(image: Uint8Array, trace?: Trace) {
        const bus = new Bus(trace);
        return new Machine(bus, bus.loadCard(image));
    }

    static directBoot(image: Uint8Array, options: BootOptions = {}) {
        const bus = new Bus(options.trace, options);
        const machine = new Machine(bus, bus.loadCard(image, true));
        for (const arm of [machine.arm9, machine.arm7]) {
            const nine = arm.id === 9;
            arm.r[13] = nine ? 0x03003fc0 : 0x0380ffc0;
            arm.cpsr = 0xd2;
            arm.r[13] = nine ? 0x03003f80 : 0x0380ff80;
            arm.cpsr = 0xdf;
            arm.r[13] = nine ? 0x03002f7c : 0x0380fd80;
            arm.r[12] = arm.r[14] = arm.pc;
        }
        bus.cp15.write(9, 1, 0, 0x0300000a);
        bus.cp15.write(9, 1, 1, 0x20); // 32 KiB ITCM mirrored through the 32 MiB window
        bus.cp15.write(1, 0, 0, 0x52078);
        return machine;
    }

    static firmwareBoot(image: Uint8Array, system: SystemImages) {
        const bus = new Bus(system.trace, system);
        return new Machine(bus, bus.resetEntry(image, system));
    }

    setInput(sample: InputSample) { this.bus.peripherals.input(sample); }

    runTo(tick: number) {
        if (!Number.isSafeInteger(tick) || tick < this.tick) throw new RangeError("Invalid input timestamp");
        while (this.tick < tick) this.schedule(tick);
    }

    private now = 0;
    get tick() { return this.now + this.bus.peripherals.slept; }
    get sleeping() { return this.bus.peripherals.sleeping; }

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
        if (bus.peripherals.spi.off) throw new Error("Power management shut down the system");
        if (this.sleeping) {
            bus.peripherals.sleepUntil(this.tick, limit);
            return;
        }
        limit -= bus.peripherals.slept;
        const nine = this.ready(this.arm9), seven = this.ready(this.arm7);
        if (Math.min(nine, seven) > this.now) {
            this.advance(Math.min(nine, seven), limit);
            return;
        }
        const cpu = nine < seven || (nine === seven && bus.waiting !== 7) ? this.arm9 : this.arm7;
        const io = bus.io[cpu.id], dma = io.activeDma;
        cpu.tick = this.now;
        if (io.wake) {
            io.halted = false;
            io.flags &= ~io.waitMask;
            io.waitMask = 0;
        }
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
            if (err !== busy) {
                if (!dma) throw err;
                const where = `ARM${cpu.id} DMA${dma.index} tick ${this.tick} PC ${hex(cpu.pc)}`;
                throw new Error(`${where} at ${hex(dma.address)} — ${(err as Error).message}`, { cause: err });
            }
            cpu.tick = bus.retryAt;
        } finally {
            cpu.tick = bus.finish(cpu.tick);
        }
        if (this.sleeping) return;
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
