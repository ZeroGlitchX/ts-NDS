import { Arm } from "./arm.js";
import { Bus, hex, type Trace } from "./bus.js";

export class TickLimit extends Error {}

export class Machine {
    readonly arm9: Arm;
    readonly arm7: Arm;

    private constructor(readonly bus: Bus, image: Uint8Array) {
        const entry = bus.loadCard(image);
        this.arm9 = new Arm(9, entry.arm9);
        this.arm7 = new Arm(7, entry.arm7);
    }

    static directEntry(image: Uint8Array, trace?: Trace) {
        return new Machine(new Bus(trace), image);
    }

    get tick() { return Math.min(this.arm9.tick, this.arm7.tick); }

    // Earliest ready CPU, ARM9 first on ties. Instruction slots are provisional
    // until bus waits, pipeline hazards and device deadlines are modeled.
    step() {
        const next = this.arm9.tick <= this.arm7.tick ? this.arm9 : this.arm7;
        next.step(this.bus);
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
            this.step();
        }
    }
}
