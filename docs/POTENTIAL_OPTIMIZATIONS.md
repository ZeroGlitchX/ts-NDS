# ts-NDS gameplay performance audit

[README](../README.md#compatibility) · [External audit](optimization_audit.md) · [Milestone 9 measurements](TECHNICAL.md#milestone-9-verification) · [Retesting after a V8 update](#retesting-after-a-v8-update)

**18 December 2026 · Keep Milestone 9 as the reference.** The first skeleton fight in *Castlevania — Dawn of Sorrow* reproduced the reported slowdown. A narrow ARM9 instruction-cache experiment was the strongest candidate. It still missed the [16.72 ms frame budget](../src/session.ts) by a wide margin. No prototype has been adopted.

## Decisions

Keep **NDSS v1**, **exact channel clocks** and **bit-identical rasterization**. Prioritize a small CPU change that can be tested independently. Preserve the existing audio queue while measuring guest performance.

| External proposal | Recommendation | Reason |
| --- | --- | --- |
| P0-1 · ARM blocks and stalls | **Test ARM9 ARM-state cache lines first.** Split off Thumb, ARM7 and dual-CPU work. Keep precise exceptions. | The cache-line variant improved combat timings. A late fault check can commit a failed load. |
| P0-2 · Data mappings and typed views | Retest read reuse during video decode. Defer stores, block transfers and cache repacking. | The isolated last-line read shortcut fell within control variation in combat. |
| P0-3 · DMA, deadlines and sound | Separate GX event profiling from exact sound work. Reject the proposed deadline invalidation and MMIO-only catch-up rules. | Reusing DMA objects and masking timer scans each gave inconclusive timings. Deferring a sample fetch changed native PCM. |
| P1-4 · Geometry and rasterization | Test clipping, unused texture coordinates and bounded early depth rejection separately. Keep the original interpolation. | A constant vertex color can round down by one in the reference. |
| P1-5 · 2D and VRAM | Start with one mapped bank. Profile windows and sprites independently. | Single-bank reads dominated the sampled scenes. Mapping changes and overlapping banks still matter. |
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

### Offline Chrome delivery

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

The cache-line change saved about **2 ms per frame** here, beyond the observed spread of controls. Even the fastest worker median was 27.2 ms. The prototype extended fewer blocks but scheduled **8–13 gaps** versus **2–9** on the controls. A longer listening and pacing test is essential before adoption. The queue reacts to [remaining lead](../src/audio.ts) below 22 ms or above 60 ms. A single 22 ms frame does not predict a stretch.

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

An all-inside check in [clip](../src/geometry.ts) with positive W and all six planes satisfied matched both screens, audio and final state over frames 1921–1944. Its speed remains unmeasured. Scratch vertices and matrices must never alias submitted polygons or saved state. For untextured polygons, skip only the unused S/T interpolation. Keep shading and coverage.

[Renderer.triangle](../src/renderer.ts) already rejects normal depth failures before color interpolation. Test `zNum >= oldZ * area` before division only for ordinary Z with positive area and exact, bounded integer products. Keep equal-depth, shadow and W-buffer paths unchanged. Preserve the border flag even when edge marking is off. It is written into the serialized flags buffer.

- **Uniform color fails strict parity.** For subpixel vertices `(0,0), (32,0), (0,32)` with W values `4096, 4096, 4108`, red 63 at every vertex and an opaque untextured surface, the reference at pixel (0,0) computes `62.99999999999999` and stores 62. Hoisting stores 63. The first 24 combat frames matched with the shortcut, illustrating why this synthetic case matters.
- **Reciprocal multiplication fails in combat.** Replacing the RGB and S/T divisions with reciprocal multiplies first changed 29 lower-LCD pixels at frame 1923. The first changed word at index 3787 went from 132320 to 128223. Keep the divisions and recompute perspective weights from integer edges. Repeated floating-point additions also need independent parity proof.

### P1-5 · 2D and VRAM

Combat averaged 261,787 [VideoWindow](../src/vram.ts) reads per frame. Every read in that window selected exactly one bank. Test a direct read from the sole bank with the existing mirrored offset before allocating more views. Preserve zero for unmapped reads, OR for overlapping reads and writes to every mapped bank. Rebuild on remap and restore. Check [window priority](../src/engine2d.ts), wraparound and OBJ windows per scanline. If caching [sprite indices](../src/objects.ts), invalidate on all OAM writes including HBlank DMA. Bit 9 doubles affine bounds but disables a non-affine sprite.

### P2-6 · Output and presentation

[Worker output](../src/worker.ts) copies borrowed frames before transferring them. Two LCDs plus 547 stereo pairs occupy 395,404 bytes, about 22.56 MiB/s at full speed, excluding saves. Recycled destination buffers still require a copy unless ownership changes. Never detach the live machine buffers. Cover pause, reset, import, worker replacement and eject before pooling.

Two 512-entry tables for the low and high nine bits, combined by OR, matched the [player's expansion](../src/player.ts) for every RGB666 value. On little-endian hosts use `0xffBBGGRR` for RGBA bytes and keep a byte fallback. Measure canvas submission and allocation pauses separately. No browser speedup was measured for this idea.

## Regression checks and next steps

A continuous ACVE boot reproduced the three snapshot hashes and all three streams above. The instruction-line prototype passed **211 Node tests**. Its [Star Relay replay](../scripts/replay.mjs) matched the reference report except for elapsed times, including two 600-frame runs and 600 frames after restoring a partial AUXSPI write at tick 7,541,251. These short retail comparisons did not independently check IRQ and DMA timestamps, interactive latency or sustained audible quality.

1. Implement only the guarded ARM9 line change in TypeScript for the next evaluation. Compare against single-step scheduling at irregular ticks, including a stalled block transfer. Keep [memory](../tests/memory.test.mjs), [scheduler](../tests/scheduler.test.mjs), [state](../tests/state.test.mjs), [sound](../tests/sound.test.mjs) and [rasterizer](../tests/renderer.test.mjs) regressions alongside the cases above.
2. Extend the combat test to 600 frames. Record a separate room transition and a second game with active input. Include cold starts, the Mario GX workload and the opening videos. Keep the card revision, initial RTC, state digest, exact inputs and scene boundaries with every result.
3. Check native streams and timestamped events separately from browser pacing. Investigate the extra scheduled gaps on the line prototype with a longer listening test. If that change holds up, test geometry and single-bank VRAM separately and repeat against the new baseline.

## How to decide

- **Profile separately.** Sample the worker and main thread during the same route. Check long frames for garbage collection, compilation or deoptimization. Collect timings without the profiler. If core execution fits the budget while delivery slips, investigate presentation and scheduling first.
- **Use duplicate controls.** Compare two copies of the unchanged build and one isolated change. Use the same machine, browser, power settings, audio rate and workload. Warm up for 120 frames, restore the same starting state, then measure 600 frames. Run at least three passes with alternating order and fresh browser launches. Check cold starts separately.
- **Report the distribution.** Keep each pass's median and p95 for core time and browser delivery, the fraction of core frames over budget, the longest stall, audio statistics and input latency. Include a sustained play check. Report whether the gain exceeds the spread between unchanged runs.
- **Compare behavior across builds.** Run `npm run verify`. Independently compare both native LCD streams, stereo PCM before playback adjustments, IRQ and DMA order with timestamps, and final machine state against the reference. Include earlier snapshots and a mid-transfer restore. A deterministic candidate can still differ from the reference.
- **Record the decision.** Adopt a change only when the gameplay gain repeats beyond control variation and the correctness checks pass. Retest inconclusive results. Defer proposals without a measured bottleneck. Reject changes that break timing or state compatibility. Evaluate hardware corrections separately with supporting evidence.

## Retesting after a V8 update

The current results leave the cause of the gameplay slowdown open. A browser upgrade could change performance without a source change. Test that possibility with the same standalone bytes, route, inputs and host on both browser versions. Record Chrome and V8 versions separately. Repeat the duplicate controls and compare worker time with end-to-end delivery. A browser-wide improvement by itself cannot identify the JIT as the cause.

Revisit deferred proposals one at a time against the new unchanged baseline. If a change now wins, repeat the behavior checks before recommending it.
