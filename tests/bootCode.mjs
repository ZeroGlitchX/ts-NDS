// Generated ARM words, assembled with Clang 21 for ARM946E-S and ARM7TDMI.
// Keep the mnemonics alongside the words so running the probe needs only Node.

export const code9 = [
    0xe3a08301, // mov r8, #0x04000000
    0xe59f9118, // ldr r9, =0x02002000
    0xe288ac01, // add r10, r8, #0x100
    0xe3a00902, // mov r0, #0x8000
    0xe1ca0ab0, // strh r0, [r10, #0xa0]
    0xe59f010c, // ldr r0, =0x04100010
    0xe58800b0, // str r0, [r8, #0xb0]
    0xe58890b4, // str r9, [r8, #0xb4]
    0xe59f0104, // ldr r0, =0xaf000001
    0xe58800b8, // str r0, [r8, #0xb8]
    0xe3a00a09, // mov r0, #0x9000
    0xe1a0e00f, // mov lr, pc
    0xea000030, // b .Lread
    0xe5990038, // ldr r0, [r9, #0x38]
    0xe7990180, // ldr r0, [r9, r0, lsl #3]
    0xe1a0e00f, // mov lr, pc
    0xea00002c, // b .Lread
    0xe3a00000, // mov r0, #0
    0xe58800b8, // str r0, [r8, #0xb8]
    0xe59f00dc, // ldr r0, =0x00840081
    0xe5880240, // str r0, [r8, #0x240]
    0xe2881a01, // add r1, r8, #0x1000
    0xe59f00d4, // ldr r0, =0x00010405
    0xe5880000, // str r0, [r8]
    0xe5810000, // str r0, [r1]
    0xe59f00cc, // ldr r0, =0x4084
    0xe1c800bc, // strh r0, [r8, #0xc]
    0xe1c100bc, // strh r0, [r1, #0xc]
    0xe3a00b21, // mov r0, #0x8400
    0xe1ca08b4, // strh r0, [r10, #0x84]
    0xe3a04406, // ldr r4, =0x06000000
    0xe3a05000, // mov r5, #0
    0xe3a06701, // mov r6, #0x40000
    0xe3a07641, // ldr r7, =0x04100000
    0xe3a00001, // mov r0, #1
    0xe5880208, // str r0, [r8, #0x208]
    0xe3a00008, // mov r0, #8
    0xe1c800b4, // strh r0, [r8, #4]
    // next:
    0xe5886210, // str r6, [r8, #0x210]
    0xef060000, // swi 0x60000
    0xe5970000, // ldr r0, [r7]
    0xe5886214, // str r6, [r8, #0x214]
    0xe0841080, // add r1, r4, r0, lsl #1
    0xe2892c02, // add r2, r9, #0x200
    0xe7922105, // ldr r2, [r2, r5, lsl #2]
    0xe1c120b0, // strh r2, [r1]
    0xe2855001, // add r5, r5, #1
    0xe5895400, // str r5, [r9, #0x400]
    0xe3550005, // cmp r5, #5
    0x1a000005, // bne .Lcontinue
    0xe3a00001, // mov r0, #1
    0xe5880210, // str r0, [r8, #0x210]
    0xef050000, // swi 0x50000
    0xe59f0060, // ldr r0, =0x8203
    0xe5880304, // str r0, [r8, #0x304]
    0xe3a04662, // ldr r4, =0x06200000
    // continue:
    0xe355000a, // cmp r5, #10
    0x1affffeb, // bne .Lnext
    0xe3a00000, // mov r0,#0
    0xe5880210, // str r0,[r8,#0x210]
    0xef060000, // swi 0x60000
    0xeafffffe, // b .
    // read:
    0xe1a01800, // mov r1, r0, lsl #16
    0xe38110b7, // orr r1, r1, #0xb7
    0xe58811a8, // str r1, [r8, #0x1a8]
    0xe3a01000, // mov r1, #0
    0xe58811ac, // str r1, [r8, #0x1ac]
    0xe3a014a1, // ldr r1, =0xa1000000
    0xe58811a4, // str r1, [r8, #0x1a4]
    // busy:
    0xe59811a4, // ldr r1, [r8, #0x1a4]
    0xe3110102, // tst r1, #0x80000000
    0x1afffffc, // bne .Lbusy
    0xe12fff1e, // bx lr
    // Literal pool
    0x02002000, 0x04100010, 0xaf000001, 0x00840081, 0x00010405, 0x00004084, 0x00008203
];

export const code7 = [
    0xe59f8110, // ldr r8, =0x04000100
    0xe59f9110, // ldr r9, =0x027ffcd8
    0xe3a00902, // mov r0, #0x8000
    0xe1c808b4, // strh r0, [r8, #0x84]
    0xe3a00501, // mov r0, #0x400000
    0xe5880110, // str r0, [r8, #0x110]
    0xe3a07000, // mov r7, #0
    // poll:
    0xe3a00030, // mov r0, #48
    0xef030000, // swi 0x30000
    0xe1d803b6, // ldrh r0, [r8, #0x36]
    0xe3100080, // tst r0, #0x80
    0x0a000003, // beq .Lpen
    0xef070000, // swi 0x70000
    0xe3a00501, // mov r0, #0x400000
    0xe5880114, // str r0, [r8, #0x114]
    0xeafffff6, // b .Lpoll
    // pen:
    0xe3100040, // tst r0, #0x40
    0x13a07000, // movne r7, #0
    0x1afffff3, // bne .Lpoll
    0xe3570000, // cmp r7, #0
    0x1afffff1, // bne .Lpoll
    0xe3a07001, // mov r7, #1
    0xe3a06000, // mov r6, #0
    0xe3a000d0, // mov r0, #0xd0
    0xe1a0e00f, // mov lr, pc
    0xea000007, // b .Lsample
    0xe1a05000, // mov r5, r0
    0xe3a06001, // mov r6, #1
    0xe3a00090, // mov r0, #0x90
    0xe1a0e00f, // mov lr, pc
    0xea000002, // b .Lsample
    0xe1850400, // orr r0, r5, r0, lsl #8
    0xe5880088, // str r0, [r8, #0x88]
    0xeaffffe4, // b .Lpoll
    // sample:
    0xe1a0a00e, // mov r10, lr
    0xe59f108c, // ldr r1, =0x8a01
    0xe1c81cb0, // strh r1, [r8, #0xc0]
    0xe1a0e00f, // mov lr, pc
    0xea000018, // b .Lbyte
    0xe3a00000, // mov r0,#0
    0xe1a0e00f, // mov lr, pc
    0xea000015, // b .Lbyte
    0xe1a04400, // mov r4, r0, lsl #8
    0xe59f1070, // ldr r1, =0x8201
    0xe1c81cb0, // strh r1, [r8, #0xc0]
    0xe3a00000, // mov r0,#0
    0xe1a0e00f, // mov lr, pc
    0xea00000f, // b .Lbyte
    0xe1800004, // orr r0, r0, r4
    0xe1a001a0, // mov r0, r0, lsr #3
    0xe0892086, // add r2, r9, r6, lsl #1
    0xe1d230b0, // ldrh r3, [r2]
    0xe1d210b6, // ldrh r1, [r2, #6]
    0xe0411003, // sub r1, r1, r3
    0xe0400003, // sub r0, r0, r3
    0xe0892006, // add r2, r9, r6
    0xe5d24004, // ldrb r4, [r2, #4]
    0xe5d2200a, // ldrb r2, [r2, #10]
    0xe0422004, // sub r2, r2, r4
    0xe0030290, // mul r3, r0, r2
    0xe1a00003, // mov r0, r3
    0xef090000, // swi 0x90000
    0xe0800004, // add r0, r0, r4
    0xe12fff1a, // bx r10
    // byte:
    0xe5c800c2, // strb r0, [r8, #0xc2]
    // wait:
    0xe1d81cb0, // ldrh r1, [r8, #0xc0]
    0xe3110080, // tst r1,#128
    0x1afffffc, // bne .Lwait
    0xe5d800c2, // ldrb r0, [r8, #0xc2]
    0xe12fff1e, // bx lr
    // Literal pool
    0x04000100, 0x027ffcd8, 0x00008a01, 0x00008201
];
