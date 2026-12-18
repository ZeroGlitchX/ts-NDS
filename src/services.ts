import { I } from "./armState.js";
import type { Arm } from "./arm.js";
import { crc16 } from "./card.js";

// A guest IRQ handler acknowledges IF and ORs the serviced bits into
// the BIOS check word. Only the latter belongs to IntrWait.
function consumeInterrupt(cpu: Arm, mask: number) {
    const address = cpu.id === 7 ? 0x0380fff8 :
        ((cpu.bus.cp15.read(9, 1, 0)! & ~0xfff) + 0x3ff8) >>> 0;
    const flags = cpu.bus.read(cpu, address, 32);
    if (!(flags & mask)) return false;
    cpu.bus.write(cpu, address, 32, flags & ~mask);
    return true;
}

export function resumeWait(cpu: Arm) {
    const io = cpu.bus.io[cpu.id];
    if (consumeInterrupt(cpu, io.waitMask)) io.waitMask = 0;
    else io.halted = true;
}

// Small direct-boot BIOS substitutes. Raw instruction probes and BIOS reset
// still vector through the ARM exception path. Return additional CPU cycles.
export function service(cpu: Arm, number: number) {
    const { bus, r, id } = cpu;
    bus.synchronize();
    const io = bus.io[id];
    switch (number) {
        case 3: { // WaitByLoop
            const loops = Math.max(1, r[0] | 0);
            r[0] = 0;
            return loops * 4;
        }
        case 4: case 5: { // IntrWait / VBlankIntrWait
            const flags = number === 5 ? 1 : r[1], discard = number === 5 || !!r[0];
            if (cpu.cpsr & I) {
                // Retain polling for bare direct-boot programs without IRQ handlers.
                if (discard) io.flags &= ~flags;
            } else {
                io.ime = 1;
                // ARM9 always waits for at least one IRQ, even with discard off.
                if (discard) consumeInterrupt(cpu, flags);
                else if (id === 7 && consumeInterrupt(cpu, flags)) return 0;
            }
            io.waitMask = flags;
            io.halted = true;
            return 0;
        }
        case 6:
            io.halted = true;
            return 0;
        case 7:
            if (id !== 7) break;
            bus.peripherals.enterSleep();
            return 0;
        case 8: // SoundBias
            if (id !== 7) break;
            return bus.sound.rampBias(cpu.tick, !!r[0], r[1]);
        case 9: { // Div
            const a = r[0] | 0, b = r[1] | 0;
            if (!b) throw new Error("BIOS Div by zero");
            r[0] = Math.trunc(a / b);
            r[1] = a % b;
            r[3] = Math.abs(r[0] | 0);
            return 0;
        }
        case 11: case 12: { // CpuSet / CpuFastSet
            const bytes = number === 12 || r[2] & 0x04000000 ? 4 : 2;
            const width = bytes === 4 ? 32 : 16, count = r[2] & 0x1fffff;
            const fill = r[2] & 0x01000000;
            let src = (r[0] & -bytes) >>> 0, dst = (r[1] & -bytes) >>> 0, data = 0;
            for (let i = 0; i < count; i++) {
                if (!fill || !i) data = bus.read(cpu, src, width);
                bus.write(cpu, dst, width, data);
                if (!fill) src += bytes;
                dst += bytes;
            }
            return count;
        }
        case 13:
            r[0] = Math.floor(Math.sqrt(r[0]));
            return 0;
        case 14: {
            const n = r[2];
            if ((r[1] | n) & 1 || n > 0x400000) throw new Error("Invalid BIOS GetCRC16 range");
            const bytes = new Uint8Array(n);
            for (let i = 0; i < n; i += 2) {
                const word = bus.read(cpu, r[1] + i, 16);
                bytes[i] = word;
                bytes[i + 1] = word >>> 8;
            }
            r[0] = crc16(bytes, r[0] & 0xffff);
            if (n) r[3] = bytes[n - 2] | bytes[n - 1] << 8;
            return n / 2;
        }
        // ARM7 audio services. Generate approximations from the documented
        // table domains and the mixer's four volume dividers.
        case 0x1a:
            if (id !== 7 || r[0] > 63) break;
            r[0] = Math.floor(32768 * Math.sin(r[0] * Math.PI / 128));
            return 0;
        case 0x1b:
            if (id !== 7 || r[0] > 767) break;
            r[0] = Math.round(65536 * (2 ** (r[0] / 768) - 1));
            return 0;
        case 0x1c: {
            if (id !== 7 || r[0] > 723) break;
            const db = r[0] - 723;
            const divider = db < -240 ? 16 : db < -120 ? 4 : db < -60 ? 2 : 1;
            r[0] = Math.min(127, Math.round(127 * divider * 10 ** (db / 200)));
            return 0;
        }
        case 15:
            r[0] = 0;
            return 0;
    }
    throw new Error("Unsupported direct-boot SWI 0x" + number.toString(16).padStart(2, "0"));
}

// Our own short ARM trampolines for the direct-boot profile. The CPU executes
// each word, so stack accesses, guest handler fetches and IRQ return still
// use the instruction decoder and the normal bus. No BIOS image is required.
const save = 0xe92d500f; // stmdb sp!, {r0-r3, r12, lr}
const dispatch = [
    0xe1a0e00f, // mov lr, pc
    0xe510f004, // ldr pc, [r0, #-4]
    0xe8bd500f, // ldmia sp!, {r0-r3, r12, lr}
    0xe25ef004  // subs pc, lr, #4
];
const irq7 = [save, 0xe3a00301, ...dispatch]; // mov r0, #0x04000000
const irq9 = [
    save,
    0xee190f11, // mrc p15, 0, r0, c9, c1, 0
    0xe3c0003f, // bic r0, r0, #63
    0xe2800901, // add r0, r0, #0x4000
    ...dispatch
];

export function irqInstruction(id: 7 | 9, pc: number) {
    const offset = pc - (id === 9 ? 0xffff0000 : 0);
    if (offset === 0x18) return 0xea000038; // branch to vector base + 0x100
    if (offset >= 0x100 && offset < 0x120) return (id === 9 ? irq9 : irq7)[(offset - 0x100) / 4];
    return undefined;
}
