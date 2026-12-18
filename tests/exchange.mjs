import { Machine, TickLimit } from "../dist/machine.js";
import { fixture } from "./fixture.mjs";

export const resultAddress = 0x02001000;

// ARM words assembled for ARM946E-S and ARM7TDMI. Everything from here to the
// final loops, including polling, runs as guest code. The literal pools follow.
export function exchangeCard({ sender = true } = {}) {
    const arm9 = [
        0xe59f0038,                         // LDR  r0, ipc
        sender ? 0xe3a01902 : 0xe3a01000,   // MOV  r1, #0x8000 (or 0)
        0xe1c010b4,                         // STRH r1, [r0, #4]
        0xe1d010b0,                         // ready: LDRH r1, [r0]
        0xe3110001,                         // TST  r1, #1
        0x0afffffc,                         // BEQ  ready
        0xe3a01029,                         // MOV  r1, #41
        0xe5801008,                         // STR  r1, [r0, #8]
        0xe1d010b4,                         // reply: LDRH r1, [r0, #4]
        0xe3110c01,                         // TST  r1, #0x100
        0x1afffffc,                         // BNE  reply
        0xe3a02641,                         // MOV  r2, #0x04100000
        0xe5921000,                         // LDR  r1, [r2]
        0xe59f3008,                         // LDR  r3, result
        0xe5831000,                         // STR  r1, [r3]
        0xeafffffe,                         // B    .
        0x04000180, resultAddress
    ];
    const arm7 = [
        0xe59f002c, // LDR  r0, ipc
        0xe3a01902, // MOV  r1, #0x8000
        0xe1c010b4, // STRH r1, [r0, #4]
        0xe3a01c01, // MOV  r1, #0x100
        0xe1c010b0, // STRH r1, [r0]
        0xe1d010b4, // request: LDRH r1, [r0, #4]
        0xe3110c01, // TST  r1, #0x100
        0x1afffffc, // BNE  request
        0xe3a02641, // MOV  r2, #0x04100000
        0xe5921000, // LDR  r1, [r2]
        0xe2811001, // ADD  r1, r1, #1
        0xe5801008, // STR  r1, [r0, #8]
        0xeafffffe, // B    .
        0x04000180
    ];
    return fixture({ code9: arm9, code7: arm7 });
}

export function runExchange(image, trace) {
    const machine = Machine.directEntry(image, trace);
    const { arm9, arm7 } = machine;
    try {
        machine.runUntil(() => arm9.pc === 0x0200003c && arm7.pc === 0x03800030 &&
            arm9.opcode === 0xeafffffe && arm7.opcode === 0xeafffffe);
    } catch (error) {
        if (!(error instanceof TickLimit)) throw error;
        // Only the test harness knows the program's poll loops.
        let stage = "completion";
        if (arm9.pc >= 0x0200000c && arm9.pc <= 0x02000014) stage = "ARM9 waiting for ARM7 ready";
        else if (arm7.pc >= 0x03800014 && arm7.pc <= 0x0380001c) stage = "ARM7 waiting for request";
        else if (arm9.pc >= 0x02000020 && arm9.pc <= 0x02000028) stage = "ARM9 waiting for reply";
        return { machine, timeout: error.message + " — " + stage };
    }
    return { machine, timeout: null };
}
