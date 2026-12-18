# ts-NDS Gameplay Optimization Audit

**Reference build audited:** Milestone 9 (`dist/ts-NDS.html`, `231,287` bytes, SHA-256 `953d86743c89009f4c413a39ea4629ec83f328304299026afb63192915d19fe5`) · Node `v22.22.1` (V8 sampling interval `100 µs`) · Zero workspace files modified.

> [!IMPORTANT]
> **Why title screens hit 59.85 FPS while gameplay lags:** The DS frame budget is **16.72 ms** (`1,120,380` ARM9 ticks at `59.826 Hz`). On *Castlevania: Dawn of Sorrow*'s title screen, ARM9 sleeps in `VBlankIntrWait` for ~95% of the frame (**9.38 ms** core mean) and unchanged 3D display lists hit [Renderer.display](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/renderer.ts#L270-L279)'s frame cache. During active gameplay, retail titles consume **30%–100% of the 67 MHz ARM9 budget** (`195k–670k` ARM9 instructions/frame) primarily from **Main RAM (`0x02xxxxxx`) in I-cache or Thumb mode**—bypassing the ITCM-only [Arm.continueArm](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/arm.ts#L103-L143) fast path—while 16-voice audio timers and GX/VRAM DMA bursts fracture execution into **15,000–123,000 scheduler calls per frame**.

---

## 1. Live V8 Profiling & Micro-Architectural Measurements

All timings below measure pure headless core execution (`Session.frame()` in [session.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/session.ts#L45-L55)) before Worker buffer copies, main-thread RGB666→RGBA8888 canvas conversion, and Web Audio scheduling (~1.2–2.0 ms additional browser overhead). Counters were collected in a separate unprofiled pass so they did not distort timings.

### Core Frame Time Distribution

| Workload & Scene | Mean (ms) | Median (ms) | p95 (ms) | Max (ms) | Equiv. Core FPS | Frames > 16.72 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| *Dawn of Sorrow* · Title (`f=600`) | 9.38 | 9.35 | 10.85 | 11.73 | 106.6 | 0.0% |
| *Dawn of Sorrow* · Intro & Gameplay (`f=1600..2600`) | 14.20 | 12.82 | 23.26 | **75.02** | 70.4 | 9.2% (spikes to ~14 FPS) |
| *Dawn of Sorrow* · Active 3D+CPU Frames (`~195k` ARM9 steps) | 26.30 | 26.30 | 28.30 | 33.50 | **38.0** | 100.0% of active subset |
| *Dawn of Sorrow* · Full-CPU Transition/Load Frames (`~670k` ARM9 steps) | 70.50 | 70.70 | 71.70 | **75.02** | **14.2** | 100.0% of spike subset |
| *New Super Mario Bros.* · Active 3D+2D Gameplay (`f=1500`) | **60.82** | 60.45 | 64.37 | 66.23 | **16.4** | **100.0%** |
| *Heroes of Mana* · Opening Video Decode (`f=336`) | **25.53** | 25.82 | 35.83 | 37.83 | **39.2** | **89.4%** |
| *Final Fantasy III* · Opening Video Decode (`f=840`) | 15.97 | 9.68 | **34.75** | 35.72 | 62.6 | **40.0%** |

### V8 Self-Time Breakdown by Module (`%` of CPU Samples)

| Module | *DoS* Title | *DoS* Gameplay (`f=2400`) | *NSMB* Gameplay (`f=1500`) | *Heroes of Mana* (`f=336`) | *FF III* (`f=840`) | *Chinatown Wars* 2D UI |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [arm.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/arm.ts) | 17.7% | **29.2%** | **25.5%** | **54.2%** | **47.6%** | 21.3% |
| [machine.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/machine.ts) | 9.4% | **22.9%** | **30.5%** | 8.2% | 8.3% | 10.7% |
| [cp15.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/cp15.ts) | 5.4% | **8.0%** | **7.9%** | **19.2%** | **21.6%** | 4.6% |
| [bus.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/bus.ts) | 5.3% | **7.7%** | **9.9%** | **10.7%** | **11.4%** | 6.0% |
| [engine2d.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/engine2d.ts) + [objects.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/objects.ts) + [vram.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/vram.ts) | 15.8% | **12.9%** | 5.5% | 4.6% | 5.0% | **50.5%** |
| [renderer.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/renderer.ts) + [geometry.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/geometry.ts) + [texture.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/texture.ts) + [gx.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/gx.ts) | **40.8%** | **9.8%** | **12.1%** | 0.0% | 0.0% | 0.0% |
| [sound.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/sound.ts) | 1.7% | **5.3%** | 1.1% | 0.7% | 1.0% | 1.8% |

### Per-Frame Micro-Architectural Event Counters

| Counter (Average per Emulated Frame) | *Dawn of Sorrow* (`f=2400`) | *Dawn of Sorrow* 71 ms Spike | *New Super Mario Bros.* (`f=1500`) |
| --- | ---: | ---: | ---: |
| ARM9 slow-path `Arm.step()` calls | 67,160 | **670,729** | 152,480 |
| ARM9 fast-path `Arm.continueArm()` instructions | 5,790 (`7.9%`) | **6,382 (`0.9%`)** | 101,356 (`39.9%`) |
| ARM7 `Arm.step()` calls | 24,116 | 20,656 | 25,218 |
| `Machine.schedule()` invocations | **15,715** | **36,628–46,464** | **123,630** |
| DMA 16/32-bit transfer beats (`Machine.issue`) | 8,533 | 15,822 | **78,842** |
| `Cp15.map()` calls (fetch / read / write) | 16.1k / 19.9k / 10.0k (**46.0k**) | ~180k+ | 37.4k / 82.2k / 41.2k (**160.8k**) |
| `Bus.read()` / `Bus.write()` / `Bus.mmio()` | 29.9k / 16.8k / 4.3k | ~220k+ | 128.0k / 83.7k / **50.5k** |
| Actual Main RAM `busy` stalls (`throw busy`) | **4.4** | < 15 | **9.3** |
| `Sound.advance()` wakes (vs `547` DAC samples) | **6,276** | ~6,276 | **4,114** |
| 3D triangles rasterized / pixels shaded | 115.7 / **30,913** | 0 / 0 | **1,153.3** / 4,980 |

```mermaid
flowchart LR
    subgraph SlowPath["Current Hot Loop (15k–123k breaks/frame, ~67k–670k steps/frame)"]
        S["Machine.schedule()<br/>9-device Bus.deadline getter"] --> R["runSolo / runPair / DMA<br/>1-word GX DMA break + heap alloc"]
        R --> I["Machine.issue()<br/>try / catch / finally #1"]
        I --> A["Arm.step()<br/>try / catch #2 + IRQ check"]
        A --> M["Cp15.map() + DataView<br/>46k–161k full MPU+cache walks"]
    end
```

---

## 2. Cross-Cutting Invariant: `NDSS` v1 Snapshot Compatibility

[state.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/state.ts#L44-L80) computes a SHA-256 `schema` over `Object.keys(obj).sort()` and every reachable `ArrayBuffer.byteLength` in `Machine` (explicitly skipping `VideoWindow` instances).
- **Rule for all proposals below:** Keep existing public/TS-`private` field names and `ArrayBuffer` byte lengths intact; store all new lookaside tags, preallocated scratch structs, and TypedArray views (`#u32`, `#u16`, `#u8` sharing existing `ArrayBuffer`s) in **ECMAScript `#private` fields** (or inside `VideoWindow`). `Object.keys()` ignores `#private` properties, preserving **100% binary compatibility with existing Milestone 8/9 save states**.

---

## 3. Ranked Optimization Proposals

### P0-1 · Generalize Block Execution to I-Cache Lines, Thumb Mode, and Non-Throwing Stalls
- **Affected code:** [arm.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/arm.ts#L57-L143) (`step`, `continueArm`, `executeThumb`), [machine.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/machine.ts#L118-L167) (`runPair`, `issue`), [bus.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/bus.ts#L267-L279) (`external`, `mmio`)
- **Measured cost:** `Arm.step` (`9.7%–17.4%` self) + `Machine.issue` (`1.0%–5.1%` self) + `runSolo`/`runPair` (`3.1%–6.6%` self) = **25%–38% of total CPU time**.
- **Why it happens:**
  1. **ITCM-only restriction ([arm.ts:74](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/arm.ts#L74)):** `continueArm` checks `this.pc < 0x02000000`. In *Dawn of Sorrow*, 92%–99% of ARM9 code runs out of Main RAM (`0x02xxxxxx`) cached in the 8 KiB I-cache, so `continueArm` covers **0.9%** of instructions on 71 ms spike frames. Yet once [Cp15.fetch](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/cp15.ts#L187-L195) returns an I-cache `Line.view`, every remaining instruction within that **32-byte cache line** (`(pc | 31) - (size - 1)`) requires zero bus grants, zero MPU checks, and cannot be mutated by data stores until explicit CP15 I-cache invalidation (`c7, c5`, which already resets `#fetchTag = -1`). The same applies to ARM7 executing inside private WRAM (`0x03800000–0x0380FFFF`).
  2. **Thumb exclusion ([arm.ts:71](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/arm.ts#L71)):** Retail C/C++ SDK builds spend large stretches in Thumb state on both ARM9 and ARM7, where `continueArm` never runs.
  3. **`runPair` passes `stop = 0` ([machine.ts:122,128](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/machine.ts#L122-L128)):** Whenever ARM7 is awake, `stop` defaults to `0`, disabling straight-line batching even while ARM9 is catching up across a multi-cycle ARM7 instruction (`arm9.tick < arm7.tick`).
  4. **Two nested `try / catch / finally` blocks per instruction:** `Machine.issue` and `Arm.step` enter two exception frames **100,000–700,000 times/frame** solely to catch `throw busy` (**4–9 occurrences/frame**) and `ProtectionFault` (~0 occurrences/frame), preventing V8 TurboFan from inlining `step` into `runSolo`/`runPair`.
- **Proposed change:**
  - Replace `throw busy` and `throw new ProtectionFault` on the hot read/write/fetch path with `Bus` status flags (`#stalled = true`, `#fault = true`) checked after `fetch` / `transfer` / `block`, removing `try/catch/finally` from `Machine.issue` and `Arm.step`.
  - Extend `continueArm` (and add a sibling `continueThumb`) to run up to the end of the verified 32-byte `#fetchView` line for I-cache hits (and 512-byte block for ITCM / ARM7 private WRAM), stopping on any branch, `bus.reschedule`, `bus.grantedRam`, or `tick >= stop`.
  - In `runPair`, pass `Math.min(stop, Math.max(this.now, peer.tick))` as `stop` when `cpu.tick < peer.tick` so ARM9 batches cleanly while catching up to ARM7 without speculative ahead-of-peer execution.
- **What must stay correct:**
  - Live self-modifying code in ITCM and ARM7 WRAM must continue reading live memory words; I-cache lines must continue reading cached `Line` words until CP15 `c7` invalidation.
  - A stalled data access (`#stalled`) must preserve `this.pending = true` and `this.opcode` (and `pendingBlock` for mid-`LDM`/`STM` second-line stalls) so retries never re-fetch or re-sample IRQs mid-instruction.
  - **Estimated speedup:** **1.35×–1.60×** faster CPU-bound frames (~18–25 ms saved on 70 ms *Dawn of Sorrow* spikes and *NSMB*).

---

### P0-2 · Add 32-Byte Data Read/Write Lookaside Caches in `Cp15` & Monomorphic TypedArray Views
- **Affected code:** [cp15.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/cp15.ts#L46-L60) (`Cache`, `Cp15.map`, `Cp15.check`), [bus.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/bus.ts#L380-L485) (`fetch`, `read`, `write`, `store`)
- **Measured cost:** `Cp15.map` (`6.6%–18.8%` self) + `Cp15.check` (`1.5%–1.9%` self) + `Bus.read` (`3.2%–6.2%` self) + `Bus.write` (`1.8%–3.3%` self) = **17%–31% of total CPU time** (`46k–161k` `Cp15.map` calls/frame).
- **Why it happens:**
  1. `Cp15` caches 32-byte instruction lines (`#fetchTag`/`#fetchView`), **but performs a full `Cp15.map` → `check` → `tcmSize` × 2 → `dcache.access` → 4-way `Line[]` linear search on every single ARM9 data read and write**, including every individual register in `LDM`/`STM` ([arm.ts:293-309](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/arm.ts#L293-L309)).
  2. Every memory access reads/writes through `DataView` (`view.getUint32(offset, !this.cp15.bigEndian)`), which is megamorphic across `main.view`, `itcm`, `dtcm`, `private7.view`, `shared` subviews, and **384 individual 32-byte `Line.view` instances**, and [copyLine](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/cp15.ts#L6-L9) copies cache lines using 8 big-endian `DataView.getUint32`/`setUint32` pairs.
- **Proposed change:**
  - **Key hardware observation:** Because [Cache.access](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/cp15.ts#L46-L60) uses round-robin replacement strictly on **cache misses** (`this.way[set] = (way + 1) & 3`), a D-cache read hit—or a buffered D-cache write hit to an already-dirty line, or a DTCM/ITCM hit—has **zero side effects on cache state or bus grants**.
  - Add `#readTag` / `#readArray` (`Uint32Array` / `Uint8Array` view + `#readMask`) and `#writeTag` / `#writeArray` (`#writeIsDtcm`) keyed by `(address >>> 5) * 2 + Number(user)`:
    - Populate `#readTag` on DTCM, ITCM, and D-cache read hits.
    - Populate `#writeTag` on DTCM, ITCM, and **already-dirty buffered (write-back)** D-cache lines (never write-through or uncached lines, which must still call `bus.external` for main RAM grants).
    - Reset `#readTag = #writeTag = -1` on `Cp15.write` and on any D-cache line eviction or maintenance (`dcache.maintain` / `invalidate`).
  - Attach `#u8`, `#u16`, `#u32` TypedArray views to existing `Ram`, TCM, WRAM, and `Line` `ArrayBuffer`s for little-endian fast paths (`littleHost && !this.cp15.bigEndian`), keeping `DataView` only when `bigEndian` is enabled.
  - Fast-path aligned within-line `LDM`/`STM` bursts in [Arm.block](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/arm.ts#L276-L321) when `!this.trace && !userBank` and the address stays within the active 32-byte DTCM/D-cache line.
- **What must stay correct:**
  - `Bus.#stackOffset` / `#original` tracking for DTCM polling-loop restoration ([bus.ts:449-462](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/bus.ts#L449-L462)) must still run on DTCM word writes (`#writeIsDtcm`) and set `this.#changed = true` on non-DTCM writes so `runSolo` never skips a loop with visible memory stores.
  - Write-through D-cache hits and write misses must continue calling `this.external()` to reserve their 2-tick Main RAM arbitration slot.
  - **Estimated speedup:** Eliminates ~85%–92% of `Cp15.map` data calls, saving **12%–22% of total frame time** across *Heroes of Mana*, *FF III*, *NSMB*, and *Dawn of Sorrow*.

---

### P0-3 · Stop Per-Word DMA Batch Breaking, Per-Beat DMA Allocations, and 6,276/Frame Audio Wakes
- **Affected code:** [machine.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/machine.ts#L103-L167), [bus.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/bus.ts#L203-L220), [gx.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/gx.ts#L75-L149), [sound.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/sound.ts#L217-L342)
- **Measured cost:**
  - *New Super Mario Bros.* executes **123,630 `Machine.schedule()` calls/frame** (**30.5%** of total frame time in `machine.js`) and allocates **78,842 temporary `master` objects/frame** (`4.7M` objects/sec).
  - *Dawn of Sorrow* executes **6,276 `Sound.advance()` wakes/frame** (**5.3%** self-time in `sound.js` + major share of **22.9%** in `machine.js`), scanning all 16 `Channel` objects twice on every wake (`200,832` channel checks/frame).
- **Why it happens:**
  1. **Per-beat DMA object allocation ([machine.ts:145](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/machine.ts#L145)):** `const master = dma ? { id: cpu.id, dma: dma.index, tick: this.now, pc: cpu.pc, opcode: cpu.opcode } : cpu;` allocates a new heap object on every 16/32-bit DMA read and write beat.
  2. **1-word GX DMA batch breaks ([bus.ts:308](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/bus.ts#L308), [machine.ts:108](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/machine.ts#L108)):** Every MMIO write sets `this.#sync = true` (`bus.reschedule === true`), terminating the `do ... while (!bus.reschedule)` DMA batch loop after **1 word** (2 beats). Worse, [Gx.enqueue](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/gx.ts#L103) sets `gx.deadline = tick + 2`, so during a 112-word timing-7 GX FIFO DMA burst (`50,493` MMIO accesses/frame in *NSMB*), the scheduler exits to `Bus.deadline` (evaluating 9 device getters) and `Bus.advance` every 2–4 ticks.
  3. **Uncached 9-way `Bus.deadline` ([bus.ts:203-207](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/bus.ts#L203-L207)):** Evaluated twice per `Machine.schedule()` call (`~247,000` times/frame in *NSMB*).
  4. **Sub-DAC channel timer wakes ([sound.ts:217-221](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/sound.ts#L217-L221)):** `Sound.deadline` exposes `min(channel[0..15].next)`, interrupting CPU execution every ~178 ticks in *Dawn of Sorrow* even though DAC output only occurs every `2,048` ticks (`547` times/frame).
- **Proposed change:**
  - Preallocate one reusable `#dmaMaster` `Origin` struct per CPU on `Machine` and mutate its `dma`, `tick`, `pc`, `opcode` fields in place (zero heap allocations).
  - Cache `#deadline` on `Bus`, recomputing only after `Bus.advance` or when an MMIO write shortens a device deadline.
  - During DMA transfers to `0x04000400..0x040005FF` (GX FIFO ports), only set `bus.synchronize()` when `Gx.signals()` changes `geometryIrq` or clears `geometryRequest` (or when `enqueue` stalls), allowing timing-7 bursts to stream multiple words per `schedule()` pass while advancing `Gx` at `until`.
  - In [Sound](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/sound.ts#L200-L343):
    - Track an `#activeMask` bitmask of channels with `next < Infinity` (and `#playingMask` for `mix()`), avoiding 16-channel loops when fewer voices are active and replacing linear re-scans with bit iteration (`bits &= bits - 1`).
    - When neither capture unit is enabled (`captures[0].next === Infinity && captures[1].next === Infinity`), expose `Math.min(this.output, this.biasNext)` (`2,048`-tick cadence) as `Sound.deadline`, advancing active channels up to `tick` inside `Sound.advance(until)` and lazily calling `sound.advance(cpu.tick, ports.speakers)` on any ARM7 access to `0x04000400..0x0400051F` (and, if strict mid-sample self-overwriting RAM fidelity is required, before writes to RAM when audio channels are active).
- **What must stay correct:**
  - `GXSTAT` FIFO counts, IRQ 21 rising edges, stalled write retry timestamps (`geometryRetry`), and 112-word burst boundaries must remain cycle-identical.
  - `SOUNDxCNT` bit 31 busy clears on one-shot completion and `sound.test.mjs` / `npm run sound` SHA-256 digests across irregular scheduling splits must remain bit-identical.
  - **Estimated speedup:** Cuts `Machine` + `Sound` overhead by **50%–70%**, saving **~12–18 ms/frame** in *NSMB* and **~3–8 ms/frame** in *Dawn of Sorrow*.

---

### P1-4 · Eliminate Redundant Per-Pixel Divisions in `Renderer.triangle` & Frustum-Clip Allocations in `Geometry`
- **Affected code:** [renderer.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/renderer.ts#L190-L239), [geometry.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/geometry.ts#L23-L54), [matrices.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/matrices.ts#L71-L83)
- **Measured cost:**
  - **35.3%–40.8%** of frame time when rasterizing large 3D quads (*Dawn of Sorrow* 3D panels/effects: `26.5%` `Renderer.triangle`, `8.2%` `Renderer.pixel`, `4.8%` `texel`; `30,913` shaded pixels/frame in gameplay).
  - **9.0%** of total frame time in [geometry.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/geometry.ts) in *NSMB* (`1,153` triangles/frame), where the 6 closure predicates in `clip()` alone take **3.68% self-time**.
- **Why it happens:**
  1. [Renderer.triangle](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/renderer.ts#L222-L237) executes **6 floating-point divisions and 5 `Math.floor` calls on every shaded pixel** (`z`, `red`, `green`, `blue`, `s`, `t`), even when:
     - All three vertices share the same color (`a.r === b.r && b.r === c.r`, etc.—true for most unlit/white-modulated 3D sprites and quads, where `(a.r * q + a.r * r + a.r * h) / (q + r + h)` is identically `a.r`!).
     - The polygon is untextured (`!format`), where `s` and `t` are discarded by `shade()`.
     - Edge-marking is disabled (`!(this.control & 32)`) and polygon alpha is non-zero (`p.attr & 0x1f0000`), where `border` is computed on every pixel and never read.
     - `!this.wBuffer` screen-space `z` numerator `a.z * u + b.z * v + c.z * w` is recomputed with 3 multiplies per pixel instead of stepped incrementally (`zNum += dzx`) before the early-Z rejection test on line 230.
  2. [clip()](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/geometry.ts#L30-L54) runs 6 `input.some(v => v[axis] * sign > v.w)` closure calls with dynamic property indexing plus `input.filter(...)` array allocation on **every submitted polygon**, even when all 3–4 vertices lie strictly inside `[-w, w]`.
  3. [Matrices.execute](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/matrices.ts#L71-L83) allocates fresh `Int32Array(16)` buffers on every matrix op, and [Geometry.normal](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/geometry.ts#L105-L107) allocates `new Int32Array(3)` and `[0, 0, 0]` per normal.
- **Proposed change:**
  - Add a trivial-accept loop at the top of `clip()`: if every vertex satisfies `w > 0 && x >= -w && x <= w && y >= -w && y <= w && z >= -w && z <= w`, return `input` immediately with zero closures and zero array allocations. Unroll the 6 plane checks with direct `.x`, `.y`, `.z` accesses for polygons that do cross a plane.
  - Reuse `#scratchMatrix = new Int32Array(16)` (writing `product` into a preallocated pair of matrices or copying back via `.set()`) and `#normalVec = new Int32Array(3)` in `Geometry`.
  - In `Renderer.triangle`:
    - Hoist `uniformColor` (`a.r === b.r && ...`), `textured` (`(this.control & 1) && ((p.texture >>> 26) & 7)`), and `needBorder` (`!!(this.control & 32) || !(p.attr & 0x1f0000)`) outside the scanline loop.
    - Step `q += dq`, `r += dr`, `h += dh` and linear `zNum += dzNum` across `x` so depth-rejected pixels perform zero per-pixel multiplications and only 1 division (or integer comparison `zNum >= this.depth[idx] * area` when `area > 0`, eliminating the division on every depth-rejected pixel!).
- **What must stay correct:**
  - When `a.r !== b.r` (or `s, t` are interpolated), keep `/ sum` (rather than `* (1 / sum)`) if exact IEEE-754 rounding parity with [renderer.test.mjs](file:///var/www/html/emulation/nintendo/nds/ts-nds/tests/renderer.test.mjs) and [geometry.mjs](file:///var/www/html/emulation/nintendo/nds/ts-nds/tests/geometry.mjs) SHA-256 hashes is required; both the uniform-color identity and `zNum >= depth * area` (`area > 0`, integer `a.z, u, v, w, depth`) are **mathematically exact** under `Math.floor(zNum / area) >= depth`!
  - **Estimated speedup:** **2×–3×** faster `Renderer.triangle` on flat-colored/occluded quads and **~60%–75%** reduction in `geometry.ts` overhead (~4–5 ms/frame saved in *NSMB*, ~2–4 ms/frame on heavy *Dawn of Sorrow* 3D frames).

---

### P1-5 · Single-Bank `VideoWindow` Direct TypedArrays, Scanline Window Spans, and OAM Pre-Filtering
- **Affected code:** [vram.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/vram.ts#L7-L61), [engine2d.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/engine2d.ts#L223-L300), [objects.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/objects.ts#L20-L87)
- **Measured cost:** **12.9%–15.8%** of frame time in *Dawn of Sorrow* (`Engine2D.draw` `6.9%–8.6%`, `tileRow` `3.2%–3.3%`, `textRow` `1.7%–2.0%`), rising to **50.5%** in 2D-sprite-heavy scenes (*Chinatown Wars* 2D scene: `Engine2D.draw` `15.9%`, `Objects.scan` `15.8%`, `tileRow` `9.7%`, `vram.js` `4.3%`).
- **Why it happens:**
  1. Every `VideoWindow.byte` / `half` / `word` call indexes `DataView[][]` (`this.slots[page]`), loops over `banks`, reads `bank.byteLength`, and calls `DataView.getUint8/16/32`, even though >99.9% of mapped 16 KiB pages map to **exactly one bank**.
  2. `Engine2D.draw` calls `windowMask(x, y, display)` per pixel (`98,304` times/frame when windows are enabled), re-reading `WIN0H/V`, `WIN1H/V`, `WININ/OUT` via `DataView` every dot, and uses `Math.clz32` bit-scanning across 4 layers per pixel.
  3. `Objects.scan` scans all 128 OAM entries on all 192 lines (`49,152` iterations/frame via `DataView.getUint16`), and executes `x % mx` and `y % my` on every sprite pixel even when mosaic is off (`mx === 1 && my === 1`).
- **Proposed change:**
  - Because `state.ts` already skips `VideoWindow` instances, add a flat single-bank fast path inside `VideoWindow` (`single8: (Uint8Array | undefined)[]`, `single16: (Uint16Array | undefined)[]`, `single32: (Uint32Array | undefined)[]` per 16 KiB page slice when `banks.length === 1`), falling back to the `slots` OR-loop only for unmapped (`0`) or overlapping (`>1`) pages.
  - In `Engine2D.draw`, evaluate `WIN0V`/`WIN1V` once per scanline, prefill a 256-byte `#windowRow` mask when `display & 0xe000`, hoist `BLDALPHA` and `BLDY` reads once per scanline, and back `palette`, `oam`, and `regs` with `#u16` TypedArray views.
  - In `Objects.scan`, cache the indices of non-disabled OAM sprites whenever OAM isn't written during HBlank (invalidated by an `#oamRevision` bumped in [Video.memory](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/video.ts#L47-L50)), and branch around `% mx` / `% my` when `!(a & 0x1000)`.
- **What must stay correct:**
  - Overlapping VRAM bank mappings must still OR reads and broadcast writes (verified by `video.test.mjs`).
  - HBlank DMA edits to OAM, palettes, scroll registers, and window bounds must remain visible on the very next scanline.
  - **Estimated speedup:** **1.5×–2.0×** faster 2D PPU & VRAM sampling (~1.5–3.0 ms/frame saved).

---

### P2-6 · Zero-Copy Worker Buffer Ping-Pong & 32-Bit LUT Canvas Expansion
- **Affected code:** [worker.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/worker.ts#L9-L15), [player.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/player.ts#L46-L61), [audio.ts](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/audio.ts#L73-L127)
- **Browser impact:** Affects end-to-end browser frame delivery, GC pause p95 spikes, and perceived audio lag.
- **Why it happens:**
  1. [worker.ts:13-14](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/worker.ts#L13-L14) calls `frame.upper.slice()`, `frame.lower.slice()`, and `frame.audio.slice()` on every frame, allocating ~395 KiB/frame (**~23.7 MiB/sec**) of one-way transferred `ArrayBuffer`s that the main thread must garbage-collect.
  2. [player.ts:51-58](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/player.ts#L51-L58) expands `98,304` RGB666 pixels on the UI thread using **393,216 individual `Uint8ClampedArray` byte writes** per frame.
  3. Whenever a gameplay frame exceeds ~22 ms (such as the 26–71 ms frames measured in *Dawn of Sorrow*), [StereoQueue](file:///var/www/html/emulation/nintendo/nds/ts-nds/src/audio.ts#L108-L113) sees queue lead drop below `22 ms` and triggers `retime()` overlap-add stretching, causing the audible audio lag/stretching reported during gameplay.
- **Proposed change:**
  - Wrap each canvas `ImageData.data.buffer` in a `Uint32Array(256 * 192)` and convert RGB666 → packed 32-bit `0xFFBBGGRR` (little-endian) using two 512-entry `Uint32Array` lookup tables (`lo9[pixel & 511] | hi9[(pixel >>> 9) & 511]`)—reducing `393,216` clamped byte stores + 9 shifts/pixel down to **`98,304` unclamped 32-bit stores + 2 table lookups/pixel** (or perform this conversion inside the worker directly into transferred RGBA buffers).
  - Ping-pong two pairs of screen `ArrayBuffer`s between `player.ts` and `worker.ts` (returning the previous buffers in the `"frame"` request transfer list) for **zero per-frame allocations** after startup.
- **What must stay correct:**
  - Retain safe buffer detachment semantics across pause, reset, eject, and candidate-worker boot ([tests/preview.mjs](file:///var/www/html/emulation/nintendo/nds/ts-nds/tests/preview.mjs) checks exact canvas RGBA pixel values against headless output; `expand(n) = (n << 2) | (n >> 4)` packed into `lo9`/`hi9` produces identical byte values).
  - **Estimated speedup:** Saves **~0.8–1.5 ms/frame** on the main thread and eliminates ~24 MB/s of GC allocation churn.

---

## 4. Recommended Implementation & Verification Order

 Following the decision protocol in [POTENTIAL_OPTIMIZATIONS.md](file:///var/www/html/emulation/nintendo/nds/ts-nds/docs/POTENTIAL_OPTIMIZATIONS.md#L48-L55), ship and benchmark each change in isolation against recorded gameplay snapshots (`npm run verify` + exact LCD/PCM/state digest comparison):

| Priority | Proposal | Primary Bottleneck Addressed | Expected Core Savings (*DoS* Active / Spike / *NSMB*) | Risk Level |
| :---: | --- | --- | --- | :---: |
| **1** | **P0-2** · `Cp15` 32-byte data R/W lookaside + TypedArray views | `Cp15.map` (`160k`/frame) & megamorphic `DataView` | ~3–4 ms / ~12–15 ms / ~8–10 ms | Low (round-robin D-cache hits are stateless) |
| **2** | **P0-1** · I-cache & Thumb block loop + flag-based stalls (no `try/catch`) | `Arm.step` & `Machine.issue` per-insn overhead | ~5–7 ms / ~20–26 ms / ~12–16 ms | Medium (verify self-modifying code & mid-`LDM` stalls) |
| **3** | **P0-3** · Cached `Bus.deadline`, zero-alloc GX DMA batching, DAC-cadence `Sound` | `123k` `schedule()` calls & `6.3k` `Sound` wakes | ~3–5 ms / ~6–9 ms / ~14–18 ms | Medium (verify `GXSTAT`/IRQ 21 & `npm run sound`) |
| **4** | **P1-4** · `Geometry.clip` trivial-accept + `Renderer.triangle` exact fast paths | 6 float divides/pixel & 6 clip closures/poly | ~2–3 ms / — / ~4–5 ms | Low (uniform color & `zNum >= depth * area` are exact) |
| **5** | **P1-5** · Single-bank `VideoWindow` TypedArrays + hoisted 2D windows/OAM | `DataView[][]` VRAM reads & 49k OAM checks | ~1.5–2.5 ms / ~1 ms / ~2 ms | Low (`VideoWindow` already excluded from `state.ts`) |
| **6** | **P2-6** · 32-bit LUT RGBA conversion + Worker buffer ping-pong | Main-thread pixel loop & 24 MB/s buffer churn | ~0.8–1.5 ms browser delivery + smoother p95 | Low (verify transfer ownership on pause/eject) |

> [!TIP]
> **Combined projection:** Applying **P0-1 + P0-2 + P0-3** alone is projected to bring *Dawn of Sorrow*'s 26 ms active gameplay frames down to **~11–13 ms** (well inside the **16.72 ms** 60 FPS budget, preventing `StereoQueue.retime()` audio stretching), cut its 71 ms room/transition spikes to **~22–26 ms**, and lift *New Super Mario Bros.* from ~16.4 FPS (~61 ms) into the **~20–24 ms** range before 3D/2D optimizations (**P1-4 + P1-5**) push it under the 16.72 ms real-time threshold.
