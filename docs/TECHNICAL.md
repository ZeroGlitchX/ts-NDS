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

The browser uses [card inspection](../src/card.ts) and [button and stylus samples](../src/inputState.ts). The headless [machine](../src/machine.ts) runs the generated test separately in Node. The preview decodes [*Valley Lights*](../assets/standby.webp) once, draws the two halves at native resolution, then enables the stylus so Clear restores the lower half. The [audio controls](../src/audioControls.ts) run a separate DS mixer test through Web Audio. Neither the preview nor its sound test advances a card session. The diagram in the README labels the target hardware separately from these preview features.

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

The preview packs the low ten controls in KEYINPUT order and places X/Y in host bits 10/11. Convert to active-low `KEYINPUT` at `0x04000130`. On ARM7 `EXTKEYIN` at `0x04000136`, X/Y occupy bits 0/1, pen down is active low on bit 6 and lid closed sets bit 7. The open, idle preview reports `0x03FF` and `0x007F`. Inspect `.handheld` data attributes `data-keyinput` and `data-extkeyin` while holding buttons. The one-piece preview keeps the emulated lid signal open.

The bottom canvas gives integer LCD coordinates. The [headless touch controller](#card-touch-and-clock) converts recorded LCD positions to raw SPI samples. Browser input remains independent until Milestone 7.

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
| `DMA0–3` from `0x040000B0` | Each CPU has four independent channels. A read and a write take separate slots. Sources and destinations advance according to the control fields. A stalled write retains its data. Repeat, destination reload, IRQ and ARM9 fill registers are tested. External start events can be signaled through `triggerDma`. The LCD scheduler supplies blanking, display-start and FIFO requests. Card and geometry requests are planned. |
| `TM0–3` from `0x04000100` | Each CPU has four 16-bit timers with reload, prescaling, overflow chaining and interrupt requests. One base clock is two ticks. |
| `IME`, `IE`, `IF` at `0x04000208/210/214` | A pending request survives masking. Writing a one acknowledges that bit. FIFO empty and receive-ready interrupt conditions latch on rising edges, including enabling an already true condition. IPCSYNC also requires peer enable. |
| ARM7 `HALTCNT` and ARM9 `MCR p15,0,Rd,c7,c0,4` | ARM7 wakes on enabled pending requests. The ARM9 wait also requires IME. CPSR.I independently controls vector entry. Device deadlines advance while both processors wait. |
| ARM9 `DIVCNT` and `SQRTCNT` at `0x04000280/2B0` | Operand and control writes restart the corresponding operation. Division takes 36 or 68 model ticks and integer square root takes 26. BigInt keeps 64-bit operands exact. Tests include signed overflow, divide by zero and values immediately below a perfect square. |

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

**Accuracy limits** — These hashes and deadlines describe the model. No instrumented NTR-001 capture was available. The renderer samples a row at the ARM9 HBlank edge. Dot-level register changes, sprite fetch budgets, VRAM contention, precise FIFO request timing, LCD power transitions and some window edge cases still need hardware comparison. Texture mappings and the 3D input await Milestone 6. The browser continues to run the console preview independently of this headless experiment.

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

The [direct-boot services](../src/services.ts) cover WaitByLoop (03), IntrWait and VBlankIntrWait (04–05), Halt (06), ARM7 Sleep (07), Div (09), CpuSet and CpuFastSet (0B–0C), Sqrt (0D), CRC16 (0E) and a debugger-absent reply (0F). The wait calls use a simplified enabled-pending mask and acknowledge matching interrupt flags. They do not reproduce the full BIOS interrupt-check protocol. Small original ARM routines save scratch registers and dispatch hardware IRQs through the guest pointers at DTCM + `0x3FFC` and `0x0380FFFC`, following the [GBATEK interrupt map](https://doc.kodewerx.org/documents/gbatek.html). A test returns from each guest handler into interrupted Thumb code. Unknown services stop with CPU, tick, PC, opcode and requested operation.

For optional local tests, supply `--firmware` alone with a card to use the settings in direct boot. Add both BIOS files to start at reset. Keep these paths inside the ignored directories.

```sh
npm run boot -- --card roms/example.nds --firmware firmware/firmware.bin
npm run boot -- --card roms/example.nds --firmware firmware/firmware.bin --bios9 bios/bios9.bin --bios7 bios/bios7.bin
```

### Card, touch and clock

[Slot-1](../src/slot1.ts) models decoded header (00), dummy (9F), ID (90/B8) and data (B7) requests. EXMEMCNT grants the port to one CPU. Each word waits for the owner to read CARD_DATA_RD before scheduling another. DMA uses ARM9 timing 5 or ARM7 timing 2, with optional completion IRQ 19. [Card tests](../tests/slot1.test.mjs) cover ownership, gaps, address redirection, 4 KiB wrapping, trimmed data and the [empty Slot-2 bus](https://pcy.be/tmp/img/gbatek.pdf#page=139). [NitroFiles](../src/nitro.ts) checks filename, allocation and overlay tables and returns raw file extents for inspection. Guest software must read and interpret the bytes through Slot-1. Encrypted commands, overlay decompression by the host and save-device writes are outside this model.

The [SPI controller](../src/spi.ts) times transfers, holds chip select across bytes and can issue completion IRQ 23. The pen uses the serial format and power control in [TI’s TSC2046 data sheet](https://www.ti.com/lit/ds/symlink/tsc2046.pdf#page=16). PENIRQ appears on EXTKEYIN bit 6. X and Y come from two calibration points, with synthetic pressure and no analog noise. Optional 256 or 512 KiB firmware is read-only. The loader checks both user-record CRCs and the seven-bit update counter, including rollover. Without firmware, the model supplies a generated calibration record. [GBATEK](https://doc.kodewerx.org/documents/gbatek.html) describes DS card ports, user settings, key inputs, SPI and the RTC.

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

The browser’s **Test** button programs three PCM16 voices on a separate instance of the same mixer. [Web Audio output](../src/audio.ts) submits 512-frame stereo buffers at the model rate and lets the browser resample to the device rate. Up to four blocks, about 62.6 ms of sample data, can be scheduled. An overrun replaces old blocks with the newest one. Pausing stops and disconnects every pending source and drops any partial block.

The [input meter](../src/audioControls.ts) requests the browser microphone only on **Enable**. No live stream is recorded, persisted, transmitted or monitored through the speakers. Cancelling a pending request releases any late grant. Hiding the page, leaving it, suspending audio or changing devices stops playback and releases the microphone. The meter uses the same ADC conversion as SPI. Connecting live input to a running card belongs to Milestone 7.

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

## Standby artwork verification

The [master PNG](../assets/standby.png) combines the original native canvas pixels without the shell, separator, prompt or display filters. Both 256 × 192 halves of the PNG and the initial lossless WebP matched the original rendered canvases in offline Chrome. The [optional export](../scripts/build-art.mjs) checks size and decoded pixels before replacing the WebP.

The preview bundle imports the WebP as a data URL so a local file can read back the canvas for stylus clearing. The standalone build carries that same URL. [Browser tests](../tests/preview.mjs) verify that both bundles contain the exact WebP once, compare each LCD with its source rows and check that drawing and clearing leave the upper LCD untouched. The expected pixels come from the current WebP, so contributors can choose a different compression level. See [artwork instructions](../README.md#standby-artwork).

## Preview verification

Node 22.22.1 and Chrome 159.0.8154.58 on Linux, Milestone 0.

- `npm run verify` checks strict TypeScript, including the headless subset, the original 16 unit tests and both offline browser entry points. The [browser checks](../tests/preview.mjs) exercise six viewports from 320 × 640 through 1440 × 900, pointer clamping, multiple touches, keyboard release, two simulated controllers, reconnection, blocked APIs, card selection and sound control. They check that both standalone paths have identical bytes.
- `npm run inspect -- roms` accepted all 28 local NTR headers. Only the first 512 bytes and file length were inspected. No commercial program ran. Local media is optional and excluded from the repository.
- Render the [system diagram](../assets/nds-architecture.svg) at README width. Check labels against their card boundaries, confirm local links and keep the editable SVG outside the HTML payload.

The preview does not run commercial games or boot firmware. The tests simulate browser gamepads and issue a Web Audio playback request. Physical input, audible output and real DS measurements remain open.
