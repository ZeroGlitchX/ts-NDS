# ts-NDS gameplay performance audit

[README](../README.md#compatibility) · [External audit](optimization_audit.md) · [Milestone 9 measurements](TECHNICAL.md#milestone-9-verification) · [Retesting after a V8 update](#retesting-after-a-v8-update)

**18 December 2026 · Keep Milestone 9 as the reference.** The first skeleton fight in *Castlevania — Dawn of Sorrow* reproduced the reported slowdown. A narrow ARM9 instruction-cache experiment was the strongest candidate. It still missed the [16.72 ms frame budget](../src/session.ts) by a wide margin. The [600-frame follow-up](#arm9-implementation-check) covers the implemented cache-line change and the separate browser playback adjustment. The [graphics follow-up](#graphics-and-scheduling) compares the next changes in the same fight and the Chinatown Wars opening.

## Decisions

Keep **NDSS v1**, **exact channel clocks** and **bit-identical rasterization**. The first pass measured the CPU change with the existing audio queue before testing browser playback separately.

| External proposal | Recommendation | Reason |
| --- | --- | --- |
| P0-1 · ARM blocks and stalls | **Implemented for ARM9 in ARM state.** Split off Thumb, ARM7 and dual-CPU work. Keep precise exceptions. | The cache-line variant improved combat timings. A late fault check can commit a failed load. |
| P0-2 · Data mappings and typed views | Retest read reuse during video decode. Defer stores, block transfers and cache repacking. | The isolated last-line read shortcut fell within control variation in combat. |
| P0-3 · DMA, deadlines and sound | Handle isolated GX edges in the current ARM9 batch. Keep the individual DMA beats and exact sound clocks. | Reusing DMA objects and masking timer scans each gave inconclusive timings. Deferring a sample fetch changed native PCM. |
| P1-4 · Geometry and rasterization | Skip redundant clipping and unused texture coordinates. Reuse identical channel calculations. Defer further depth changes. | A constant vertex color can round down by one in the reference. |
| P1-5 · 2D and VRAM | Read single banks directly. Profile windows and sprites independently. | Single-bank reads dominated the sampled scenes. Mapping changes and overlapping banks still matter. |
| P2-6 · Browser output | Test packed color conversion separately. Defer buffer recycling until allocation traces justify it. | The conversion matched all 262,144 colors. Worker round trips already exceed the budget in combat. |

## What was measured

The [external audit](optimization_audit.md) identifies useful workloads. Its 26.30 ms active subset, 70.50 ms transition subset and 60.82 ms Mario sample are reported **core means**. They would need about 36%, 76% and 73% less core time respectively to reach budget, even before presentation. Their inputs and precise sampling windows were unavailable. With neutral input here, Castlevania frame 2400 showed the intro and Mario frame 1500 showed the game-selection menu. The runs below have their own route and labels.

Do not add the projected savings. CPU batching changes memory and scheduling costs together. The audit assigns 40.8% of samples to 3D on the Castlevania **title** and 9.8% in its **gameplay** column. Neither percentage describes the cost of the separate 71 ms spikes. The projected 11–13 ms gameplay time remains unverified. How much further this version of V8 can go remains open.

### Reproducible combat route

The working tree included uncommitted changes beyond `3218a8`. The [standalone](TECHNICAL.md#reproducible-local-build) and an independent rebuild were byte-identical at 231,287 bytes, SHA-256 `953d86743c89009f4c413a39ea4629ec83f328304299026afb63192915d19fe5`. The host reported an AMD Ryzen 7 260. Experiments used temporary copies of the compiled modules. Keep commercial cards, saves and snapshots local.

Use ACVE revision 0, [normalized card digest](../src/state.ts) `691447ec328da736ec4b88890df341b16e1c089acd99ed537bb7991f19c1ceb8`. Direct boot a fresh [Session](../src/session.ts) with RTC `946684800`, no prior save or microphone and the lid open. Number frames from 1. Submit one sample before each frame at guest tick `(f - 1) * 1120380`. The pen signs the new file and confirms it. Start skips the narrative.

```js
function input(f) {
    const i = f - 970
    const pen = i >= 0 && i < 24 ? { x: 83 + 4 * i, y: 65 + 3 * (i % 6) }
        : f >= 1000 && f <= 1007 ? { x: 211, y: 116 } : undefined
    const held = f <= 600 ? 0 : f <= 1560 ? Number(f % 60 === 25)
        : f === 1570 ? 8 : Number(f % 30 === 25)
    return { held, pen, closed: false }
}
```

Use frames **1921–2040** for the fight. The model targets 59.83 frames per second. The [stock benchmark](../scripts/benchmark.mjs) starts with neutral controls. Its `--skip` option alone cannot reach this scene. The [standard replay](../scripts/replay.mjs) uses Star Relay inputs. The following SHA-256 values identify the route independently of the temporary test harness.

| Checkpoint or raw stream | SHA-256 |
| --- | --- |
| NDSS after frame 1800 | `ce3049df6ed28983511aad5a952708a42042b4c162af97c46f8433d845723d79` |
| NDSS after frame 1920 | `c8ac163fb954791355af8686417997c8419c19e8a1c1327e0c72c7eaa530b322` |
| Upper LCD, frames 1921–2040 | `08843ad5ebb53ba7aa7482f4bdf24667757b2a03cd83913a657d22652497723f` |
| Lower LCD, same frames | `bd529cb173da1d9272d5c14d6dca44c9d2e8c76d2d7fc846f8b4dfa9bae99e64` |
| Native interleaved stereo, same frames | `f86dd4ea4dac8fcdfce2e1446ebb04ebb3630d3c457b7a489fb221a660037360` |
| NDSS after frame 2040 | `6cec1ec8469fdf54b306a6f913a0007cc7b490d9795140325d2197fa6923dfed` |

### Initial offline Chrome delivery

Chrome 159.0.8154.58, V8 15.9.128.52, fresh headless offline profile per run. A temporary Playwright probe restored the reference snapshot through the worker after boot, replayed 120 warm-up frames from frame 1800, then measured 120 consecutive deliveries. **A** is the original HTML, **B** its identical rebuild and **I** the ARM9 line experiment. The rows are in run order.

| Pass | Build | FPS | Delivery median / p95 (ms) | Worker round trip median / p95 (ms) | Gaps | Extended / shortened blocks |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | A | 32.76 | 30.2 / 32.8 | 29.4 / 32.0 | 6 | 51 / 1 |
| 1 | I | 35.08 | 28.2 / 30.8 | 27.5 / 30.2 | 9 | 44 / 0 |
| 1 | B | 33.08 | 30.0 / 32.4 | 29.2 / 31.7 | 9 | 49 / 2 |
| 2 | B | 32.43 | 30.6 / 33.4 | 30.0 / 32.7 | 2 | 55 / 2 |
| 2 | A | 33.11 | 30.0 / 32.6 | 29.3 / 31.2 | 5 | 50 / 0 |
| 2 | I | 35.20 | 28.2 / 30.8 | 27.5 / 29.9 | 8 | 42 / 2 |
| 3 | I | 35.64 | 27.8 / 29.9 | 27.2 / 29.2 | 13 | 41 / 0 |
| 3 | B | 32.76 | 30.3 / 32.6 | 29.6 / 31.8 | 4 | 51 / 1 |
| 3 | A | 32.65 | 30.6 / 32.5 | 29.9 / 31.8 | 6 | 52 / 2 |

Delivery measures the 119 intervals between `data-tick` updates after canvas submission. Round trips include messaging and output copies. Neither measures physical display latency. Each run scheduled 128 audio blocks. A gap is a scheduled start over 0.1 ms past the previous end. Lengths above or below 512 samples indicate playback adjustment.

The cache-line change saved about **2 ms per frame** here, beyond the observed spread of controls. Even the fastest worker median was 27.2 ms. The prototype extended fewer blocks but scheduled **8–13 gaps** versus **2–9** on the controls. The original queue reacted to [remaining lead](../src/audio.ts) below 22 ms or above 60 ms. A single 22 ms frame does not predict a stretch.

### Headless core experiments

Node 22.22.1, V8 12.4.254.21-node.35. Each run used a fresh process, 60 warm-up frames, then a second restore at frame 1920. Only `Session.frame` was timed. Copy the borrowed LCD and PCM views before advancing, hash the raw bytes in order outside timing, then hash the final v1 snapshot. Cells show **median / p95 in ms** over 120 frames per pass. All timed frames exceeded budget.

| Build | Pass 1 | Pass 2 | Pass 3 | Longest (ms) |
| --- | ---: | ---: | ---: | ---: |
| A · unchanged | 33.45 / 36.15 | 34.01 / 36.95 | 34.43 / 36.25 | 41.65 |
| B · identical rebuild | 33.21 / 35.49 | 33.66 / 36.14 | 34.36 / 36.63 | 40.46 |
| I · ARM9 instruction line | 31.81 / 34.10 | 32.32 / 35.26 | 32.21 / 34.82 | 49.03 |
| R · last D-cache read line | 33.23 / 35.50 | 33.31 / 36.40 | 33.77 / 36.96 | 41.95 |
| M · active sound timer mask | 34.37 / 37.37 | 33.78 / 37.11 | 34.31 / 37.12 | 43.91 |
| D · reusable DMA origins | 34.63 / 37.65 | 33.55 / 36.21 | 33.91 / 37.12 | 42.03 |

Orders were `A R I M D B`, `B D M I R A` and `M B I R A D`. All 18 runs matched both LCD digests, native audio and the final snapshot. Only the instruction-line experiment moved the median and p95 below both controls in every pass. The longest individual stall still occurred on that build. The controls indicate variation on this host, with no formal confidence interval. The runtimes and measurement boundaries differ, so subtracting Node times from Chrome timings would misestimate browser overhead.

### Workload counters

Separate instrumented reference runs, rounded means per emulated frame. ARM9 steps count calls to `step`, including retries and exceptions. Extra ARM instructions executed inside `continueArm` are separate. DMA beats count read and write attempts individually. GX writes count only ARM9 DMA writes to `0x04000400–0x040005ff`. Sound counts calls to `advance`, which may coincide with other device events.

| Window | ARM9 steps / extra ARM | Thumb steps on ARM9 | Scheduler calls | DMA beats / GX writes | Sound calls | Triangles / pixel calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| ACVE title, neutral 961–1005 | 22,620 / 5,846 | 257 | 5,441 | 8,192 / 0 | 547 | 32 / 98,203 |
| ACVE fight, 1921–2040 | 173,205 / 4,834 | 186 | 45,937 | 9,072 / 0 | 10,101 | 1,188 / 152,729 |
| ACVE same route, 2401–2424 | 200,434 / 4,910 | 182 | 46,817 | 7,151 / 0 | 7,116 | 1,254 / 159,974 |
| A2DE rev 0 menu, neutral 1501–1524 | 199,937 / 121,453 | 195 | 139,508 | 79,010 / 38,800 | 14,229 | 1,745 / 8,946 |

The title called [Renderer.draw](../src/renderer.ts) on all 45 frames. Display-list reuse cannot explain its speed in this window. On the route into combat, frame 1601 alone issued 791,940 ARM9 steps with just 32 DMA beats. Treat that loading burst, sustained combat and the GX-heavy Mario menu as separate tests. A reproducible room-to-room traversal and a second playable route are still open.

### Earlier title and cutscene measurements

These are the [previous offline Chrome results](TECHNICAL.md#cutscene-and-title-checks). Each scene used 36 warm-up frames and 240 measured frames with neutral input. The p95 is the 95th percentile of frame delivery intervals. The last column counts blocks the player lengthened out of 256 submitted blocks.

| Scene | FPS | p95 (ms) | Scheduled gaps | Extended blocks |
| --- | ---: | ---: | ---: | ---: |
| Dawn of Sorrow title | 59.85 | 19.0 | 0 | 0 |
| Chinatown Wars plane sequence | 48.50 | 36.5 | 2 | 43 |
| Final Fantasy III opening | 58.19 | 32.3 | 0 | 16 |
| Heroes of Mana opening | 43.94 | 32.7 | 1 | 57 |

## How the proposals held up

### P0-1 · ARM execution

On average 168,941 of 173,205 ARM9 step calls started in main RAM in the fight. Only 186 started in Thumb state. Prototype I broadened the [ARM-state loop](../src/arm.ts) to `pc < 0x03000000`. For main RAM, [Cp15.instructionRam](../src/cp15.ts) returned the last 32-byte instruction view only on an exact `(address >>> 5) * 2 + Number(user)` fetch-tag match. The final eligible instruction was at `(pc | 31) - 3`. ITCM kept its existing 512-byte bound. The experiment left all fetch misses, decoder exits, exceptions and [dual-CPU scheduling](../src/machine.ts) alone.

Retain those restrictions for a first patch. Test same-line code writes, CP15 invalidation, privilege and endian changes, IRQs, last-word branches, grants and stalls on a later instruction. For a later paired loop, recompute the peer after every change of owner. The current `peer` variable refers to the initially opposite processor. Stop at the earlier of the peer slot and next event, and account for the last actual issue tick on an I/O wake.

Keep immediate fault exits. [Arm.transfer](../src/arm.ts) assigns a load result directly to the destination register. A placeholder return followed by a flag check after transfer can already have changed that register or PC. A block retry must retain its completed prefix, pending opcode and next register. A separate Node `--trace-turbo-inlining` run showed `issue` inlined into both loops and `fetch` into `step` inside a try block. It declined to inline `step`. The trace does not establish the catch blocks as the cause. Combat averaged only 5.1 main-RAM stalls per frame.

### P0-2 · CP15 and state compatibility

[CP15](../src/cp15.ts) already caches permissions by 4 KiB page, read/write and privilege. In combat 33,026 of 67,607 data checks per frame reused that result. The address mapper also handles instruction fetches, TCM and uncached accesses. Counting all calls as full D-cache searches overstates the opportunity. The number of DataView instances alone gives no evidence of a megamorphic call site.

Prototype R retained the last successful D-cache read view, keyed by 32-byte address and privilege, replacing it on another mapped D-cache read and clearing it on CP15 writes. About 7,398 of 42,475 data reads per frame qualified (17.4%). Try the same counter in Heroes of Mana and Final Fantasy III before extending this. Any write shortcut must preserve dirty transitions, write-through grants, write misses and [stack restoration tracking](../src/bus.ts). Invalidate retained views on replacement and maintenance. Preserve subview offsets, alignment and a DataView fallback for endianness.

[NDSS v1](../src/state.ts) walks enumerable keys, records each backing buffer once and checks a layout digest. Use ECMAScript `#private` fields for **derived** data. Rebuild masks and mappings from restored values or invalidate them before first use. TypeScript `private` alone still exposes ordinary fields. A hidden field cannot safely own guest state. Replacing 384 line buffers with two stores changes the schema even with identical total bytes. Defer that experiment until it has a measured benefit and either a v1-compatible codec or a tested migration.

### P0-3 · DMA, deadlines and audio

Prototype D reused one [DMA origin](../src/machine.ts) per processor. Test allocation pressure on the Mario menu before pursuing it. Reuse does not reduce the number of DMA beats.

Two checks rule out the proposed scheduling shortcuts as written.

- A 32-bit COLOR write to [powered, idle GX](../src/gx.ts) at offset `0x480` and tick 100 moved its deadline from infinity to 102. The request stayed true and IRQ stayed false. Batching on signal changes alone can miss that edge. Re-evaluate the stop tick while preserving FIFO retry, IRQ 21, peer arbitration and 112-word burst limits.
- Reading a ready [Slot-1 word](../src/slot1.ts) at `0x04100010` schedules the next word when more data remains. A deadline cache invalidated only by device advances and MMIO writes can miss this read side effect.

Prototype M used an active bitmask for the [channel timer](../src/sound.ts) scans, preserving channel order, mixing and every deadline. It rebuilt the mask after register changes and lazily on restore. Future multi-period stepping must preserve intermediate memory reads, busy clears, held levels, bias, both captures, DAC samples and snapshot state. The 547 or 548 stereo pairs per frame describe output cadence. They do not bound the number of observable channel events.

**Audio counterexample.** At tick 0 write `0x807f` to `0x500`, source `0x02000000` to `0x404`, timer `0xffb0` to `0x408`, length 4 to `0x40c` and `0x8000007f` to `0x400`. Keep both captures off. Channel 0 reads its first PCM8 word at tick 1280. Replace `0x10101010` with `0x70707070` at tick 1500 without touching sound registers. Advancing through the write boundary gave **(64, 0)** at tick 2048. Delaying all work until tick 2048 gave **(448, 0)**. Any lazy model would also need to observe DMA, writeback and remapping of sample memory. Keep exact scheduling.

### P1-4 · Geometry and pixel parity

An all-inside check in [clip](../src/geometry.ts) with positive W and all six planes satisfied matched both screens, audio and final state over frames 1921–1944. The [follow-up](#graphics-and-scheduling) measured it alongside separate VRAM trials. Scratch vertices and matrices must never alias submitted polygons or saved state. For untextured polygons, skip only the unused S/T interpolation. Keep shading and coverage.

[Renderer.triangle](../src/renderer.ts) already rejects normal depth failures before color interpolation. Test `zNum >= oldZ * area` before division only for ordinary Z with positive area and exact, bounded integer products. Keep equal-depth, shadow and W-buffer paths unchanged. Preserve the border flag even when edge marking is off. It is written into the serialized flags buffer.

- **Uniform color fails strict parity.** For subpixel vertices `(0,0), (32,0), (0,32)` with W values `4096, 4096, 4108`, red 63 at every vertex and an opaque untextured surface, the reference at pixel (0,0) computes `62.99999999999999` and stores 62. Hoisting stores 63. The first 24 combat frames matched with the shortcut, illustrating why this synthetic case matters.
- **Reciprocal multiplication fails in combat.** Replacing the RGB and S/T divisions with reciprocal multiplies first changed 29 lower-LCD pixels at frame 1923. The first changed word at index 3787 went from 132320 to 128223. Keep the divisions and recompute perspective weights from integer edges. Repeated floating-point additions also need independent parity proof.

### P1-5 · 2D and VRAM

Combat averaged 261,787 [VideoWindow](../src/vram.ts) reads per frame. Every read in that window selected exactly one bank. The direct read uses the existing mirrored offset and needs no new views. Preserve zero for unmapped reads, OR for overlapping reads and writes to every mapped bank. Rebuild on remap and restore. Check [window priority](../src/engine2d.ts), wraparound and OBJ windows per scanline. If caching [sprite indices](../src/objects.ts), invalidate on all OAM writes including HBlank DMA. Bit 9 doubles affine bounds but disables a non-affine sprite.

### P2-6 · Output and presentation

[Worker output](../src/worker.ts) copies borrowed frames before transferring them. Two LCDs plus 547 stereo pairs occupy 395,404 bytes, about 22.56 MiB/s at full speed, excluding saves. Recycled destination buffers still require a copy unless ownership changes. Never detach the live machine buffers. Cover pause, reset, import, worker replacement and eject before pooling.

Two 512-entry tables for the low and high nine bits, combined by OR, matched the [player's expansion](../src/player.ts) for every RGB666 value. On little-endian hosts use `0xffBBGGRR` for RGBA bytes and keep a byte fallback. Measure canvas submission and allocation pauses separately. No browser speedup was measured for this idea.

## Regression checks and next steps

A continuous ACVE boot reproduced the three snapshot hashes and all three streams above. The instruction-line prototype passed **211 Node tests**. Its [Star Relay replay](../scripts/replay.mjs) matched the reference report except for elapsed times, including two 600-frame runs and 600 frames after restoring a partial AUXSPI write at tick 7,541,251. These short retail comparisons did not independently check IRQ and DMA timestamps, interactive latency or sustained audible quality.

### ARM9 implementation check

The local reference commit was `69a0980`. The new ARM-state loop runs only inside the last verified I-cache line or ITCM block and preserves the ordinary fetch reset of `writeThrough`. That reset matters when a shared-WRAM store hits the D-cache without taking a main-RAM grant. Without it the following arithmetic instruction left a different flag in the snapshot. The [scheduler tests](../tests/scheduler.test.mjs) compare snapshots against separate single-step runs across invalidation, line boundaries, an endian switch, timer IRQ, write-through and a stalled block load.

From the same reference state at frame 1560, both builds produced identical LCD and native stereo streams through frame 2520. A separate comparison recorded the tick and order of IRQ requests, exceptions, DMA reads and writes, and stalls without turning on single-step tracing. During frames 1921–2520 all 6,778,286 interrupt requests (including repeated assertions), 4,545,648 DMA beats, 2,811 stalls and 144,845 exceptions matched. NDSS snapshots matched at frames 1800, 1920, 2040, 2220, 2400 and 2520. The final SHA-256 was `8b7ea65e4cb7060bcc65d7a318f4aeff36af9ba012c40deb4ef051ffe6dfff21`.

The extended offline Chrome run used the same combat inputs and host as the short experiment. Each fresh profile restored frame 1800, warmed up for 120 frames and measured the next 600 frames, including the tutorial prompt near the end. Each run scheduled 641 blocks at a device rate of 48 kHz. The tables use the same delivery and gap definitions as the short run.

**CPU comparison.** A and B were identical copies of the committed standalone. Build I used the TypeScript ARM9 change with the original playback queue. It improved median and p95 delivery in all three runs but scheduled more gaps.

| Build in run order | FPS | Delivery median / p95 (ms) | Worker median / p95 (ms) | Gaps | Total gap (ms) | Extended / shortened |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 31.10 | 31.7 / 35.0 | 31.0 / 34.3 | 14 | 98 | 295 / 6 |
| I | 34.36 | 28.9 / 31.9 | 28.1 / 31.1 | 38 | 249 | 228 / 2 |
| B | 32.85 | 30.1 / 33.3 | 29.4 / 32.5 | 25 | 158 | 258 / 4 |
| B | 32.32 | 30.7 / 33.7 | 30.1 / 33.0 | 22 | 133 | 270 / 3 |
| A | 32.30 | 30.7 / 33.6 | 30.1 / 32.9 | 24 | 161 | 266 / 8 |
| I | 34.60 | 28.7 / 31.3 | 28.0 / 30.8 | 32 | 206 | 233 / 5 |
| I | 34.68 | 28.6 / 31.4 | 27.8 / 30.7 | 28 | 183 | 225 / 4 |
| B | 32.51 | 30.4 / 33.5 | 29.8 / 32.7 | 21 | 155 | 268 / 1 |
| A | 32.42 | 30.4 / 33.8 | 29.8 / 33.0 | 22 | 150 | 265 / 4 |

**Playback comparison.** A separate run with I recorded 41 gaps. Each followed a 42.7 ms jump on the Web Audio clock. With 24 ms queued and a normal 15.6 ms block, the next submission can arrive after the block ends. Build P adds the [adaptive playback threshold](../src/audio.ts) to I. It uses the most recent clock advance to decide whether to extend a block earlier. The threshold stays between 22 and 34 ms, falls by 1 ms per submission as timing recovers and resets on pause. The guest mixer and initial lead are unchanged.

| Build in run order | FPS | Delivery median / p95 (ms) | Worker median / p95 (ms) | Gaps | Total gap (ms) | Extended / shortened |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| P | 34.58 | 28.6 / 31.5 | 27.9 / 30.9 | 0 | 0 | 302 / 4 |
| I | 34.16 | 29.0 / 32.2 | 28.3 / 31.5 | 35 | 206 | 230 / 10 |
| I | 34.58 | 28.6 / 32.2 | 27.9 / 31.6 | 43 | 301 | 222 / 5 |
| P | 34.23 | 28.8 / 32.6 | 28.2 / 32.1 | 0 | 0 | 305 / 4 |
| P | 34.21 | 28.7 / 32.4 | 28.1 / 31.7 | 0 | 0 | 301 / 5 |
| I | 34.07 | 29.1 / 32.7 | 28.4 / 32.0 | 28 | 180 | 237 / 3 |

P scheduled no gaps during the measured windows. It extended 301–305 of 641 blocks, up from 222–237. The average lead at block start went from 25.7–26.0 ms to 27.3–27.5 ms. Repeated samples can still be audible, and the game still runs well below full speed. The [queue regression](../tests/audio.test.mjs) covers repeated clock jumps at simulated 44.1 and 48 kHz. The browser results measure scheduled starts. Physical speaker output and input latency remain unmeasured.

### Graphics and scheduling

The baseline here is the [ARM9 and playback build](TECHNICAL.md#arm9-instruction-cache-follow-up), SHA-256 `3fbc720c6229b9e4bea53c1529da11b0c71b49766ee53a7aef4b3c0338e8e748`. It includes both earlier changes. The candidate keeps NDSS v1, native sound timing, the playback queue and the original perspective divisions.

- [Geometry](../src/geometry.ts) checks all six clip planes and positive W together. An entirely visible primitive goes straight to projection, which copies the vertices before the strip is reused. Intersections still use the original plane order.
- [VRAM](../src/vram.ts) reads a single selected bank directly. The mirrored offset and signed tile words match the OR loop. Unmapped reads return zero. Overlapping mappings still combine every selected bank and broadcast writes.
- The [renderer](../src/renderer.ts) skips S/T interpolation when sampling is off. If each vertex has matching R, G and B components, all three channel expressions have the same operands. It computes the quotient once, including the case where white becomes 62. Vertices can differ in brightness. The [test](../tests/renderer.test.mjs) covers both a gradient and the rounding counterexample above.
- The [bus](../src/bus.ts) allows a geometry command to stay in the current batch only when the deadline and DMA request are unchanged, no geometry IRQ is asserted and the command succeeded. The first command on an idle FIFO still forces a new deadline check. With ARM7 asleep, the [scheduler](../src/machine.ts) handles a geometry event directly when ARM9 or its DMA channel is ready at that exact tick and no other deadline coincides. It returns to arbitration on request changes, IRQ, completion, HALT, retry or a competing deadline. Tracing still steps individual operations. [Regression tests](../tests/scheduler.test.mjs) compare snapshots against that path at an idle startup, a timer tie, DMA burst boundaries and a full FIFO.

**Short trials.** In the 120-frame fight, the previous build delivered 34.59–35.01 FPS, clipping alone 34.78–35.19 and single-bank VRAM alone 34.85–35.40. Both together delivered 35.50–36.09. Individual ranges overlap. A separate 240-frame test with the full set of changes delivered 37.61–37.85 FPS in the fight and 51.81–53.36 FPS in the plane sequence. The longer comparison below measures the combined change. It cannot assign savings to individual edits.

**Routes.** Use the [combat inputs](#reproducible-combat-route) above. For *Chinatown Wars* use YGXE revision 0, normalized digest `f03f300253a33050a40e94a53f4a1d6cd33c0b768a4156b62d75beeb6f436b96`. Use the same fresh boot settings. Press A for one frame at 1205, 1265, 1325, 1385 and 1445. Hold the pen at (35, 149) on frames 2660–2667 and (49, 81) on frames 2800–2807. Leave all other inputs neutral. The NDSS digest at frame 3120 is `cdfa91e8cddb265cede256cf45566a3533bee005c7416c7d90f74e9d179c99ef`.

**Parity.** Old and new headless sessions received identical input. All 2,880 pairs of native LCD frames and interleaved stereo blocks matched byte for byte. The same runs matched the tick, order and contents of IRQ requests, DMA reads and writes, stalls and exceptions. Both builds produced identical NDSS digests every 120 frames. The two *Advance Wars* checks started from fresh cards and pressed Start for one frame whenever `f % 60 === 25`.

| Card and frames | IRQ requests | DMA beats | Stalls | Exceptions |
| --- | ---: | ---: | ---: | ---: |
| ACVE 1801–2520 | 8,066,580 | 5,563,200 | 3,417 | 169,667 |
| YGXE 3121–3840 | 3,800,738 | 16,249,805 | 2,350 | 235,689 |
| YW2E 1–720 | 37,866 | 66 | 110,965 | 31,379 |
| AWRE 1–720 | 16,785 | 72,410 | 127,370 | 10,263 |

**Offline Chrome 159.0.8154.58 at 48 kHz.** Each run used a fresh profile and restored an old state. Each worker ran 120 warm-up frames. Measurements cover the next 600 consecutive frames, ACVE 1921–2520 and YGXE 3241–3840. A and B are byte-identical baseline copies. C and D use identical updated worker bytes. C used a temporary build with a symlink to the dependencies. Its main bundle used a longer dependency path and different minified identifiers. D is the rebuilt standalone. Times are in milliseconds. The worker column measures the message round trip, including transfer. The budget column counts trips over 16.72 ms. Gaps count scheduled starts over 0.1 ms late. Each run scheduled 641 audio blocks.

| Scene | Build | FPS | Delivery median / p95 / max | Worker median / p95 | Over budget | Gaps | Extended / shortened |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| ACVE | A | 34.71 | 28.5 / 31.2 / 44.8 | 27.8 / 30.5 | 600 | 0 | 303 / 6 |
| ACVE | C | 36.42 | 27.2 / 30.7 / 43.8 | 26.5 / 29.9 | 600 | 0 | 276 / 2 |
| ACVE | C | 35.93 | 27.5 / 30.5 / 42.6 | 26.9 / 29.9 | 600 | 1 | 282 / 4 |
| ACVE | B | 33.14 | 29.8 / 33.4 / 47 | 29.1 / 32.9 | 600 | 1 | 312 / 5 |
| ACVE | A | 32.91 | 30.1 / 33.9 / 47.1 | 29.5 / 33.1 | 600 | 0 | 319 / 3 |
| ACVE | C | 37.15 | 26.6 / 29.3 / 43.4 | 26 / 28.7 | 600 | 1 | 273 / 1 |
| YGXE | A | 50.34 | 25 / 33.2 / 42 | 21.7 / 32.6 | 302 | 0 | 144 / 33 |
| YGXE | D | 51.67 | 25.7 / 33.4 / 43.4 | 20.2 / 32.6 | 302 | 0 | 119 / 42 |
| YGXE | D | 52.95 | 24.6 / 31.8 / 46.6 | 19.4 / 31.1 | 302 | 0 | 107 / 50 |
| YGXE | B | 47.54 | 27.2 / 36.7 / 47.3 | 21.8 / 35.8 | 302 | 0 | 179 / 35 |
| YGXE | A | 49.46 | 24.7 / 34 / 39.6 | 20.9 / 33.4 | 302 | 0 | 152 / 30 |
| YGXE | D | 51.92 | 24.4 / 33.6 / 44.5 | 22.2 / 32.8 | 302 | 1 | 120 / 44 |
| ACVE | D | 37.04 | 26.7 / 29.7 / 42.1 | 26 / 28.9 | 600 | 1 | 272 / 3 |

Median FPS across the three runs per build rose from **33.14 to 36.42** in combat and **49.46 to 51.92** during the opening flight. The last ACVE row is an additional check of the rebuilt page, excluded from those medians. The worker exceeded the frame budget on every combat frame and on about half the flight frames. This explains why the plane sequence can still feel uneven. There were two scheduled gaps across the three C runs and one across the three combat controls. The flight had one scheduled gap across the three D runs and zero across the controls. Audio quality and controller latency still need hands-on testing.

The timings include natural host load variation. Some combat runs overlapped separate correctness checks and two interrupted browser batches resumed with fresh profiles. Only complete runs appear here. The changing controls make the precise percentage gain uncertain.

### Remaining checks

1. Record a separate room transition and a second game with active input. Include cold starts, the Mario GX workload and the opening videos. Keep the card revision, initial RTC, state digest, exact inputs and scene boundaries with every result.
2. Listen during sustained play and measure input latency. Continue comparing native streams and timestamped events independently of browser pacing.
3. Profile slow and fast frames separately in the plane sequence. Recheck texture fetches and the scanline loops before testing bounded early depth rejection. Keep the [rounding regression](../tests/renderer.test.mjs).

## How to decide

- **Profile separately.** Sample the worker and main thread during the same route. Check long frames for garbage collection, compilation or deoptimization. Collect timings without the profiler. If core execution fits the budget while delivery slips, investigate presentation and scheduling first.
- **Use duplicate controls.** Compare two copies of the unchanged build and one isolated change. Use the same machine, browser, power settings, audio rate and workload. Warm up for 120 frames, restore the same starting state, then measure 600 frames. Run at least three passes with alternating order and fresh browser launches. Check cold starts separately.
- **Report the distribution.** Keep each pass's median and p95 for core time and browser delivery, the fraction of core frames over budget, the longest stall, audio statistics and input latency. Include a sustained play check. Report whether the gain exceeds the spread between unchanged runs.
- **Compare behavior across builds.** Run `npm run verify`. Independently compare both native LCD streams, stereo PCM before playback adjustments, IRQ and DMA order with timestamps, and final machine state against the reference. Include earlier snapshots and a mid-transfer restore. A deterministic candidate can still differ from the reference.
- **Record the decision.** Adopt a change only when the gameplay gain repeats beyond control variation and the correctness checks pass. Retest inconclusive results. Defer proposals without a measured bottleneck. Reject changes that break timing or state compatibility. Evaluate hardware corrections separately with supporting evidence.

## Retesting after a V8 update

The current results leave the cause of the gameplay slowdown open. A browser upgrade could change performance without a source change. Test that possibility with the same standalone bytes, route, inputs and host on both browser versions. Record Chrome and V8 versions separately. Repeat the duplicate controls and compare worker time with end-to-end delivery. A browser-wide improvement by itself cannot identify the JIT as the cause.

Revisit deferred proposals one at a time against the new unchanged baseline. If a change now wins, repeat the behavior checks before recommending it.
