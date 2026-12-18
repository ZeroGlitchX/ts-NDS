# ts-NDS milestones

[Browser player](../README.md) · [Hardware references and experiments](TECHNICAL.md)

**First playable profile** — One retail NTR-001 in DS mode, one Slot-1 card, open lid, one stylus, no wireless peer or Slot-2 peripheral. Use a generated dual-program test first. Direct entry has documented initial registers and memory. Firmware boot is a separate path. DSi, 2DS and 3DS execution are outside this project.

## 0. Console and scope

- [x] Protect local media and firmware. Build an independent strict TypeScript project and one portable HTML page.
- [x] Stack two 256 × 192 screens in one silver portrait shell with a thin silver divider and front L/R buttons. Keep the touch sensor on the lower LCD. Exercise the four face buttons, both shoulders, Start, Select, directions and diagonals.
- [x] Check profile selection, raw axes, guided tests, remapping, Apply, Cancel, reconnect, blocked access, keyboard focus and simultaneous stylus input.
- [x] Test header checks, invalid replacement, eject, speaker test, saved settings, both themes and the [architecture diagram](../assets/nds-architecture.svg).

**Evidence** — [Preview verification](TECHNICAL.md#preview-verification) covers generated fixtures and offline browser checks. Physical pads, audible speaker balance and real touchscreen feel still need hands-on confirmation.

## 1. Two entry points and a message

- [x] Generate a logo-free test image with separate ARM9 and ARM7 binaries. Validate memory destinations, set explicit direct-entry state and fetch instructions from different addresses.
- [x] Start with the minimal ARM instructions needed for [the IPC experiment](TECHNICAL.md#first-experiment). Record CPU, address, instruction, machine time and each visible memory transaction. Stop on an unsupported opcode or trace budget.

**Exit check** — ARM9 sends 41. ARM7 receives it and returns 42. ARM9 writes 42 to the agreed RAM word. A disabled sender must time out at a named step. Repeat in Node with no browser dependency.

**Verified** — Milestone 1 baseline at `be7d525`, Node 22.22.1, generated direct entry. `npm run trace` recorded 55 instruction fetches and 22 data transfers. ARM9 wrote 42 at tick 35 and reached its self-loop at tick 36. The disabled sender timed out at tick 100,000 with ARM7 waiting for the request and result RAM unchanged. Repeated positive runs produced identical traces. [The verification record](TECHNICAL.md#milestone-1-verification) separates these model ticks from hardware timing.

## 2. Processors, memory and time

- [x] Implement ARMv4T on ARM7 and the ARMv5TE extensions on ARM9 including exception entry, banked registers, Thumb transitions, saturation and DSP operations. Test CP15, caches, protection and tightly coupled memory.
- [x] Add per-CPU bus maps, shared WRAM assignment, contention, independent DMA, timers, interrupts, division, square root and halt/wake. Preserve same-tick ordering in traces.

**Exit check** — Exercise a conflicting RAM access, a masked FIFO interrupt and a DMA transfer that delays only its owner. Match an instrumented hardware trace before claiming exact timing.

**Model checks passed** — [Milestone 2 verification](TECHNICAL.md#milestone-2-verification) covers the three exit scenarios and the original exchange. The reply is still 42. The additional wait and instruction costs move completion to tick 66.

- [ ] Compare the model with an instrumented retail DS trace. Pipeline costs, cache line fills, bus waits and exact interrupt edges still need calibration.

## 3. Two native images

- [x] Schedule LCD edges, VRAM banks A–I, palettes and sprites. Implement both 2D engines, priority, windows, blending and brightness. Route outputs with POWCNT1 and implement display capture.
- [x] Generate distinct tile and bitmap patterns and move a sprite across a scanline boundary.

**Exit check** — Hash both native outputs before and after swapping screens. Verify a capture into a remapped bank, HBlank DMA and a VCOUNT interrupt against expected scanlines.

**Model checks passed** — [Milestone 3 verification](TECHNICAL.md#milestone-3-verification) records the two screen hashes before and after ARM9 changes POWCNT1. Two frames produced 384 HBlank transfers. The capture matched all 49,152 pixels after remapping bank D. The VCOUNT test woke ARM7 on line 37. Use `npm run video` to reproduce the native images.

- [ ] Compare LCD edges and mid-scanline behavior with an instrumented DS. The 3D input belongs to Milestone 6.

## 4. Card boot and stylus

- [x] Implement the Slot-1 command interface, data-ready DMA, bus ownership, filesystem and overlay reads as requested by software. Add documented direct-boot services and a separate optional path for locally supplied firmware.
- [x] Implement ARM7 SPI, firmware calibration, pen IRQ, key IRQs, real-time clock, lid transitions and power state. Make unsupported services report the caller and operation.

**Exit check** — Start a generated program that reads a second data block and draws calibrated taps at four corners and center. Swap the display engines and confirm touches remain on the lower glass. Reproduce sleep and wake with recorded inputs.

**Model checks passed** — [Milestone 4 verification](TECHNICAL.md#milestone-4-verification) covers both processors, card DMA, two sets of five stylus taps and a repeatable lid transition. Run `npm run boot` to repeat the test. The optional reset path has been checked with generated BIOS vectors only.

- [ ] Compare card and SPI timing with a retail unit. Check the reset path with locally supplied system images. Encrypted card startup remains unsupported.

## 5. Stereo sound and microphone

- [x] Implement channel timers, PCM, IMA ADPCM, PSG, noise, looping, panning, bias and both sound capture units. Use known samples for microphone tests. Make live microphone access opt-in.
- [x] Feed bounded stereo output to the browser. Separate sample generation from presentation rate.

**Exit check** — Hash native samples and captured buffers, test one-shot and loop boundaries, then measure pause, resume, tab suspension and device-rate changes for stale audio.

**Model checks passed** — [Milestone 5 verification](TECHNICAL.md#milestone-5-verification) records the native and captured audio hashes, microphone tests and queue measurements at 44.1 and 48 kHz. All 28 local cards reached 1,120,380 ticks. Twelve reached an unsupported Wi-Fi write in the extended two-frame check.

The browser sound test also passed a hands-on playback check.

- [ ] Compare sound and capture timing with a physical DS. Check live microphone levels and physical device switching.

## 6. Geometry and 3D composition

- [x] Schedule geometry FIFO pressure, packed commands, fixed-point transforms, clipping, lighting, textures, depth, polygon IDs, transparency, edge marking and fog.
- [x] Feed the rasterized result into engine A and test display capture with both LCD assignments.

**Exit check** — Compare polygon lists, selected depth values and paired screen hashes for intersecting textured triangles, a translucent edge and a captured frame. Confirm that stalls affect guest time.

**Model checks passed** — [Milestone 6 verification](TECHNICAL.md#milestone-6-verification) records the polygon IDs, depth samples and swapped LCD hashes. `npm run geometry` checks both capture paths and shows how a full FIFO delays an ARM9 store.

- [ ] Compare geometry and raster timing with a physical DS. Refine interpolation, antialiasing, line buffering and bus contention.

## 7. Play a repeatable scene

- [x] Connect the core to the browser console. Validate a candidate session before replacing the running game. Enable Pause, Reset and Eject with explicit clock and audio behavior.
- [x] Record a deterministic sequence through a screen transition, stylus action and audio change. Track tested game revision, board, boot profile and first divergence separately.

**Exit check** — Replay at least 600 frames twice with identical input timestamps and compare both native screens, audio and state. Establish a desktop median and 95th percentile before optimizing.

**Model checks passed** — [Milestone 7 verification](TECHNICAL.md#milestone-7-verification) covers the generated Star Relay card, both offline pages, two identical 600-frame runs and desktop frame times. `npm run replay` generates the playable card and comparison report. Of 28 local cards, 17 completed a 15-frame startup check. The other 11 reached the save interface.

- [x] Recheck the first save access on each affected card in Milestone 8.
- [x] Profile processor-heavy retail startup separately.

## 8. Preserve progress

- [x] Implement observed card save protocols and sizes independently of snapshots. Identify normalized media by content. Offer raw device **Import .sav** and **Export .sav** with backup, validation, overwrite confirmation, cancellation and offline fallback.
- [x] Add nine per-game persistent states and a session quick save. Version the format. Capture both CPUs, timing queues, partial transfers, graphics, audio, RTC and touch state. Protect newer card progress on state restore.

**Exit check** — Save in a game, export, import in a clean profile, restart and load the result. Check byte equality, wrong sizes, cancellation, blocked storage, cross-game isolation and recovery from interrupted writes. Repeat the replay test from a state in the middle of a transfer.

**Model checks passed** — [Milestone 8 verification](TECHNICAL.md#milestone-8-verification) covers Star Relay revision 1, a clean-profile save round trip, protected restores, an aborted transaction and 600 matching frames after a mid-write restore. All 28 local retail cards reached the 15-frame checkpoint. Longer probes separate title screens and accessory requests from playable games.

- [ ] Compare write timing with physical chips. Expand the save profiles only with evidence for the device and capacity.

## 9. Accuracy and packaging

- [x] Compare documented homebrew and published hardware measurements. Separate unsupported devices, Slot-2 expansions, GBA mode and wireless experiments from verified DS support.
- [x] Check simulated controller and stylus input, architecture labels, local media exclusions, font notices and both offline entry points from a clean checkout.
- [ ] Recheck physical controllers and touch on a device with connected hardware.

**Exit check** — Publish a compatibility table with measured limits, a reproducible build record and an artifact digest. Verify any published standalone download separately.

**Release verification** — The [compatibility table](../README.md#compatibility) and [build record](TECHNICAL.md#milestone-9-verification) include offline Chrome readings and the artifact digest. The external test card passed all 23 checks. A fresh source export produced the same standalone bytes. The [v1.0.0 release notes](RELEASE.md) record the standalone build and its limits. Both the [versioned download](https://github.com/ZeroGlitchX/ts-NDS/releases/download/v1.0.0/ts-NDS.html) and the latest download matched the clean build byte for byte at publication. Physical input checks and independent DS captures remain open.
