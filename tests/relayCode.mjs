// Generated with Clang 21. Node needs only the words and no ARM toolchain.

export const code9 = [
    // ARM9 sets up two direct-color layers and two 16x16 objects.
    // start:
    0xe3a08301, // mov r8, #0x04000000
    0xe59f9320, // ldr r9, =0x02070000
    0xe3a0a407, // mov r10, #0x07000000
    0xe59f031c, // ldr r0, =0x00848981
    0xe5880240, // str r0, [r8, #0x240]
    0xe3a00082, // mov r0, #0x82
    0xe5c80244, // strb r0, [r8, #0x244]
    0xe59f0310, // ldr r0, =0x02000400
    0xe3a01662, // mov r1, #0x06200000
    0xe3a02a06, // mov r2, #0x6000
    0xef0c0000, // swi 0xc0000
    0xe59f0304, // ldr r0, =0x02018400
    0xe3a01406, // mov r1, #0x06000000
    0xef0c0000, // swi 0xc0000
    0xe59f02fc, // ldr r0, =0x02030400
    0xe59f12fc, // ldr r1, =0x06020000
    0xef0c0000, // swi 0xc0000
    0xe59f02f8, // ldr r0, =0x02060400
    0xe3a01519, // mov r1, #0x06400000
    0xe3a02040, // mov r2, #64
    0xef0c0000, // swi 0xc0000
    0xe59f02ec, // ldr r0, =0x02060500
    0xe59f12ec, // ldr r1, =0x05000200
    0xe3a02008, // mov r2, #8
    0xef0c0000, // swi 0xc0000
    0xe3a01c02, // mov r1, #0x200
    0xe3a02b01, // mov r2, #0x400
    // hide:
    0xe2522008, // subs r2, r2, #8
    0xe18a10b2, // strh r1, [r10, r2]
    0x1afffffc, // bne hide
    0xe3a00004, // mov r0, #4
    0xe1ca00bc, // strh r0, [r10, #12]
    0xe3a00008, // mov r0, #8
    0xe1c800b4, // strh r0, [r8, #4]
    0xe3a00001, // mov r0, #1
    0xe5880210, // str r0, [r8, #0x210]
    0xe5880208, // str r0, [r8, #0x208]
    0xe2883a01, // add r3, r8, #0x1000
    0xe59f02b0, // ldr r0, =0x10405
    0xe5830000, // str r0, [r3]
    0xe5880000, // str r0, [r8]
    0xe59f02a8, // ldr r0, =0x4084
    0xe1c300bc, // strh r0, [r3, #12]
    0xe1c800bc, // strh r0, [r8, #12]
    // Read the best score at EEPROM address zero.
    0xe59f32a0, // ldr r3, =0x040001a0
    0xe59f22a0, // ldr r2, =0xa040
    0xe3a00003, // mov r0, #3
    0xe1a0e00f, // mov lr, pc
    0xea000092, // b spi
    0xe3a00000, // mov r0, #0
    0xe1a0e00f, // mov lr, pc
    0xea00008f, // b spi
    0xe3a00000, // mov r0, #0
    0xe1a0e00f, // mov lr, pc
    0xea00008c, // b spi
    0xe3c22040, // bic r2, r2, #64
    0xe3a00000, // mov r0, #0
    0xe1a0e00f, // mov lr, pc
    0xea000088, // b spi
    0xe3500008, // cmp r0, #8
    0x83a07000, // movhi r7, #0
    0x91a07000, // movls r7, r0
    0xe3a00000, // mov r0, #0
    0xe1c300b0, // strh r0, [r3]
    0xea000054, // b best
    // VBlank. ARM7 posts the calibrated pen position or -1 in shared RAM.
    // frame:
    0xef050000, // swi 0x50000
    0xe5980130, // ldr r0, [r8, #0x130]
    0xe1e00000, // mvn r0, r0
    0xe5991000, // ldr r1, [r9]
    0xe3560008, // cmp r6, #8
    0x0a000079, // beq won
    0xe3560000, // cmp r6, #0
    0xaa00000b, // bge steer
    0xe3710001, // cmn r1, #1
    0x03100009, // tsteq r0, #9
    0x0afffff4, // beq frame
    0xe3a04080, // mov r4, #128
    0xe3a05060, // mov r5, #96
    0xe3a06000, // mov r6, #0
    0xe5896004, // str r6, [r9, #4]
    0xe59f0218, // ldr r0, =0x11415
    0xe5880000, // str r0, [r8]
    0xe59f0214, // ldr r0, =0x4884
    0xe1c800bc, // strh r0, [r8, #12]
    0xea000053, // b target
    // steer:
    0xe3100010, // tst r0, #16
    0x12844003, // addne r4, r4, #3
    0xe3100020, // tst r0, #32
    0x12444003, // subne r4, r4, #3
    0xe3100040, // tst r0, #64
    0x12455003, // subne r5, r5, #3
    0xe3100080, // tst r0, #128
    0x12855003, // addne r5, r5, #3
    0xe3710001, // cmn r1, #1
    0x120140ff, // andne r4, r1, #255
    0x11a05421, // movne r5, r1, lsr #8
    0xe3540008, // cmp r4, #8
    0xb3a04008, // movlt r4, #8
    0xe35400f8, // cmp r4, #248
    0xc3a040f8, // movgt r4, #248
    0xe3550008, // cmp r5, #8
    0xb3a05008, // movlt r5, #8
    0xe35500b8, // cmp r5, #184
    0xc3a050b8, // movgt r5, #184
    0xe044000b, // sub r0, r4, r11
    0xe045100c, // sub r1, r5, r12
    0xe0020090, // mul r2, r0, r0
    0xe0232191, // mla r3, r1, r1, r2
    0xe35300c4, // cmp r3, #196
    0x8a00003e, // bhi draw
    // Fill one lamp at x=36+24*score, y=148. Update ARM7's note counter.
    0xe59f01a8, // ldr r0, =0x06212848
    0xe0861086, // add r1, r6, r6, lsl #1
    0xe0800201, // add r0, r0, r1, lsl #4
    0xe59f11a0, // ldr r1, =0xa7ffa7ff
    0xe3a02008, // mov r2, #8
    // lamp:
    0xe3a03000, // mov r3, #0
    // row:
    0xe7801003, // str r1, [r0, r3]
    0xe2833004, // add r3, r3, #4
    0xe3530020, // cmp r3, #32
    0x1afffffb, // bne row
    0xe2800c02, // add r0, r0, #512
    0xe2522001, // subs r2, r2, #1
    0x1afffff7, // bne lamp
    0xe2866001, // add r6, r6, #1
    0xe5896004, // str r6, [r9, #4]
    0xe1560007, // cmp r6, r7
    0xda000027, // ble check
    // WREN, then a page write with chip select released on the score.
    0xe1a07006, // mov r7, r6
    0xe59f3150, // ldr r3, =0x040001a0
    0xe3a02a0a, // mov r2, #0xa000
    0xe3a00006, // mov r0, #6
    0xe1a0e00f, // mov lr, pc
    0xea00003e, // b spi
    0xe3822040, // orr r2, r2, #64
    0xe3a00002, // mov r0, #2
    0xe1a0e00f, // mov lr, pc
    0xea00003a, // b spi
    0xe3a00000, // mov r0, #0
    0xe1a0e00f, // mov lr, pc
    0xea000037, // b spi
    0xe3a00000, // mov r0, #0
    0xe1a0e00f, // mov lr, pc
    0xea000034, // b spi
    0xe3c22040, // bic r2, r2, #64
    0xe1a00007, // mov r0, r7
    0xe1a0e00f, // mov lr, pc
    0xea000030, // b spi
    0xe3a00000, // mov r0, #0
    0xe1c300b0, // strh r0, [r3]
    0xe3e00001, // mvn r0, #1
    // best:
    // Thin teal marks below the lamps survive a reset.
    0xe5897008, // str r7, [r9, #8]
    0xe3a01000, // mov r1, #0
    0xe59f2108, // ldr r2, =0x06214448
    0xe59f3108, // ldr r3, =0xf387f387
    // bar:
    0xe1510007, // cmp r1, r7
    0xaa000007, // bge done
    0xe3a0c000, // mov r12, #0
    // dot:
    0xe782300c, // str r3, [r2, r12]
    0xe28cc004, // add r12, r12, #4
    0xe35c0020, // cmp r12, #32
    0x1afffffb, // bne dot
    0xe2822030, // add r2, r2, #48
    0xe2811001, // add r1, r1, #1
    0xeafffff5, // b bar
    // done:
    0xe3700002, // cmn r0, #2
    0x13e06000, // mvnne r6, #0
    0x1affff99, // bne frame
    // check:
    0xe3560008, // cmp r6, #8
    0x0a00000e, // beq complete
    // target:
    0xe59f00cc, // ldr r0, =0x02060520
    0xe7d0b086, // ldrb r11, [r0, r6, lsl #1]
    0xe2800001, // add r0, r0, #1
    0xe7d0c086, // ldrb r12, [r0, r6, lsl #1]
    // draw:
    0xe2440008, // sub r0, r4, #8
    0xe3800901, // orr r0, r0, #0x4000
    0xe2451008, // sub r1, r5, #8
    0xe1810800, // orr r0, r1, r0, lsl #16
    0xe58a0000, // str r0, [r10]
    0xe24b0008, // sub r0, r11, #8
    0xe3800901, // orr r0, r0, #0x4000
    0xe24c1008, // sub r1, r12, #8
    0xe1810800, // orr r0, r1, r0, lsl #16
    0xe58a0008, // str r0, [r10, #8]
    0xeaffff88, // b frame
    // complete:
    0xe59f0068, // ldr r0, =0x10405
    0xe5880000, // str r0, [r8]
    0xe59f008c, // ldr r0, =0x02048400
    0xe3a01406, // mov r1, #0x06000000
    0xe3a02a06, // mov r2, #0x6000
    0xef0c0000, // swi 0xc0000
    0xe59f0054, // ldr r0, =0x4084
    0xe1c800bc, // strh r0, [r8, #12]
    0xeaffff7f, // b frame
    // won:
    0xe3100008, // tst r0, #8
    0x0affff7d, // beq frame
    0xeaffff3b, // b start
    // spi:
    0xe1c320b0, // strh r2, [r3]
    0xe1c300b2, // strh r0, [r3, #2]
    // wait:
    0xe1d310b0, // ldrh r1, [r3]
    0xe3110080, // tst r1, #128
    0x1afffffc, // bne wait
    0xe5d30002, // ldrb r0, [r3, #2]
    0xe12fff1e, // bx lr
    // Literal pool
    0x02070000, 0x00848981, 0x02000400, 0x02018400, 0x02030400, 0x06020000,
    0x02060400, 0x02060500, 0x05000200, 0x00010405, 0x00004084, 0x040001a0,
    0x0000a040, 0x00011415, 0x00004884, 0x06212848, 0xa7ffa7ff, 0x06214448,
    0xf387f387, 0x02060520, 0x02048400,
];

export const code7 = [
    // ARM7 clocks the stylus and a short panned PSG tone on channel 8.
    0xe59f815c, // ldr r8, =0x04000100
    0xe59f915c, // ldr r9, =0x027ffcd8
    0xe59fb15c, // ldr r11, =0x02070000
    0xe2481c01, // sub r1, r8, #256
    0xe3a00008, // mov r0, #8
    0xe1c100b4, // strh r0, [r1, #4]
    0xe3a00001, // mov r0, #1
    0xe5810210, // str r0, [r1, #0x210]
    0xe5810208, // str r0, [r1, #0x208]
    0xe59f0144, // ldr r0, =0x807f
    0xe5810500, // str r0, [r1, #0x500]
    0xe3e07000, // mvn r7, #0
    0xe58b7000, // str r7, [r11]
    0xe58b7004, // str r7, [r11, #4]
    0xe3a0c000, // mov r12, #0
    // frame:
    0xef050000, // swi 0x50000
    0xe59b0004, // ldr r0, [r11, #4]
    0xe1500007, // cmp r0, r7
    0x0a00000d, // beq decay
    0xe1a07000, // mov r7, r0
    0xe3a00000, // mov r0, #0
    0xe5880380, // str r0, [r8, #0x380]
    0xe3770001, // cmn r7, #1
    0x0a00000c, // beq touch
    0xe3a00a0f, // ldr r0, =0xf000
    0xe0800407, // add r0, r0, r7, lsl #8
    0xe5880388, // str r0, [r8, #0x388]
    0xe3170001, // tst r7, #1
    0x059f00fc, // ldreq r0, =0xe3100016
    0x159f00fc, // ldrne r0, =0xe3700016
    0xe5880380, // str r0, [r8, #0x380]
    0xe3a0c00a, // mov r12, #10
    0xea000003, // b touch
    // decay:
    0xe35c0000, // cmp r12, #0
    0x0a000001, // beq touch
    0xe25cc001, // subs r12, r12, #1
    0x0588c380, // streq r12, [r8, #0x380]
    // touch:
    0xe1d803b6, // ldrh r0, [r8, #0x36]
    0xe3100040, // tst r0, #64
    0x13e00000, // mvnne r0, #0
    0x1a000009, // bne send
    0xe3a06000, // mov r6, #0
    0xe3a000d0, // mov r0, #0xd0
    0xe1a0e00f, // mov lr, pc
    0xea000007, // b sample
    0xe1a05000, // mov r5, r0
    0xe3a06001, // mov r6, #1
    0xe3a00090, // mov r0, #0x90
    0xe1a0e00f, // mov lr, pc
    0xea000002, // b sample
    0xe1850400, // orr r0, r5, r0, lsl #8
    // send:
    0xe58b0000, // str r0, [r11]
    0xeaffffd9, // b frame
    // Same SPI and two-point calibration routine as the boot test.
    // sample:
    0xe1a0a00e, // mov r10, lr
    0xe59f109c, // ldr r1, =0x8a01
    0xe1c81cb0, // strh r1, [r8, #0xc0]
    0xe1a0e00f, // mov lr, pc
    0xea000018, // b byte
    0xe3a00000, // mov r0, #0
    0xe1a0e00f, // mov lr, pc
    0xea000015, // b byte
    0xe1a04400, // mov r4, r0, lsl #8
    0xe59f1080, // ldr r1, =0x8201
    0xe1c81cb0, // strh r1, [r8, #0xc0]
    0xe3a00000, // mov r0, #0
    0xe1a0e00f, // mov lr, pc
    0xea00000f, // b byte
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
    0xe3110080, // tst r1, #128
    0x1afffffc, // bne wait
    0xe5d800c2, // ldrb r0, [r8, #0xc2]
    0xe12fff1e, // bx lr
    // Literal pool
    0x04000100, 0x027ffcd8, 0x02070000, 0x0000807f, 0xe3100016, 0xe3700016, 0x00008a01, 0x00008201
];
