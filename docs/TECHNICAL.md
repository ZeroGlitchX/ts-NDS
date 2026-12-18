# Original DS hardware and verification

[Browser player](../README.md) · [Milestones](PLAN.md)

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

## Browser and machine boundary

The [player](../src/player.ts) launches a [worker](../src/worker.ts) from JavaScript embedded in the page. Its [session](../src/session.ts) uses the same [machine](../src/machine.ts) as the Node replay. While idle, the browser decodes [*Valley Lights*](../assets/standby.webp) once and draws its two halves. Clear restores the lake. During play the canvases only display completed LCDs. The [speaker test](../src/audioControls.ts) is available in standby and during a manual pause.

[Controller profiles](../src/gamepads.ts) map browser button and axis codes to positive host bits. [Setup](../src/padSetup.ts) edits a draft until Apply. [Input](../src/input.ts) merges independent keyboard, pointer and gamepad sources so releasing one source leaves another held. [Stylus handling](../src/stylus.ts) accepts one owner until release, cancellation or focus loss. All settings use the `ts-nds:` prefix. A storage failure leaves the session usable.

### Card checks

Read the NTR header as little-endian data. Title and code start at `0x00` and `0x0C`. Unit code `0x12` accepts 0 for DS or 2 for a DS-compatible enhanced image. Reject 3 for DSi-only. Each 16-byte record at `0x20` and `0x30` contains ROM offset, entry address, RAM destination and byte count. Verify the CRC at `0x15E` over bytes `0x000–0x15D` using reflected polynomial `0xA001` and initial value `0xFFFF`. A header CRC cannot detect damaged program data.

[Generated fixtures](../tests/fixture.mjs) require no logo or firmware. The current check requires nonempty program extents starting outside the 512-byte header and ending inside the file. It accepts trimmed files. The direct-entry loader additionally checks both program destinations and entries before copying either binary. RAM sizes come from the board profile.

## Machine model

The core compiles as strict TypeScript without DOM types. The following table describes the full hardware target. The [processor model](#processors-and-memory) describes the implemented subset. Use separate CPU state, address decoding and bus arbitration. The ARM7 instruction set overlaps the GBA project. Its DS peripherals, interrupts, reset environment and clocks require their own tests. Share instruction semantics only where the architecture versions agree.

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

The player packs the low ten controls in KEYINPUT order and places X/Y in host bits 10/11. Convert to active-low `KEYINPUT` at `0x04000130`. On ARM7 `EXTKEYIN` at `0x04000136`, X/Y occupy bits 0/1, pen down is active low on bit 6 and lid closed sets bit 7. The open, idle console reports `0x03FF` and `0x007F`. Inspect `.handheld` data attributes `data-keyinput` and `data-extkeyin` while holding buttons. The browser player keeps the emulated lid signal open.

The bottom canvas gives integer LCD coordinates. The [touch controller](#card-touch-and-clock) converts both live and recorded LCD positions to raw SPI samples.

## First experiment

Run `npm run trace` to execute the [generated programs](../tests/exchange.mjs) and print their transfers. [The loader](../src/bus.ts) checks the header and copies two word-aligned ARM binaries into fresh RAM.

| CPU | File offset | Load and entry | Program and literal pool | Final branch |
| --- | --- | --- | --- | --- |
| ARM9 | `0x4000` | `0x02000000` | 72 bytes | `0x0200003C` |
| ARM7 | `0x8000` | `0x03800000` | 56 bytes | `0x03800030` |

Both CPUs can access the 4 MiB main RAM window. Only ARM7 can access the private 64 KiB window. Programs must fit wholly within one implemented window, have distinct destination ranges and contain a complete instruction at the entry address. Address arithmetic stays wide while checking ranges. The loader accepts the primary RAM ranges only. CPU accesses after loading follow the runtime mirrors and WRAM assignment.

`Machine.directEntry` bypasses the firmware. Both register files start with R0–R14 zero and CPSR `0xD3` (Supervisor, ARM state, IRQ and FIQ masked). PC comes from each header descriptor. RAM starts cleared, both FIFOs start empty and disabled, and the ARM9 MPU, caches and TCM start disabled. WRAMCNT starts at 3 for these probes. Cold reset will require separate verification.

The polling programs use ARM instructions with rotated immediates, conditions, branches and word and halfword transfers. Register operands see PC plus eight. The [IPC ports](../src/ipc.ts) expose two directed 16-word queues. Each side sees its own send depth and the other side’s outgoing words as input. Other probes exercise the [interrupt paths](#per-cpu-devices).

1. Both CPUs set IPCFIFOCNT bit 15 at `0x04000184`. ARM7 signals readiness through IPCSYNC at `0x04000180`.
2. ARM9 waits for the ready nibble, then writes 41 to IPCFIFOSEND at `0x04000188`.
3. ARM7 polls receive-empty bit 8 until clear, pops IPCFIFORECV at `0x04100000`, adds one and sends 42.
4. ARM9 waits for the response, stores 42 at `0x02001000` and branches to a known loop. Bound the run to 100,000 model ticks.

### Reading the trace

[The trace command](../scripts/trace.mjs) streams each instruction fetch and successful bus access with CPU, tick, PC, opcode, direction, width, address, value and both outgoing FIFO depths after the access. A write to a disabled FIFO appears on the bus but leaves the depth unchanged. The test harness recognizes the two terminal branches and names the wait stage on timeout. The machine itself knows no test addresses or expected reply.

| Tick | CPU | Operation | ARM9 → ARM7 | ARM7 → ARM9 |
| --- | --- | --- | --- | --- |
| 10 | ARM7 | Write `0x0100` to IPCSYNC | 0 | 0 |
| 23 | ARM9 | Send 41 | 1 | 0 |
| 34 | ARM7 | Receive 41 | 0 | 0 |
| 40 | ARM7 | Send 42 | 0 | 1 |
| 54 | ARM9 | Receive 42 | 0 | 0 |
| 60 | ARM9 | Write 42 to result RAM | 0 | 0 |

The table shows the [Milestone 2 scheduler](#milestone-2-verification). The probe finishes at tick 66 after both CPUs execute their terminal self-branches.

### Milestone 1 verification

Historical baseline at `be7d525`. The first scheduler charged one tick per ARM9 instruction and two per ARM7 instruction.

- Node 22.22.1 on Linux. `npm run trace` completed the normal exchange at tick 36 with both FIFOs empty, 37 ARM9 fetches, 18 ARM7 fetches and 22 data transfers. Setting ARM9’s control word to zero left ARM7 waiting for the request at tick 100,000. The result remained zero.
- Independently assembled the two probe instruction lists with Clang 21.1.8 targeting `arm-none-eabi`, with `-mcpu=arm946e-s` and `-mcpu=arm7tdmi` respectively. The two relocation-free text sections matched the generated program bytes, including their literal pools. Clang is optional for this cross-check.
- [Machine tests](../tests/machine.test.mjs) compare complete repeated traces. Changing the guest operands to 99 and 7 gives 106. Other probes cover conditional execution, partial stores, invalid entry points and fault diagnostics. [IPC tests](../tests/ipc.test.mjs) cover directional status, disabled behavior, ring wrap, error acknowledgment and queue flush.
- `npm run verify` passed strict browser and headless type checks, 31 tests and both offline browser entry points. The portable HTML remained byte-identical to the Milestone 0 preview. No commercial software, boot firmware or physical timing measurements were involved.

## Processors and memory

The [interpreter](../src/arm.ts) and [register banks](../src/armState.ts) adapt instruction semantics from ts-GBA to the two DS processors. The GBA memory map and firmware services stay outside this model. Decode against Arm [DDI 0100I](https://documentation-service.arm.com/static/5f8dacc8f86e16515cdb865a), chapters A2–A7. Compare ARM7 behavior with [DDI 0210C](https://documentation-service.arm.com/static/5f4786a179ff4c392c0ff819), chapter 2.

- Both cores implement ARM and Thumb arithmetic, shifts, conditional execution, memory transfers, long multiplies, branch and exchange, privileged status transfers, banked registers and exception entry and return. A blocked data transfer keeps the fetched opcode. IRQ sampling waits for the next instruction boundary.
- ARM9 adds CLZ, BLX, load-to-PC interworking, LDRD and STRD, saturating arithmetic with sticky Q and signed DSP multiplies. The [CPU tests](../tests/arm.test.mjs) exercise negative products, intermediate saturation and differences in base register writeback. ARM7 takes the undefined vector for the tested ARM9-only encodings.
- [CP15](../src/cp15.ts) covers identification, control, vector selection, eight prioritized protection regions, access permissions, cache attributes and maintenance, TCM mapping and wait for interrupt. A denied access enters prefetch or data abort. See Arm [DDI 0201D](https://documentation-service.arm.com/static/5e8e3ee588295d1e18d3aa82), chapters 2–5. Other coprocessor operations take the undefined vector.

The [memory tests](../tests/memory.test.mjs) enable the MPU and caches explicitly. Four-way caches use 32-byte lines, allocate on read and bypass on write miss. A dirty data line stays private until cleaned or evicted. A DMA write can leave an older CPU copy until invalidation. The test copies the same word by DMA before and after cleaning, then invalidates the destination. ARM9-only TCM bypasses main RAM arbitration. DMA sees backing memory. Replacement uses deterministic round-robin. Lockdown, random replacement, write-buffer latency and per-beat line fills remain open.

### Per-CPU devices

The [bus](../src/bus.ts) decodes main RAM mirrors, shared work RAM and ARM7 private mirrors separately from the direct-entry loader. The two 16 KiB shared banks retain their bytes across assignment changes. With neither bank assigned to ARM7, its private RAM also mirrors into the lower WRAM window. An unmapped ARM9 window stops the probe for diagnosis. This does not model electrical open-bus behavior.

Use [GBATEK](https://problemkaputt.de/gbatek.htm) sections DS Memory Control, DS DMA Transfers, DS Interrupts, DS Maths, DS Inter Process Communication and DS Power Control for the following DS-specific register behavior. These are community references. The [device tests](../tests/devices.test.mjs) provide software regression checks.

| Register group | Observable behavior |
| --- | --- |
| `WRAMCNT` at `0x04000247` and `WRAMSTAT` at `0x04000241` | ARM9 selects all four assignments. ARM7 reads the assignment. |
| `DMA0–3` from `0x040000B0` | Each CPU has four independent channels. A read and a write take separate slots. Sources and destinations advance according to the control fields. A stalled write retains its data. Repeat, destination reload, IRQ and ARM9 fill registers are tested. External start events can be signaled through `triggerDma`. The LCD scheduler supplies blanking, display-start and FIFO requests. Slot-1 raises requests when a card word is ready. The ARM9 geometry engine requests bursts of up to 112 words. |
| `TM0–3` from `0x04000100` | Each CPU has four 16-bit timers with reload, prescaling, overflow chaining and interrupt requests. One base clock is two ticks. |
| `IME`, `IE`, `IF` at `0x04000208/210/214` | A pending request survives masking. Writing a one acknowledges that bit. FIFO empty and receive-ready interrupt conditions latch on rising edges, including enabling an already true condition. IPCSYNC also requires peer enable. |
| ARM7 `HALTCNT` and ARM9 `MCR p15,0,Rd,c7,c0,4` | ARM7 wakes on enabled pending requests. The ARM9 wait also requires IME. CPSR.I independently controls vector entry. Device deadlines advance while both processors wait. |
| ARM9 `DIVCNT` and `SQRTCNT` at `0x04000280/2B0` | Operand and control writes restart the corresponding operation. Division takes 36 or 68 model ticks and integer square root takes 26. BigInt keeps 64-bit operands exact. Tests include signed overflow, divide by zero and values immediately below a perfect square. |

**ARM9 reads after DMA3FILL.** The [GBATEK ARM9 map](https://mgba-emu.github.io/gbatek/#arm9-dma-timers-and-keypad) places the four fill words at `0x040000E0–EF` and timer 0 at `0x04000100`. The [device model](../src/devices.ts) returns zero for ARM9 reads in the intervening 16 bytes. This is a compatibility assumption. The map leaves the read value unspecified, and no physical DS measurement was available. Writes, ARM7 accesses and other unknown offsets retain their diagnostics.

*Golden Sun — Dark Dawn* (BO5E) read `0x040000F4` from `0x01FFA6BC` with `LDR r0, [r3, #0x20]` and `r3 = 0x040000D4`. A neutral boot reproduced the fault at tick 427,822,692. Restoring the previous build’s frame 227, pressing Start on frames where `f % 30 == 25` and holding the pen at (100, 155) on frames 625–634 reached character naming by frame 1200. The [device test](../tests/devices.test.mjs) executes the same opcode on a generated card.

### Milestone 2 verification

`npm run timing` runs three [generated probes](../tests/timing.mjs). The harness seeds registers and I/O before tracing. The first observable guest event in each run is tick zero. At a common tick the scheduler applies LCD, math and timer deadlines, then serves a waiting master first or ARM9 on a fresh tie. Active DMA takes its owner's slot in channel priority order. Trace order breaks ties within a tick.

| Probe | Expected events in the software model |
| --- | --- |
| `conflict` | ARM9 fetches and stores 42 at tick 0. ARM7 fetches from private RAM at tick 0, waits for main RAM and reads 42 at tick 4 without a second fetch. |
| `masked` | ARM7 reads pending IF bit 18 at tick 0. It enables IE at tick 4 and IME at tick 6, then vectors to `0x18` at tick 8. The FIFO word remains unread. |
| `ownerDma` | ARM9 enables a four-word fill at tick 0. DMA reads and writes alternate from tick 2 to 16. ARM7 increments its register three times while ARM9 waits until tick 18 to fetch again. |

A main RAM request currently reserves two ticks. A single instruction can reserve a burst and its transactions share an issue timestamp. Branches, loads, register shifts and multiplies have additional instruction costs. This is an arbitration model. It still needs physical measurements for pipeline overlap, memory wait states, cache refill costs, DMA startup, prescaler phase and interrupt latency.

For repeatability, save the ordered model events to an ignored file. The comparison command also accepts a normalized instrument capture.

```sh
mkdir -p traces
npm run --silent timing -- --json > traces/model.json
npm run timing -- traces/model.json
```

For a hardware comparison, record the board revision, initial registers, memory map, cache state and measurement clock alongside an independent trace. Normalize to the same three probes, units, starting event and order. Each JSON entry contains `probe`, `tick`, `cpu`, `dma` (channel or null), `kind`, `address`, `width`, `value` and `until` (stall deadline or null). An exception event records the vector and new CPSR. The tool reports the first mismatch and exits with failure. A model replay checks determinism only.

- `npm run verify` passed both strict TypeScript checks, 72 tests and both offline Chrome entry points. Before the standby asset change, the portable HTML matched the silver preview at `be7d525` byte for byte.
- `npm run trace` produced 28 ARM9 and 19 ARM7 instruction fetches, 19 data transfers and result 42 at tick 60. Both programs reached their terminal loops by tick 66. The disabled sender still timed out at tick 100,000.
- The 33-event timing replay matched a fresh run. A deliberate one-tick difference failed comparison at the changed event. Clang 21 targeting `arm946e-s` independently checked representative ARM9 instruction encodings. No instrumented NTR-001 result was available for comparison.

## Milestone 3 verification

The [LCD scheduler](../src/video.ts) uses the machine tick shared with the CPUs, timers and DMA. `Machine.runFrame()` advances to the next frame boundary. The returned video device owns two reusable 256 × 192 arrays, `upper` and `lower`. Each pixel stores red in bits 0–5, green in 6–11 and blue in 12–17. Copy the arrays before running another frame if both images need to survive.

The direct-entry probes start on line 0 with POWCNT1 at `0x0203`, both affine matrices set to identity, video RAM unmapped and display modes off. This is a test profile. The following register and timing choices draw on [GBATEK’s DS video sections](https://mgba-emu.github.io/gbatek/#ds-video), [VRAM control tables](https://mgba-emu.github.io/gbatek/#ds-memory-control---vram), [community hardware test notes](https://melonds.kuribo64.net/board/thread.php?pid=87) and the [BlocksDS capture guide](https://blocksds.skylyrac.net/tutorial/advanced/video_capture/).

| Model edge | Observable result |
| --- | --- |
| Every 4,260 ticks | Advance VCOUNT, clear HBlank and compare each CPU’s nine-bit target. The [interrupt test](../tests/video.test.mjs) wakes ARM7 at tick 157,620 on line 37 and also checks line 258. |
| Line start + 3,212 ticks | Finish the visible row, request ARM9 HBlank DMA on lines 0–191 and update ARM9 DISPSTAT. ARM7 observes HBlank at +3,226. A repeated halfword transfer to OAM writes two ticks after the ARM9 request in the uncontested probe. |
| Lines 2–193 | Request ARM9 display-start DMA. Clear the channel enable on line 194. |
| Line 192, tick 817,920 | Raise enabled VBlank interrupts, request VBlank DMA on both processors and clear the busy bit for an active capture. Line 262 clears the VBlank flag. |
| Tick 1,120,380 | Begin the next frame at line 0. Reload affine references and start any pending capture. |

[Bank selection](../src/vram.ts) changes the views into nine persistent banks. Overlapping mappings combine reads and broadcast writes. The model ignores ARM9 byte stores to video memory. ARM7 can write individual bytes to C or D when assigned to it. Tests cover LCDC remapping, extended palettes, CPU isolation, mirrors and the WRAMCNT byte between banks G and H.

Both [2D engines](../src/engine2d.ts) resolve text, affine, extended and bitmap layers against the highest-priority [sprite](../src/objects.ts) at each dot. Engine A adds the large bitmap, LCDC display and a display FIFO. The [pixel tests](../tests/engine2d.test.mjs) cover modes 0–6, scroll and matrix addressing, clipping, windows, mosaic, palette selection, ties, alpha and brightness. The composition stage expands five-bit sources to six bits per component. Capture samples the composite before master brightness and display assignment. It can also read VRAM or the display FIFO. The FIFO reads eight pixels per request from a 16-pixel ring.

### Two-screen experiment

Run `npm run video`. The [fixture](../tests/display.mjs) writes generated graphics through the ARM9 memory map. Engine A draws a tiled wave pattern with a two-color sprite. Engine B draws a direct-color sunset. ARM7 halts and ARM9 waits for the VBlank request with exception entry masked. ARM9 then changes POWCNT1 bit 15, acknowledges the interrupt and goes back to sleep. The [report](../scripts/video.mjs) exports both native pairs without browser filters.

| Physical display | First frame | Second frame |
| --- | --- | --- |
| Upper LCD | Sunset | Waves |
| Lower LCD | Waves | Sunset |

Hashes cover one 256 × 192 screen in row order, with each packed RGB666 sample serialized as a little-endian 32-bit word.

- Sunset — `5c29a146fff36c05c96b236335209c7ad53e65867d5b32563fa5c1dd97e078c8`
- Waves — `ec10cce35180d9b5074971e6076954800d6cea3fb58faa50207c5273dce3f689`

The [regression test](../tests/video.test.mjs) checks 384 HBlank writes across two frames. The sprite starts at X=120 on row 95 and continues at X=136 on row 96. Bank D captures engine A at offset `0x8000` and then becomes background memory. All 49,152 halfwords read back at `0x06028000` match the first lower LCD after conversion to RGB555 and setting bit 15. Separate tests cover short captures, wraparound, blended sources, delayed activation and FIFO transfers.

**Accuracy limits** — These hashes and deadlines describe the model. No instrumented NTR-001 capture was available. The renderer samples a row at the ARM9 HBlank edge. Dot-level register changes, sprite fetch budgets, VRAM contention, precise FIFO request timing, LCD power transitions and some window edge cases still need hardware comparison. The [Milestone 6 renderer](#milestone-6-verification) adds texture mappings and the 3D input.

## Milestone 4 verification

### Three entry paths

- `Machine.directEntry(image, trace)` keeps the minimal state used by the earlier processor and video probes. Software interrupts go to the CPU exception vectors.
- `Machine.directBoot(image, options)` validates the two programs before copying either. It also supports ARM7 code crossing from the high shared WRAM mirror into private WRAM. Both processors start in ARM system mode with IRQ and FIQ masked (`CPSR = 0xDF`), PC, R12 and LR set to their respective entry points and POSTFLG set. ARM9 starts with 16 KiB of DTCM at `0x03000000` and 32 KiB of ITCM mirrored through the low 32 MiB. ARM9 DMA cannot access those CPU memories.
- `Machine.firmwareBoot(image, system)` maps local 4 KiB ARM9 and 16 KiB ARM7 BIOS images, starts at `0xFFFF0000` and `0x00000000`, and exposes local firmware over SPI. It leaves card loading and exception handling to guest code. [Reset tests](../tests/boot.test.mjs) use synthetic vectors to check the first instruction, SWI entry and BIOS read restrictions. A full retail firmware boot and menu remain unverified.

| Initial direct-boot stack | ARM9 | ARM7 |
| --- | --- | --- |
| Supervisor | `0x03003FC0` | `0x0380FFC0` |
| IRQ | `0x03003F80` | `0x0380FF80` |
| System | `0x03002F7C` | `0x0380FD80` |

The [loader](../src/bus.ts) reserves the top 2 KiB of main RAM. It places synthetic chip IDs and card CRC fields at `0x027FF800` and `0x027FFC00`, a boot flag at `0x027FFC40`, user settings at `0x027FFC80` and the 512-byte card header at `0x027FFE00`. For direct-boot data comparisons, the ARM9 range `0xFFFF0020–0xFFFF00BB` mirrors bytes `0xC0–0x15B` of the supplied header. This read-only range provides no executable BIOS or independent authentication.

The [direct-boot services](../src/services.ts) cover WaitByLoop (03), IntrWait and VBlankIntrWait (04–05), Halt (06), ARM7 Sleep (07), Div (09), CpuSet and CpuFastSet (0B–0C), Sqrt (0D), CRC16 (0E) and a debugger-absent reply (0F). With IRQs enabled, IntrWait and VBlankIntrWait leave IF for the guest handler, then consume the requested bits of the BIOS check word at ARM9 DTCM + `0x3FF8` or ARM7 `0x0380FFF8` on IRQ return. Unrelated interrupts run their handlers and resume the wait. ARM9 waits for at least one interrupt even when asked to keep an old match. See [GBATEK, SWI 04h–05h](https://fabiensanglard.net/another_world_polygons_GBA/gbatech.html). Programs with IRQs masked in CPSR keep the polling fallback for generated direct-boot fixtures. Small original ARM routines save scratch registers and dispatch hardware IRQs through the guest pointers at DTCM + `0x3FFC` and `0x0380FFFC`, following the [GBATEK interrupt map](https://doc.kodewerx.org/documents/gbatek.html). A test returns from each guest handler into interrupted Thumb code. Unknown services stop with CPU, tick, PC, opcode and requested operation.

For optional local tests, supply `--firmware` alone with a card to use the settings in direct boot. Add both BIOS files to start at reset. Keep these paths inside the ignored directories.

```sh
npm run boot -- --card roms/example.nds --firmware firmware/firmware.bin
npm run boot -- --card roms/example.nds --firmware firmware/firmware.bin --bios9 bios/bios9.bin --bios7 bios/bios7.bin
```

### Card, touch and clock

[Slot-1](../src/slot1.ts) models decoded header (00), dummy (9F), ID (90/B8) and data (B7) requests. EXMEMCNT grants the port to one CPU. Each word waits for the owner to read CARD_DATA_RD before scheduling another. DMA uses ARM9 timing 5 or ARM7 timing 2, with optional completion IRQ 19. [Card tests](../tests/slot1.test.mjs) cover ownership, gaps, address redirection, 4 KiB wrapping, trimmed data and the [empty Slot-2 bus](https://pcy.be/tmp/img/gbatek.pdf#page=139). [NitroFiles](../src/nitro.ts) checks filename, allocation and overlay tables and returns raw file extents for inspection. Guest software must read and interpret the bytes through Slot-1. Encrypted commands and host-side overlay decompression remain outside this model. The [save chip](#milestone-8-verification) uses the auxiliary serial port.

The [SPI controller](../src/spi.ts) times transfers, holds chip select across bytes and can issue completion IRQ 23. The pen uses the serial format and power control in [TI’s TSC2046 data sheet](https://www.ti.com/lit/ds/symlink/tsc2046.pdf#page=16). PENIRQ appears on EXTKEYIN bit 6. X and Y come from two calibration points, with synthetic pressure and no analog noise. Guest writes go to a private copy of the optional 256 or 512 KiB firmware. The supplied bytes remain unchanged. The loader checks both user-record CRCs and the seven-bit update counter, including rollover. Without firmware, the model supplies a generated calibration record. [GBATEK](https://doc.kodewerx.org/documents/gbatek.html) describes DS card ports, user settings, key inputs, SPI and the RTC.

`machine.runTo(tick)` advances to a recorded timestamp. `machine.setInput({held, pen, closed})` applies the new state. Each CPU has its own KEYCNT and IRQ 12. Closing the lid changes the sensor, then guest software requests sleep. Both CPUs and the LCD pause. The [serial RTC](../src/rtc.ts) keeps running at 67,027,964 model ticks per second. Its default epoch is midnight UTC on 1 January 2000, with an optional `rtcSeconds` seed. [Peripheral tests](../tests/peripherals.test.mjs) exercise leap day, clock interrupts, power registers, pen release and wake. Opening the lid raises ARM7 IRQ 22.

### Reproduction and results

`npm run boot` runs a [generated card](../tests/boot.mjs) twice. [ARM9 code](../tests/bootCode.mjs) reads a 512-byte sector containing the allocation table and overlay record 7, follows file ID 0 to `tap.bin` at `0x9200`, then reads the second sector. DMA writes 256 words in all. ARM7 samples the stylus through SPI and sends positions through IPC. ARM9 plots (0, 0), (255, 0), (0, 191), (255, 191) and (128, 96) on the lower LCD before and after changing POWCNT1 in VBlank. The previous lower image becomes the upper image.

| Lower LCD | SHA-256 of native RGB666 pixels in little-endian 32-bit words |
| --- | --- |
| Before swap | `c497c8ffad4ccb9104a1aeab4e7b5ca7f25e6aef5ae05726240c48ddab9ed492` |
| After swap | `67e3cc792bb2be4e0657503b0e2e4fc5b08bee5ae2c9e29b399208175cb1282d` |

The 22 timestamped inputs reproduced the recorded transfers, both LCDs and 59,682 suspended ticks. The test suite also repeats the run with a reversed X calibration. A [cache regression](../tests/memory.test.mjs) checks that a multi-register load stalled on a second cache line resumes at the first unfinished word even when it has already overwritten its base register.

**Milestone 4 startup sample** — All 28 local cards reached 100,000 ticks. With `npm run boot -- --library roms --ticks 1120380`, 24 reached the budget and four stopped on ARM7 sound control at `0x04000501`. The directory check reports each stop and exits unsuccessfully if any card stops early. These are bounded execution checks. They establish neither playability nor cycle accuracy. The model still needs retail measurements of bus waits, SPI, power and IRQ timing.

## Milestone 5 verification

### ARM7 sound and capture

The [sound model](../src/sound.ts) implements ARM7 channel and mixer registers from `0x04000400` through `0x0400051F`. The register map, channel startup behavior, fractional mixer precision and capture quirks follow the DS Sound sections in Martin Korth’s [GBATEK](https://fabiensanglard.net/another_world_polygons_GBA/gbatech.html). These are community hardware observations. The Nintendo manual linked above describes the speakers and microphone.

- A channel clocks every `4 × (65536 − reload)` ARM9 ticks. The first three PCM periods are silent. IMA ADPCM takes eight more periods for the predictor and step index header, reads the low nibble first and restores both values on a loop. One-shot busy clears as the final sample starts. Hold can retain that sample.
- Channels 8–13 can generate rectangular waves. Channels 14 and 15 have independent 15-bit noise generators. Both formats start with one silent period. Data from signed PCM8, PCM16 and ADPCM comes from aligned ARM7 memory words. The model reads backing memory independently of ARM9 cache contents.
- A value of 127 selects full volume or hard right. The mixer retains fractional values through division, volume and panning. The left and right outputs can select the mix or bypass it with channels 1 and 3. Bias shifts the final signal before clipping to ten bits. ARM7 direct-boot SWI 08 steps the bias toward zero or 512.
- Capture 0 uses channel 1’s timer and capture 1 uses channel 3’s timer. Either can write PCM8 or PCM16 independently of the DAC. Mixer capture uses the signal before master volume. The direct channel inputs reproduce the two-negative-input and wrapping-addition cases described in GBATEK. The system commits complete 32-bit words to RAM. POWCNT2 bit 0 gates the internal speakers while capture continues.
- On a common timestamp, channel edges precede capture and output. The oscillator, capture and DAC clocks pause in sleep. A `Machine.directBoot` or `Machine.firmwareBoot` caller can pass `audio(left, right, tick)` to receive signed samples from −512 through 511 every 2,048 running ticks, about 32,728.498 Hz. Without a sink the machine still clocks channels and captures.

### Microphone and browser playback

Pass `microphone(tick)` as a boot option for deterministic mono input in the range −1 to 1. ARM7 SPI channel 6 samples this source on the command’s completion edge. Silence converts to 2048 in 12-bit mode. Amplifier enable and gain use power management registers 2 and 3. The four gain settings scale the input by 1, 2, 4 and 8 relative to the lowest setting. See [TI’s TSC2046 serial interface](https://www.ti.com/lit/ds/symlink/tsc2046.pdf#page=16) and [GBATEK’s DS touch controller and amplifier descriptions](https://doc.kodewerx.org/documents/gbatek.html). [SPI tests](../tests/peripherals.test.mjs) check the sampling tick, clipping, 8-bit conversion, mute and isolation from pen conversions.

The browser’s **Test** button programs three PCM16 voices on a separate instance of the same mixer. [Web Audio output](../src/audio.ts) collects 512 stereo frames at the model rate and lets the browser resample to the device rate. The speaker test queues up to four blocks. Live playback starts with 34 ms of lead and caps the queue at eight blocks. When lead falls below the extension threshold, the player finds a matching segment across both channels and uses overlap-add to extend the next block. The threshold normally sits at 22 ms. A large step on the audio clock can raise it up to 34 ms so one more block can cover a similar step with a 4 ms margin. As timing recovers it falls by 1 ms per submission. Pause resets it. Above 60 ms of lead, it shortens a block by about 6 ms to reduce latency. This can make repetitions audible under sustained load. It affects only browser output. An overrun replaces old blocks with the newest one. Pausing stops and disconnects every pending source and drops any partial block.

The [input meter](../src/audioControls.ts) requests the browser microphone only on **Enable**. The player never persists the stream or routes it directly to the speakers. Cancelling a pending request releases any late grant. Hiding the page, leaving it, suspending audio or changing devices stops playback and releases the microphone. The meter uses the same ADC conversion as SPI. During play, the worker receives the latest frame of mono samples and indexes them by the SPI sampling tick.

### Reproduction and limits

`npm run sound` executes a [five-voice fixture](../tests/sound.mjs) with different channel and capture periods. A single run and a run split at irregular timestamps produced these SHA-256 values. The [channel tests](../tests/sound.test.mjs) separately check expected samples, busy flags, loop points, signed values, routing, capture and guest ARM7 instructions.

| Data | SHA-256 |
| --- | --- |
| 512 stereo frames, signed little-endian 16-bit containers, left first | `530f169e4bbc510a90e0ce63debd86cfb51dae1b85514cb77f1b6a7b9f8d896e` |
| Capture 0, 1,024 PCM16 bytes | `39322de877ce10ad879dcaf8ed70a1902b8fa1106ac2390a319ac668e58170f8` |
| Capture 1, 512 PCM8 bytes | `38cc85ccbb26c910c72d544c0d3b515cc88ede03a33e128f4c1f51ca8b2c18f3` |

[Browser checks](../tests/audioBrowser.mjs) in offline Chrome ran the development page at 44,100 Hz and the standalone page at 48,000 Hz. Each scheduled 47 blocks with at most four outstanding. Zero remained after suspending the audio context, a simulated device change or a simulated hidden tab. Resuming left the scheduled block count unchanged. Permission denial, late grants and a synthetic media stream exercised microphone handling. [Queue tests](../tests/audio.test.mjs) also cover overruns and partial blocks.

**Startup regression** — `npm run boot -- --library roms --ticks 1120380` reached the budget on all 28 cards, including the four previous ARM7 sound stops. At 2,240,760 ticks, 16 reached the budget and 12 stopped at `0x048080AE` (Wi-Fi transfer request). The [DS wireless register map](https://fabiensanglard.net/another_world_polygons_GBA/gbatech.html) identifies this port as W_TXREQ_SET. Wireless remains outside the first playable profile. These checks do not establish gameplay.

**Accuracy limits** — The hashes measure reproducibility within this model. Physical NTR timing, amplifier behavior, capture FIFO latency, sample fetch contention, exact manual-mode behavior and bias ramp delays still need hardware comparison. The output represents the DAC sample stream and omits analog filtering and PWM carrier edges. Actual speakers, microphone quality and physical device switching need hands-on checks.

## Milestone 6 verification

### Geometry commands and timing

The [ARM9 command ports](../src/gx.ts) use the DS 3D register descriptions, geometry command table and FIFO notes in [GBATEK](https://fabiensanglard.net/another_world_polygons_GBA/gbatech.html). The [melonDS hardware observations](https://melonds.kuribo64.net/board/thread.php?pid=4025) supplement the Z transformation, W comparison tolerance and highlight shading. Both are community references. The Nintendo operations manual covers the displays and controls. These tests have no instrumented DS traces.

- ARM9 writes packed commands at `0x04000400–0x0400043F` or uses individual command ports. The decoder expands zero-parameter commands and consumes one queue entry per argument. It checks the space needed for the entire write before accepting any part of it.
- GXSTAT counts the 256-entry FIFO separately from its four-entry pipeline. Low and empty conditions can request interrupt 21. ARM9 DMA timing 7 sends up to 112 words per request when the FIFO is below half capacity. The remaining count and addresses survive the gap between bursts.
- Command costs use two model ticks per 33.5 MHz bus clock. SWAP_BUFFERS waits for the start of VBlank, hands the polygon list to the renderer and delays later commands by 392 bus clocks. The next list can be built independently of the displayed image.
- [Queue tests](../tests/geometry.test.mjs) compare the same ARM9 store with and without a full FIFO. The CPU writes a marker to RAM and the test observes it at tick 6 with room or tick 45 under pressure. The full case retries at ticks 2, 38 and 40 before the command succeeds once. Another test expands 70 packed words into 280 identity commands and verifies that DMA never rereads a pending word.

### Transforms and rendering

[Matrices](../src/matrices.ts) use signed 20.12 components, a row-vector convention and a single truncation after each dot product. Products that exceed the exact integer range of a JavaScript number use a wide integer calculation. The position and direction stacks move together. Scaling in simultaneous mode leaves light directions unchanged.

[Geometry processing](../src/geometry.ts) supports direct colors, material and light registers, normals, texture coordinate generation, triangle and quad lists and strips. It clips against all six homogeneous planes before dividing by W and uses four subpixel bits for the viewport. The model caps each list at 2,048 polygons and 6,144 vertices. Tests check matrix and vector readback, stack errors, partial vertices, clipping, winding, lighting and capacity.

[Texture sampling](../src/texture.ts) uses banks A–D for image data and E–G for palettes, including the paired index data in slot 1 for compressed 4 × 4 blocks. Tests cover direct color, the three indexed widths, both indexed alpha formats and compressed textures. Repeat, flip, clamp and transparent palette entry zero are independent of the 2D tile maps.

The [software renderer](../src/renderer.ts) draws opaque surfaces before translucent ones. It keeps separate polygon IDs, 24-bit depth and RGB666 with five-bit alpha. It interpolates Z in screen space and weights color, texture coordinates and W by reciprocal W. The equal-depth test allows a difference of 512 for Z and 255 for W. [Pixel tests](../tests/renderer.test.mjs) cover ID-based blending, depth writes, shadows, toon shading, fog, edge marking and rear-plane bitmaps.

Engine A receives the 3D result as BG0. The lower two BG0CNT bits set priority, and BG0HOFS selects a 256-pixel image followed by 256 transparent pixels. The composition step retains the full six-bit color and uses the pixel’s alpha when blending with a selected second target. Display capture can read engine A before master brightness and LCD routing, or read the raw 3D layer with its transparency bit.

### Reproduce the LCD comparison

Run `npm run geometry`. The [generated fixture](../tests/geometry.mjs) programs the display, texture banks and capture through mapped registers. ARM9 starts a 54-word DMA transfer and waits. The geometry engine accepts nine vertices and three polygons. IDs 8 and 16 have opposing depth gradients. ID 24 has alpha 15 and keeps the previous depth. The other LCD shows a 2D reference grid.

| Pixel | Opaque ID | Translucent ID | Stored depth | Final alpha |
| --- | ---: | ---: | ---: | ---: |
| (80, 84) | 8 | — | 6,124,976 | 31 |
| (176, 84) | 16 | — | 5,912,196 | 31 |
| (128, 96) | 16 | 24 | 8,690,242 | 31 |
| (62, 155) | 0 | 24 | 16,777,215 | 15 |
| (0, 0) | 0 | — | 16,777,215 | 0 |

| Native LCD contents | First LCD | After swap | SHA-256 of little-endian RGB666 words |
| --- | --- | --- | --- |
| 2D grid | Upper | Lower | `54bb7f67e1c19c9c5e69cceca11e042cee15ce1a5eeccdaae9690ea03ced77ce` |
| Composited scene | Lower | Upper | `409dae024543f0eb71d81cdcebd8b8cc401a913972c1d54059ba0d666c8ec5a4` |

The test compares all 49,152 pixels in bank D with the first composited frame and then checks every raw 3D pixel after the LCD swap. The raw capture preserves transparent areas where the composite shows the 2D grid. The command exports `dist/geometry.png` and `dist/geometry-swapped.png`.

**Accuracy limits** — These are model results. Rendering currently produces a full image at VBlank. It does not simulate the retail line cache, its underflow timing or antialiasing coverage. Exact scanline fill, interpolation precision, extreme W normalization, lighting, shadow masks, VRAM contention and the effect of FIFO stalls on other bus masters still need hardware comparison.

## Milestone 7 verification

### Browser sessions

A candidate worker checks the header before reading the full card. It validates memory ranges and executes 1,120,380 ticks with neutral input. Only then does the player adopt the candidate, stop the old worker and present the new frame. A new load or eject terminates the pending worker. Later execution errors stop the current session and keep the last completed LCDs on screen. Reset repeats validation and direct boot with a fresh UTC clock seed. No BIOS, firmware, ROM or external worker script is embedded in the HTML.

The player requests one fixed clock interval at a time. It samples held controls at dispatch and latches short presses and taps between requests. The pen always addresses the lower display. The worker returns copies of both RGB666 LCDs and the interleaved native signed stereo samples. The host expands six-bit channels to eight bits and schedules audio at its native rate. If the core is slow, emulation slows with it. Late animation callbacks never queue a burst of missed frames.

Pause, a hidden document or an open dialog suspend new requests, stop queued audio and discard partial blocks. One outstanding request can finish silently. The displayed tick and images stay fixed while paused. Resuming resets the presentation deadline. A manual pause survives closing a dialog, returning to the tab or resetting the card. Page hiding, eject, a replacement card or a runtime fault releases live microphone access.

[Offline Chrome checks](../tests/preview.mjs) compare every channel of both canvases with the Node core at the title, in play and after a stylus hit. They exercise gamepad Start, invalid headers, bad destinations, failed first frames, a later SWI failure, pausing, reset, cancellation and eject. The [audio checks](../tests/audioBrowser.mjs) verify the guest's left and right notes, queue limits, an empty queue during pause and after eject, and microphone shutdown when hidden at 44.1 and 48 kHz.

### Replay and frame times

The Milestone 7 baseline used Star Relay, code `ZRLE`, revision 0. Today `npm run replay` builds [revision 1](../tests/relay.mjs) with a persistent high score. The [two ARM programs](../tests/relayCode.mjs) copy the graphics into VRAM, use VBlank waits, read keys and calibrated SPI coordinates, share the hit count in RAM and play PSG notes on channel 8. The [runner](../scripts/replay.mjs) uses the NTR-001 direct-boot profile with RTC seed 946684800 and no live input. It repeats three rounds with 58 timestamped changes over 600 frames, then repeats the entire run on a fresh machine.

Both runs reached tick 672,228,000 with 328,236 stereo pairs each. Every frame matched across both LCDs, native audio and machine state. The state fingerprint covers CPU fields, memory, device buffers, pending events, cache and clock state. It uses object identifiers for cycles and shared views. The immutable card is identified by its digest. This fingerprint compares two runs of one build. Milestone 8 also tests the separate state format.

| Stream | SHA-256 of the 600 concatenated per-frame hexadecimal digests |
| --- | --- |
| Upper LCD | `8648ec30af37000854c9344aed1783ccbe4824e358f175ff24eb823f747ee994` |
| Lower LCD | `cee5f33167bb6f9eabfbe1baa74702e424256df3f8a7e4f5e1a0cb25dc78a005` |
| Stereo | `1d823735fbcbb06a14e6759765c053ca7383bac7b1eb76fe66c89233d3645291` |
| Machine | `ac1b1db678cb3fee585fab6ab2fef0174b346ca883c8f7b5b7a99ad502a307ac` |

On Linux with a Ryzen 7 260 and Node 22.22.1, the 1,200 calls to `Session.frame` took 2.09 ms median and 2.41 ms at the 95th percentile. The model budget is 16.72 ms. This includes the first frame of each run and excludes card loading, hashing, browser transfers and presentation. In a separate offline Chrome 159 check, 120 consecutive canvas updates averaged 60.0 per second with a 16.6 ms median interval and 17.8 ms at the 95th percentile. Star Relay waits for interrupts between short bursts of work. CPU-heavy retail code can run much slower.

### Retail startup limits

The [bus](../src/bus.ts) supplies protected ARM7 BIOS reads during direct boot, handles cacheable empty Slot-2 probes, accepts writes over the display register gaps during bulk clears and returns zero on enhanced-mode probes. [Power and wireless control](../src/peripherals.ts) covers WIFIWAITCNT and just the transmit request set, reset and read latches. No radio or peer is present. See the BIOSPROT, ARM9 I/O, POWCNT2 and W_TXREQ sections of [GBATEK](https://fabiensanglard.net/another_world_polygons_GBA/gbatech.html). These are model choices pending physical verification.

- `npm run boot -- --library roms --ticks 16805700` ran 28 local cards. Seventeen reached the 15-frame budget. Eleven stopped on an unsupported Slot-1 save SPI transfer. Reaching the budget alone does not verify gameplay.
- Offline Chrome showed distinct images on both LCDs in Heroes of Mana (`AHEE`, revision 0). A headless direct boot with no input completed 600 frames in about 115 seconds. With the recorded inputs, the same revision reached save SPI on frame 281 at tick 314,071,980. Advance Wars Dual Strike (`AWRE`, revision 0) stopped in Chrome at tick 15,487,565 on the same device.
- `npm run replay -- --card roms/example.nds` applies the same timestamps to a chosen local card. The local report records title, code, revision, card digest, board, boot path and clock seed separately from the first unsupported operation or the first differing channel, tick and frame. Local images and reports remain ignored.

## Milestone 8 verification

### Cartridge saves

The [backup device](../src/backup.ts) uses the [Slot-1 controller](../src/slot1.ts) at `0x040001A0` and `0x040001A2`. The CPU selected by EXMEMCNT can clock a byte in 128, 256, 512 or 1,024 model ticks. Holding chip select keeps the command open. Releasing it queues an authorized page write or erase. Status polling exposes the busy interval. Only the completed operation updates the raw bytes sent to the browser.

| Device | Raw file size | Addressing |
| --- | --- | --- |
| Small EEPROM | 512 B | One byte plus a high bit in the opcode |
| EEPROM | 8 or 64 KiB | Two bytes, with 32 or 128 bytes per page |
| Serial flash | 256, 512 or 1,024 KiB | Three bytes, with 256 bytes per page |

The register and command model follows the cartridge backup and serial flash sections of [GBATEK](https://fabiensanglard.net/another_world_polygons_GBA/gbatech.html). The header lacks a save-size field. For the sampled three-letter product families, we checked capacities against the [melonDS card list](https://github.com/melonDS-emu/melonDS/blob/master/src/ROMList.cpp) and [device sizes](https://github.com/melonDS-emu/melonDS/blob/master/src/NDSCart/CartRetail.cpp). The fourth letter and the rest of the program still contribute to the storage identity. For an unlisted family, reads return `0xFF` until the user imports a supported raw file. Other sizes, NAND, special peripherals and emulator-specific file trailers are unsupported.

[Device tests](../tests/backup.test.mjs) cover page wrapping, write enable, protection, flash ID, programming, rewriting, fast reads, erasure, bus ownership and completion. Program and erase latencies are provisional. The firmware uses a separate scratch flash that resets on restart. The ARM7 [sound services](../src/services.ts) for SWIs 1A–1C approximate the sine, pitch and volume tables using the input domains in [libnds](https://github.com/devkitPro/libnds/blob/master/include/nds/bios.h). These results await physical hardware comparisons.

### Storage and recovery

[Card identity](../src/state.ts) uses SHA-256 over the card bytes. An NTR image can omit uniform zero or `0xFF` padding beyond the declared used length when that length covers the header and both programs. Enhanced images and nonuniform tails retain every byte. The [browser store](../src/storage.ts) keys cartridge saves and nine numbered slots by this digest. The quick state stays in memory. If IndexedDB is unavailable at load, the page keeps a temporary copy and shows a warning.

The worker reports a changed chip at a completed frame boundary. The host serializes writes and checks the previous record and its digest within the transaction. A failed or conflicting write leaves the stored record intact. An explicit import checks the size and requests confirmation. It offers the previous bytes as a download, attempts a fresh boot, then commits the previous record as a backup and the candidate as the current save in one transaction. The live session changes only after success. Raw files carry no trustworthy game identity.

State format `NDSS` version 1 records byte order, chip size, metadata length, card and layout digests, numeric fields, variable-length data, backing buffers and a SHA-256 trailer. Each backing store appears once. The worker recreates host callbacks and VRAM windows on a fresh direct-boot session. The card payload, audio output queue and live microphone stream stay outside the snapshot. A mismatched card, version, layout or checksum fails before replacing the live machine. When restored cartridge bytes differ from stored progress, subsequent writes stay isolated until reset or explicit import. Exporting the restored bytes remains available.

- [State tests](../tests/state.test.mjs) cover DMA between a read and a write, calibrated input, the clock, an EEPROM commit, VRAM routing and a shared triangle strip.
- [Offline Chrome tests](../tests/progressBrowser.mjs) score a hit in Star Relay revision 1, export all 8,192 EEPROM bytes, import into a clean browser profile, reload and check both the bytes and the visible best score. They also exercise cancellation, wrong sizes, a transaction abort, a stale tab, blocked storage, occupied slots, quick-state lifetime, cross-card isolation and rollback protection.
- The [replay](../scripts/replay.mjs) compares two fresh 600-frame runs and then snapshots the first guest write at tick 7,541,251 with a byte still shifting on AUXSPI. The restored machine matches the uninterrupted run on both screens, stereo samples and internal state for another 600 frames. The saved score reaches eight.

### Retail startup after Milestone 8

`npm run boot -- --library roms --ticks 16805700` reached the 15-frame checkpoint on all 28 local commercial cards, including the 11 previous save-interface stops. Longer direct-boot probes pulsed Start for one frame every 90 frames starting at frame 71. The table describes observed screens only. No commercial gameplay or sustained real-time speed is certified.

| Local card | Observation |
| --- | --- |
| Advance Wars — Days of Ruin (`YW2E`) | Title screen at frame 315 and Chapter 01 at frame 720 |
| Advance Wars — Dual Strike (`AWRE`) | Nintendo and Intelligent Systems credits at frame 600 |
| Grand Theft Auto — Chinatown Wars (`YGXE`) | Both screens were black at frame 600. The auto-save question appeared by frame 1,200. |
| Guitar Hero — On Tour (`YGHE`) and Modern Hits (`C6QE`) | Both requested the Guitar Grip by frame 315. The current Slot-2 socket is empty. |

Additional local probes restored Days of Ruin and Chinatown Wars at frame 315. Both resumed with matching LCD and audio output for 15 frames and identical state at frame 330. These probes kept private card and save data out of the build.

## Milestone 9 verification

### Processor and display costs

A Node CPU profile of Days of Ruin startup put repeated MPU size calculations first. The [ARM9 control unit](../src/cp15.ts) now uses a 32-entry size table. Consecutive fetches in the same 32-byte line can reuse a live view. Changing privilege, changing mappings or performing CP15 maintenance forces a fresh lookup. Cache misses still use the shared bus. The [scanline renderer](../src/engine2d.ts) evaluates background parameters once per row and combines aligned pens into tile reads. Palette and VRAM edits remain visible on the next row.

The [scheduler](../src/machine.ts) can run one active CPU up to the next device or input deadline when its peer is halted and no DMA owns the bus. If a loop returns to the same PC with identical registers and CPSR, only whole repetitions before that deadline are eligible for skipping. The scheduler rejects a repeated path after visible memory changes, main RAM grants, cache fills, exceptions or bank changes. One private DTCM word may be reused during the loop if the original value is restored before the comparison. Only side-effect-free status ports can be polled inside the interval. The last partial iteration runs normally. Tracing and stepping retain individual accesses. [Scheduler tests](../tests/scheduler.test.mjs) compare complete snapshots at deliberately misaligned ticks.

In the [player](../src/player.ts), a worker that finishes a frame late can start the next one without waiting for a display refresh. The player keeps one request in flight, bounds accumulated delay and never shortens the emulated frame. The [audio queue](../src/audio.ts) discards already finished nodes before checking the queue cap. Card identification uses native SHA-256 when available, with the same normalized input and portable fallback as before.

### Offline browser performance

These measurements used Linux, a Ryzen 7 260 and headless Chrome 159.0.8154.58. The [benchmark](../scripts/benchmark.mjs) opened each portable build in a new offline profile with neutral controls and no existing saves. It observed frame delivery to the page. Each row measures frames 1–120, giving 119 intervals. The first frame latency is separate. A gap counts a scheduled start more than 0.1 ms after the previous buffer's end. There were 128 submitted blocks per run. The test cannot establish how sound reached a physical speaker.

| Card and revision | FPS, M8 → M9 | Median ms, M8 → M9 | p95 ms, M8 → M9 | Gaps, M8 → M9 | First frame ms, M8 → M9 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Days of Ruin · YW2E 0 | 13.46 → 53.74 | 33.4 → 16.7 | 168.3 → 29.4 | 65 → 11 | 763 → 527 |
| Dual Strike · AWRE 0 | 16.16 → 50.80 | 50.4 → 17.0 | 164.4 → 39.7 | 119 → 17 | 672 → 468 |
| Chinatown Wars · YGXE 0 | 24.70 → 54.47 | 19.0 → 16.9 | 182.9 → 28.4 | 33 → 6 | 1,036 → 492 |
| Star Relay · ZRLE 1 | 59.60 → 59.80 | 16.7 → 16.8 | 18.9 → 18.3 | 3 → 1 | 55 → 48 |

For frames 301–420, Days of Ruin delivered 54.15 FPS with 8 gaps, Dual Strike 59.71 FPS with 0 gaps and Chinatown Wars 59.88 FPS with 6 gaps. These short samples vary across runs. The [startup screens](#retail-startup-after-milestone-8) were also reproduced with the separate Start sequence, including both Guitar Grip requests. Performance in later levels remains unmeasured.

```sh
npm run benchmark
node scripts/benchmark.mjs --frames 120 roms/example.nds
node scripts/benchmark.mjs --skip 300 --frames 120 roms/example.nds
node scripts/benchmark.mjs --html local/previous.html --frames 120 roms/example.nds
```

The local before-and-after comparison used 28 commercial cards plus Star Relay revision 0. Each ran for 15 frames except YW2E and AWRE (60 each) and YGXE (120). Both LCD buffers and the native stereo output matched byte for byte on all 630 frames. All 29 final snapshots matched. Loading each of the three longer runs' Milestone 8 snapshots into the new build and advancing one more frame produced the same state as continued execution. Snapshot format version 1 remains unchanged.

### Cutscene and title checks

The original startup figures above stop before the demanding scenes. For this follow-up, each offline Chrome 159 worker restored the same local scene as its counterpart. After 36 warm-up frames the page recorded 240 frames and 256 Web Audio blocks with neutral input. Results describe this machine and these excerpts. An audio gap means a scheduling gap longer than 0.1 ms. It does not measure physical speaker output or how natural the extended audio sounds.

| Card and scene | Restored frame | FPS before → after | p95 ms before → after | Gaps before → after |
| --- | ---: | ---: | ---: | ---: |
| Castlevania — Dawn of Sorrow · ACVE title | 600 | 59.83 → 59.85 | 18.6 → 19.0 | 1 → 0 |
| Chinatown Wars · YGXE plane sequence | 2640 | 29.45 → 48.50 | 44.0 → 36.5 | 123 → 2 |
| Final Fantasy III · AFFE opening | 840 | 36.19 → 58.19 | 52.8 → 32.3 | 70 → 0 |
| Heroes of Mana · AHEE opening | 300 | 21.93 → 43.94 | 49.3 → 32.7 | 224 → 1 |

The final run recorded no queue resets. Heroes of Mana required extensions on 57 of the 256 blocks, Chinatown Wars on 43 and Final Fantasy III on 16. Castlevania used the original PCM throughout the measured title sequence.

The Castlevania timing comparison starts with a corrected palette in both builds. A separate cold boot reproduced the broken title and signature controls. The former wait shortcut consumed VBlank before the game's interrupt handler could upload the texture palette. Both screens rendered correctly after the interrupt fix. Reset a session restored from a broken state to rerun the upload.

[ARM9 execution](../src/arm.ts) reads straight runs of live instructions from ITCM within a verified 512-byte block. Branches, shared bus grants, synchronizing I/O and device deadlines return control to the scheduler. [CP15](../src/cp15.ts) keys local reads by privilege and invalidates cached mappings on control writes. The scheduler also batches dual-CPU work and DMA beats while maintaining issue order.

The [3D renderer](../src/renderer.ts) clips each scanline against three integer edge inequalities, rejects hidden surfaces before shading where depth rules permit, and caches decoded texels for one draw. An unchanged display list can reuse its pixels until the mode, render registers, texture mappings or palette data change. Scratch data stays out of save states. No card names, scene-specific paths, game files or captured states are required by the emulator.

### Homebrew and hardware comparison

The optional [Rockwrestler runner](../scripts/rockwrestler.mjs) checks the digest of a locally supplied [Rockwrestler test card](https://github.com/RockPolish/rockwrestler/blob/master/rockwrestler.nds), selects each menu row, checks the ARM7 ready light and compares the result screen to a manually inspected OK image. Run `npm run rockwrestler -- roms/rockwrestler.nds`. All 23 menu tests passed, covering one ARMv4 group, eleven ARMv5 groups, three IPC groups, five math groups and three memory groups. The [test author](https://github.com/RockPolish/rockwrestler#the-tests) describes what each checks. The math tests establish result values only. No external test card is included.

A published [single-console measurement](https://retroisle.com/others/nintendods/Technical/Firmware/video.php) agrees with the [video model](../src/video.ts) on 355 dots per line, 263 lines, 2,130 base clocks per line and 560,190 per frame. Its reported 264-dot HBlank-low interval corresponds to 1,584 base clocks. The model uses the separate DISPSTAT observations of 1,606 for ARM9 and 1,613 for ARM7 in [GBATEK](https://pcy.be/tmp/img/gbatek.pdf#page=146). The [LCD tests](../tests/video.test.mjs) exercise those distinct edges. An independent hardware trace is still needed to resolve the discrepancy. There was no attached DS, gamepad or physical touchscreen here. Chrome's simulated controllers and touch gestures passed.

### Reproducible local build

The candidate source files were exported through a temporary Git index into an empty directory, excluding local media, saves, dependencies and generated output. With Node 22.22.1 and npm 9.2.0, the working directory and the clean export produced identical HTML. The clean installation used the offline package cache. A fresh environment can use the registry with the same lockfile.

```sh
npm ci
npm run verify
sha256sum dist/ts-NDS.html dist/app/index.html
```

The initial Milestone 9 build at both HTML paths contained **226,512 bytes** with SHA-256 `e3b5af596b2202e1013d839a5b7aa261a8cf6d026bffad911da9bcc19923ddbf`. Verification passed 203 tests, two 600-frame replays, a 600-frame mid-transfer restore and offline Chrome checks at 44.1 and 48 kHz. The [offline checks](../tests/preview.mjs) compare the embedded font, license and standby WebP against the checked-in files. The build has no dependency on local cards. No public download was produced or checked.

After the cutscene and interrupt changes, `npm run verify` passed 211 tests, the two 600-frame replays, the 600-frame restore during a cartridge write and the offline browser checks. The rebuilt files at both paths contained **231,287 bytes** with SHA-256 `953d86743c89009f4c413a39ea4629ec83f328304299026afb63192915d19fe5`.

### ARM9 instruction-cache follow-up

With ARM7 asleep, ARM9 can execute consecutive ARM instructions from the same verified 32-byte I-cache line. The first fetch still checks the mapping and takes a grant on a miss. The loop stops at the end of that line, an external grant, branch, synchronization request or deadline. It reads the cached words until eviction or invalidation. ITCM keeps its live 512-byte window. See the [600-frame comparison](POTENTIAL_OPTIMIZATIONS.md#arm9-implementation-check) for delivery times, native output, interrupt and DMA checks, and the separate Web Audio change.

The ARM9 follow-up builds at `dist/ts-NDS.html` and `dist/app/index.html` each contained 231,743 bytes with SHA-256 `3fbc720c6229b9e4bea53c1529da11b0c71b49766ee53a7aef4b3c0338e8e748`. The full verification passed 217 tests and the offline Chrome checks on the preview and standalone pages. The Star Relay replay and mid-write restore matched the prior report apart from elapsed time.

Against commit `69a0980`, the same 29-card startup comparison matched both screens and native audio for all 630 frames and matched all 29 final NDSS snapshots. The new build also loaded all three longer reference snapshots and reproduced the next frame and state. These startup checks cover a different workload from the extended Castlevania fight.

### Graphics and scheduling follow-up

The [graphics comparison](POTENTIAL_OPTIMIZATIONS.md#graphics-and-scheduling) covers the accelerated geometry command path, clipping, texture coordinates, grayscale interpolation and VRAM reads. A geometry event can continue the current ARM9 batch when it lands alone at the next issue tick. The first FIFO write still schedules a deadline. DMA requests, stalls, IRQs and simultaneous edges still go through arbitration.

The two standalone paths contain identical 232,832-byte files, SHA-256 `1e401a06ea60377fde3c622ec7f82576bdbbf94245c3ae09c030c2822199f591`. `npm run verify` passed 224 tests, both offline browser entry points, two 600-frame Star Relay runs and 600 frames after restoring an in-progress cartridge write. The prior replay report matched apart from elapsed time. NDSS remains at version 1. Four local games matched the previous build over 2,880 frames. The earlier Golden Sun failure required a separate [ARM9 register check](../tests/devices.test.mjs).

## Standby artwork verification

The [master PNG](../assets/standby.png) combines the original native canvas pixels without the shell, separator, prompt or display filters. Both 256 × 192 halves of the PNG and the initial lossless WebP matched the original rendered canvases in offline Chrome. The [optional export](../scripts/build-art.mjs) checks size and decoded pixels before replacing the WebP.

The preview bundle imports the WebP as a data URL so a local file can read back the canvas for stylus clearing. The standalone build carries that same URL. [Browser tests](../tests/preview.mjs) verify that both bundles contain the exact WebP once, compare each LCD with its source rows and check that drawing and clearing leave the upper LCD untouched. The expected pixels come from the current WebP, so contributors can choose a different compression level. See [artwork instructions](../README.md#standby-artwork).

## Preview verification

Node 22.22.1 and Chrome 159.0.8154.58 on Linux, Milestone 0.

- `npm run verify` checks strict TypeScript, including the headless subset, the original 16 unit tests and both offline browser entry points. The [browser checks](../tests/preview.mjs) exercise six viewports from 320 × 640 through 1440 × 900, pointer clamping, multiple touches, keyboard release, two simulated controllers, reconnection, blocked APIs, card selection and sound control. They check that both standalone paths have identical bytes.
- `npm run inspect -- roms` accepted all 28 local NTR headers. Only the first 512 bytes and file length were inspected. No commercial program ran. Local media is optional and excluded from the repository.
- Render the [system diagram](../assets/nds-architecture.svg) at README width. Check labels against their card boundaries, confirm local links and keep the editable SVG outside the HTML payload.

The Milestone 0 preview did not execute cards. [Milestone 7](#milestone-7-verification) adds browser direct boot. Firmware reset remains a separate headless option.
