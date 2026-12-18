import { frameTicks } from "./video.js";
import { I } from "./armState.js";
import { Arm } from "./arm.js";
import type { Dma } from "./devices.js";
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
        const machine = new Machine(bus, bus.loadCard(image, true, options.save));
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
        while (this.tick < tick) this.schedule(tick, true);
    }

    private now = 0;
    get tick() { return this.now + this.bus.peripherals.slept; }
    get sleeping() { return this.bus.peripherals.sleeping; }

    private ready(cpu: Arm) {
        const port = this.bus.io[cpu.id];
        if (port.halted) {
            const wake = port.waitMask && (cpu.cpsr & I) ? port.ie & port.flags & port.waitMask : port.wake;
            if (!wake && !port.activeDma) return Infinity;
        }
        return Math.max(this.now, cpu.tick);
    }

    private advance(next: number, limit: number) {
        const deadline = this.bus.deadline, tick = Math.min(next, deadline, limit);
        if (tick === Infinity) throw new Error("Both processors halted with no scheduled event");
        this.now = tick;
        if (tick === deadline) this.bus.advance(tick);
    }

    // Device edges precede requests at the same tick. A waiting master wins a
    // retry tie, otherwise ARM9 goes first. DMA replaces only its own CPU slot.
    private schedule(limit: number, batch = false) {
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
        if (!dma && io.halted) {
            io.halted = false;
            // With IRQs masked there is no handler to acknowledge the request.
            if (cpu.cpsr & I) {
                io.flags &= ~io.waitMask;
                io.waitMask = 0;
            }
        }
        if (!batch || bus.tracing) this.issue(cpu, dma);
        else {
            const gx = bus.video.gx, bound = Math.min(limit, bus.nonGxDeadline);
            for (;;) {
                const stop = Math.min(bound, gx.deadline);
                if (dma) {
                    const until = Math.min(stop, cpu.id === 9 ? seven : nine);
                    do {
                        this.now = cpu.tick;
                        this.issue(cpu, dma);
                    } while (cpu.tick < until && !bus.reschedule && dma.active);
                } else if (seven === Infinity || nine === Infinity) this.runSolo(cpu, stop);
                else this.runPair(cpu, stop);

                // With ARM7 asleep, a GX-only edge can leave the same ARM9
                // master ready. Process it at its tick, preserving all ties,
                // stalls and arbitration changes for the outer scheduler.
                if (seven !== Infinity || bus.reschedule || cpu.tick !== gx.deadline ||
                    cpu.tick >= bound || (dma ? !dma.active : io.halted)) break;
                this.now = cpu.tick;
                const request = io.geometryRequest;
                gx.advance(this.now);
                if (request !== io.geometryRequest || io.geometryIrq) break;
            }
        }
        if (this.sleeping) return;
        this.advance(Math.min(this.ready(this.arm9), this.ready(this.arm7)), limit);
    }

    // Until a device edge, I/O or HALT, both CPUs keep their slots.
    // Preserve issue order, including the retry tie after a contested read.
    private runPair(cpu: Arm, stop: number) {
        const bus = this.bus, a = this.arm9, b = this.arm7;
        const peer = cpu === a ? b : a;
        if (bus.io[peer.id].halted) {
            this.issue(cpu);
            return;
        }
        let checkedPeer = false;
        for (;;) {
            this.now = cpu.tick;
            this.issue(cpu);
            if (bus.reschedule || bus.io[cpu.id].halted) return;
            const nine = Math.max(this.now, a.tick), seven = Math.max(this.now, b.tick);
            cpu = nine < seven || (nine === seven && bus.waiting !== 7) ? a : b;
            if (cpu.tick >= stop) return;
            if (!checkedPeer && cpu === peer) {
                // Querying activeDma can start a geometry burst. Do it
                // only when this processor actually owns the next slot.
                if (bus.io[cpu.id].activeDma) return;
                checkedPeer = true;
            }
            cpu.tick = Math.max(this.now, cpu.tick);
        }
    }

    private issue(cpu: Arm, dma?: Dma, stop = 0) {
        const bus = this.bus;
        const master = dma ? { id: cpu.id, dma: dma.index, tick: this.now, pc: cpu.pc, opcode: cpu.opcode } : cpu;
        bus.begin(master);
        try {
            if (!dma) cpu.step(stop);
            else {
                if (dma.data === undefined) dma.data = bus.read(master, dma.address, dma.width);
                else {
                    bus.write(master, dma.address, dma.width, dma.data);
                    if (dma.finishWrite()) bus.io[cpu.id].raise(8 + dma.index);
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
    }

    // Scratch space local to runSolo. Its contents are never guest state.
    readonly #registers = new Uint32Array(16);

    // With the other CPU asleep, only a device edge or an I/O operation
    // can introduce a new master. Never batch a trace or a debugger step.
    private runSolo(cpu: Arm, stop: number) {
        const bus = this.bus, io = bus.io[cpu.id], regs = this.#registers;
        let anchor = -1, at = 0, status = 0;
        for (;;) {
            const pc = cpu.pc;
            this.issue(cpu, undefined, stop);
            if (cpu.tick >= stop || bus.reschedule || io.halted) {
                this.now = cpu.issuedAt;
                return;
            }

            // Compare at the same instruction boundary after a back edge.
            // A visible store, cache fill, contested bus, exception or
            // bank change invalidates the observation. Stable status reads
            // remain valid only until the nearest scheduled event.
            if (!bus.repeatable) anchor = -1;
            else if (cpu.pc === anchor) {
                let i = 0;
                if (bus.stackRestored && cpu.cpsr === status) {
                    while (i < 16 && regs[i] === cpu.registers[i]) i++;
                }
                if (i === 16) {
                    const period = cpu.tick - at;
                    cpu.tick += Math.floor((stop - cpu.tick) / period) * period;
                    if (cpu.tick === stop) return;
                }
                anchor = -1;
            } else if (anchor < 0 && cpu.pc <= pc) {
                anchor = cpu.pc;
                at = cpu.tick;
                status = cpu.cpsr;
                regs.set(cpu.registers);
                bus.startLoop();
            }
            this.now = cpu.tick;
        }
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
