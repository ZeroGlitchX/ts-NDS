# Original DS hardware and verification

[Console preview](../README.md) · [Milestones](PLAN.md)

## Target and evidence

The first board is the retail Nintendo DS **NTR-001** in native DS mode. Nintendo [dates the original DS to 2004 and the 2DS to 2013](https://press.nintendo.com/CompanyHistory). The [2DS belongs to the 3DS family](https://www.nintendo.com/en-gb/Hardware/Nintendo-3DS-Family/Nintendo-2DS/Nintendo-2DS-796712.html). Its ability to run most older DS software is backward compatibility. Its native execution environment includes ARM11 application cores and a PICA GPU, described in [3dbrew’s hardware notes](https://3dbrew.org/wiki/Hardware). A 2DS core would be a separate project.

Use the following sources to separate product specifications, component behavior, DS integration and experiments. The public Nintendo manuals cover the visible hardware. I/O details below come from community documentation and require checks on a retail machine.

| Reference | What to check |
| --- | --- |
| Nintendo [DS specifications](https://www.nintendo.co.jp/ds/spec/index.html), NTR-001 column, and [Operations Manual 0705/FUG/NTR-HW](https://www.nintendo.com/eu/media/downloads/support_1/nintendo_ds_19/NDS_Manual_UK_DE_FR.pdf#page=4), English section 2, printed pp. 8–9 | CPU families, two displays, lower stylus sensor, controls, microphone, ports and speakers. Distinguish the DS Lite column. |
| Arm [ARM Architecture Reference Manual](https://documentation-service.arm.com/static/5f8dacc8f86e16515cdb865a), DDI 0100I, chapters A3–A5 | ARM conditions, instruction encodings, rotated immediates and addressing modes. Limit operations to those defined for the target CPU. |
| Arm [ARM946E-S Technical Reference Manual](https://documentation-service.arm.com/static/5e8e3ee588295d1e18d3aa82), DDI 0201D, sections 1.1 and 2.1, chapters 3–5 | ARM9 programmer’s model, cache behavior, protection regions, TCM configuration and CP15. The DS determines the fitted memories. |
| Arm [ARM7TDMI Technical Reference Manual](https://documentation-service.arm.com/static/5f4786a179ff4c392c0ff819), r4p1, DDI 0210C, chapter 2 | ARMv4T state, register banking, exception vectors and Thumb transitions. Check any code reused from ts-GBA against this baseline. |
| Texas Instruments [TSC2046 data sheet](https://www.ti.com/lit/ds/symlink/tsc2046.pdf#page=15), SBAS265G, tables 3–4 and figure 10 | Serial control byte, channel selection, conversion width, power states and PENIRQ. Check the actual wiring and calibration on the NTR board. |
| Martin Korth, [GBATEK](https://problemkaputt.de/gbatek.htm), DS Technical Data, DS Memory Maps, DS Display Dimensions / Timings, DS Power Control and DS 3D Final 2D Output | Working memory sizes, LCD clock model, routing and engine A composition. Treat uncertain or model-specific notes as hypotheses. |
| [GBATEK](https://problemkaputt.de/gbatek.htm), DS Cartridge Header, DS Inter Process Communication, EXTKEYIN and DS Touch Screen Controller | Card offsets, two FIFO directions, pen signal and ARM7 SPI. Search by the register names below. |

## Preview boundary

The browser uses [card inspection](../src/card.ts) and [button and stylus samples](../src/inputState.ts). The headless [machine](../src/machine.ts) runs the generated test separately in Node. [Standby art](../src/standby.ts) draws *Valley lights* once and splits it across the two native canvases. The [host](../src/main.ts) supplies a stereo test through Web Audio. Neither operation advances machine time. The diagram in the README labels the target hardware separately from these preview features.

[Controller profiles](../src/gamepads.ts) map browser button and axis codes to positive host bits. [Setup](../src/padSetup.ts) edits a draft until Apply. [Input](../src/input.ts) merges independent keyboard, pointer and gamepad sources so releasing one source leaves another held. [Stylus handling](../src/stylus.ts) accepts one owner until release, cancellation or focus loss. All settings use the `ts-nds:` prefix. A storage failure leaves the session usable.

### Card checks

Read the NTR header as little-endian data. Title and code start at `0x00` and `0x0C`. Unit code `0x12` accepts 0 for DS or 2 for a DS-compatible enhanced image. Reject 3 for DSi-only. Each 16-byte record at `0x20` and `0x30` contains ROM offset, entry address, RAM destination and byte count. Verify the CRC at `0x15E` over bytes `0x000–0x15D` using reflected polynomial `0xA001` and initial value `0xFFFF`. A header CRC cannot detect damaged program data.

[Generated fixtures](../tests/fixture.mjs) require no logo or firmware. The current check requires nonempty program extents starting outside the 512-byte header and ending inside the file. It accepts trimmed files. The direct-entry loader additionally checks both program destinations and entries before copying either binary. RAM sizes come from the board profile.

## Proposed machine model

The core compiles as strict TypeScript without DOM types. The following table describes the full hardware target. The [Milestone 1 experiment](#first-experiment) defines the implemented subset. Use separate CPU state, address decoding and bus arbitration. The ARM7 instruction set overlaps the GBA project. Its DS peripherals, interrupts, reset environment and clocks require their own tests. Share instruction semantics only where the architecture versions agree.

| Owner | Initial model and test points |
| --- | --- |
| ARM9 | ARM946E-S, ARMv5TE, nominal 67 MHz. Model CP15, 32 KiB instruction TCM, 16 KiB data TCM, 8 KiB instruction cache and 4 KiB data cache. Confirm DMA sees physical memory independently of dirty cache lines. |
| ARM7 | ARM7TDMI, ARMv4T, nominal 33.5 MHz. Own 64 KiB private WRAM, SPI, touch, audio and clock interfaces. Model each CPU’s timer, DMA and interrupt registers separately. |
| Shared memory | 4 MiB main RAM at `0x02000000`, 32 KiB shared work RAM with WRAMCNT assignment and per-CPU mirrors. ARM7 private RAM starts at `0x03800000`. Log contested grants and stalled accesses. |
| Communication and media | IPCSYNC exchanges nibbles. Each direction has a 16-word IPC FIFO. Track ownership of Slot-1 card commands and a separate save device interface. No media is embedded in the browser app. |
| Graphics | 656 KiB of VRAM across banks A–I. Map by VRAMCNT and CPU view. Model two 2D engines, one 3D pipeline, capture, palettes and OAM. |
| Audio | 16 timer-driven voices supporting PCM and ADPCM, with PSG and noise on selected channels, two capture units and an ARM7 mixer. Timestamp native output before host resampling. |

### Scheduling

Use an integer ARM9-cycle timeline for the initial model. In the working ratio, one ARM7 clock spans two ticks. GBATEK gives a nominal 33,513,982 Hz base clock and six base clocks per LCD dot. The normal raster is 355 dots × 263 lines, of which 256 × 192 are visible. That gives 2,130 base clocks per line, 560,190 per frame or **1,120,380 ARM9 ticks** per frame, about **59.826 Hz**. These are derived targets. Record measured blanking, IRQ and DMA edges independently of the visible rectangle.

Advance to the next observable transfer or device deadline. Stop a CPU at a shared access that could race another master. Distinguish instruction cost, stalled bus cycles and device clocks. Use one deterministic ordering for equal timestamps, record it and test it against hardware. Keep RTC and audio phase across boundaries. Browser callbacks may skip presenting an image without changing which guest events execute.

### Display and input

Route engine A and B outputs through ARM9 `POWCNT1` at `0x04000304`. Bit 15 chooses whether A drives the lower or upper screen. The 3D result can enter A as BG0. Swapping the LCD destinations leaves the touch sensor fixed. Exercise this by drawing distinct test grids on both screens, swapping, then touching the same lower corner.

The preview packs the low ten controls in KEYINPUT order and places X/Y in host bits 10/11. Convert to active-low `KEYINPUT` at `0x04000130`. On ARM7 `EXTKEYIN` at `0x04000136`, X/Y occupy bits 0/1, pen down is active low on bit 6 and lid closed sets bit 7. The open, idle preview reports `0x03FF` and `0x007F`. Inspect `.handheld` data attributes `data-keyinput` and `data-extkeyin` while holding buttons. The one-piece preview keeps the emulated lid signal open.

The bottom canvas gives integer LCD coordinates. An eventual SPI device must generate raw converter samples using firmware calibration. Preserve conversion latency, channel selection, pen release between reads and IRQ enable state. Validate center, corners, drag outside the glass and pen-up separately.

## First experiment

Run `npm run trace` to execute the [generated programs](../tests/exchange.mjs) and print their transfers. [The loader](../src/bus.ts) checks the header and copies two word-aligned ARM binaries into fresh RAM.

| CPU | File offset | Load and entry | Program and literal pool | Final branch |
| --- | --- | --- | --- | --- |
| ARM9 | `0x4000` | `0x02000000` | 72 bytes | `0x0200003C` |
| ARM7 | `0x8000` | `0x03800000` | 56 bytes | `0x03800030` |

Both CPUs can access the 4 MiB main RAM window. Only ARM7 can access the private 64 KiB window. Programs must fit wholly within one implemented window, have distinct destination ranges and contain a complete instruction at the entry address. Address arithmetic stays wide while checking ranges. RAM mirrors, shared bank assignment and other execution regions remain for Milestone 2.

`Machine.directEntry` bypasses the firmware. Both register files start with R0–R14 zero and CPSR `0xD3` (Supervisor, ARM state, IRQ and FIQ masked). PC comes from each header descriptor. RAM starts cleared, both FIFOs start empty and disabled, and caches and TCM are absent. Cold reset will require separate verification.

The [ARM interpreter](../src/arm.ts) supports AL, EQ and NE, signed branch displacements, immediate MOV, ADD and TST, and aligned immediate-offset LDR, STR, LDRH and STRH without writeback. Register operands see PC plus eight. Unsupported execution stops with the CPU, tick, address and instruction when fetched.

The [IPC ports](../src/ipc.ts) expose two directed 16-word queues. Each side sees its own send depth and the other side’s outgoing words as input. The probe uses polling. Interrupt delivery, byte accesses and other I/O registers remain unimplemented.

1. Both CPUs set IPCFIFOCNT bit 15 at `0x04000184`. ARM7 signals readiness through IPCSYNC at `0x04000180`.
2. ARM9 waits for the ready nibble, then writes 41 to IPCFIFOSEND at `0x04000188`.
3. ARM7 polls receive-empty bit 8 until clear, pops IPCFIFORECV at `0x04100000`, adds one and sends 42.
4. ARM9 waits for the response, stores 42 at `0x02001000` and branches to a known loop. Bound the run to 100,000 model ticks.

### Reading the trace

[The trace command](../scripts/trace.mjs) streams each instruction fetch and successful bus access with CPU, tick, PC, opcode, direction, width, address, value and both outgoing FIFO depths after the access. A write to a disabled FIFO appears on the bus but leaves the depth unchanged. The test harness recognizes the two terminal branches and names the wait stage on timeout. The machine itself knows no test addresses or expected reply.

| Tick | CPU | Operation | ARM9 → ARM7 | ARM7 → ARM9 |
| --- | --- | --- | --- | --- |
| 8 | ARM7 | Write `0x0100` to IPCSYNC | 0 | 0 |
| 13 | ARM9 | Send 41 | 1 | 0 |
| 24 | ARM7 | Receive 41 | 0 | 0 |
| 28 | ARM7 | Send 42 | 0 | 1 |
| 33 | ARM9 | Receive 42 | 0 | 0 |
| 35 | ARM9 | Write 42 to result RAM | 0 | 0 |

The scheduler selects the earliest ready CPU, with ARM9 first on equal ticks. One ARM9 instruction occupies one model tick, and one ARM7 instruction occupies two. A fetch and its data transfer share a timestamp and appear in execution order. `machine.tick` is the next scheduling deadline. The probe ends after both CPUs execute a self-branch. These timestamps establish a deterministic baseline. Pipeline costs, memory waits and actual hardware arbitration are still open.

### Milestone 1 verification

- Node 22.22.1 on Linux. `npm run trace` completed the normal exchange at tick 36 with both FIFOs empty, 37 ARM9 fetches, 18 ARM7 fetches and 22 data transfers. Setting ARM9’s control word to zero left ARM7 waiting for the request at tick 100,000. The result remained zero.
- Independently assembled the two probe instruction lists with Clang 21.1.8 targeting `arm-none-eabi`, with `-mcpu=arm946e-s` and `-mcpu=arm7tdmi` respectively. The two relocation-free text sections matched the generated program bytes, including their literal pools. Clang is optional for this cross-check.
- [Machine tests](../tests/machine.test.mjs) compare complete repeated traces. Changing the guest operands to 99 and 7 gives 106. Other probes cover conditional execution, partial stores, invalid entry points and fault diagnostics. [IPC tests](../tests/ipc.test.mjs) cover directional status, disabled behavior, ring wrap, error acknowledgment and queue flush.
- `npm run verify` passed strict browser and headless type checks, 31 tests and both offline browser entry points. The portable HTML remained byte-identical to the Milestone 0 preview. No commercial software, boot firmware or physical timing measurements were involved.

## Preview verification

Node 22.22.1 and Chrome 159.0.8154.58 on Linux, Milestone 0.

- `npm run verify` checks strict TypeScript, including the headless subset, the original 16 unit tests and both offline browser entry points. The [browser checks](../tests/preview.mjs) exercise six viewports from 320 × 640 through 1440 × 900, pointer clamping, multiple touches, keyboard release, two simulated controllers, reconnection, blocked APIs, card selection and sound control. They check that both standalone paths have identical bytes.
- `npm run inspect -- roms` accepted all 28 local NTR headers. Only the first 512 bytes and file length were inspected. No commercial program ran. Local media is optional and excluded from the repository.
- Render the [system diagram](../assets/nds-architecture.svg) at README width. Check labels against their card boundaries, confirm local links and keep the editable SVG outside the HTML payload.

There is no claim of CPU, timing, commercial game or firmware compatibility at this stage. The tests simulate browser gamepads and issue a Web Audio playback request. Physical input, audible output and real DS measurements remain open.
