# ts-NDS · Nintendo DS

**[Download ts-NDS.html](https://github.com/ZeroGlitchX/ts-NDS/releases/latest/download/ts-NDS.html)** · [v1.0.0 release](https://github.com/ZeroGlitchX/ts-NDS/releases/tag/v1.0.0)

ts-NDS emulates the original Nintendo DS (NTR-001) in strict TypeScript. A worker runs both processors, drives two 256 × 192 screens and mixes stereo audio. Play the generated **Star Relay** test card with a stylus, keyboard or gamepad. Retail support is experimental. Some games still run slowly or require extra hardware. See the [compatibility table](#compatibility) and [v1.0.0 release notes](docs/RELEASE.md).

[Play Star Relay](#play-star-relay) · [Controls](#try-the-controls) · [3D test](#check-3d-rendering) · [Audio](#check-sound-and-microphone) · [Boot test](#check-card-boot-and-touch) · [Standby artwork](#standby-artwork) · [System diagram](#inside-ts-nds) · [Save progress](#save-progress) · [Milestones](docs/PLAN.md) · [Hardware references and experiments](docs/TECHNICAL.md)

![Silver upright ts-NDS with a continuous mountain and lake scene on two screens, front L and R buttons and a side panel](docs/console.jpg)

The two 256 × 192 LCDs share one recessed frame with a thin silver divider. The lower screen accepts stylus input. Both shoulder buttons sit on the front above the D-pad and face buttons.

## Play offline

Open the downloaded HTML file in a modern browser. Choose **Load card** or drop your own uncompressed `.nds` file onto the console. No installation, server, BIOS or firmware files are required for direct boot. To try the emulator without a retail card, [generate Star Relay](#play-star-relay) from source.

## Build from source

Use Node.js 22 and npm. The generated test needs no external game, BIOS or firmware files.

```sh
npm ci
npm run build
```

Open `dist/ts-NDS.html` directly in a browser. This portable file works offline and includes the artwork, controls, [font and license](assets/press-start-2p-LICENSE.txt). The same page is at `dist/app/index.html`. For development, run `npm run build:preview` and open [index.html](index.html).

The browser checks the header, validates both programs and runs one frame in a separate worker before replacing the current session. DS-compatible enhanced cards use DS mode. DSi-only cards are rejected. If a running card reaches an unsupported operation, the last completed image stays visible with a diagnostic.

- **Pause** silences the game and freezes the displays. **Resume** continues without catching up to the wall clock. Opening Controls or Gamepad setup and hiding the page also suspend play.
- **Reset** restarts the card with its stored cartridge save and preserves a manual pause.
- **Eject** cancels loading, stops execution, clears the quick state and restores the standby scene.

## Play Star Relay

Run `npm run replay` after installing dependencies. Open the emulator and load **`dist/star-relay.nds`**. Tap the lower screen or press Start (Enter). Touch each star, or guide the teal cursor with the D-pad. Each hit lights a lamp on the upper screen and plays a note. Light all eight, then press Start to retry. Revision 1 saves your best score. Reset after a hit to see a teal mark under each lamp you lit. Use the freshly generated card for this test.

The [generated card](tests/relay.mjs) runs its own [ARM9 and ARM7 programs](tests/relayCode.mjs). The command checks two 600-frame runs, restores a state captured during a cartridge write, exports `dist/relay.png` and writes `dist/replay.json` with timestamps, screen, audio and state hashes, and frame timings. The test card stays separate from the portable HTML.

To try the same input sequence on a local card, run `npm run replay -- --card roms/example.nds`. It records a separate `dist/local-replay.json`. A stop on an unsupported operation and a replay mismatch have separate fields. See the [results and limitations](docs/TECHNICAL.md#milestone-7-verification).

## Compatibility

The current profile is an original DS with one Slot-1 card, an empty Slot-2 socket and no wireless peer. Supported features include direct boot, touch, local microphone input, stereo output, cartridge saves and state slots. GBA mode, DSi-only programs, the Guitar Grip and multiplayer are unsupported.

| Card | Observed in direct boot | First 120 frames | Frames 301–420 |
| --- | --- | ---: | ---: |
| Star Relay, revision 1 | Playable, including the high score and a save round trip | 59.8 FPS | — |
| Advance Wars — Days of Ruin | Title and Chapter 01 | 53.7 FPS | 54.2 FPS |
| Advance Wars — Dual Strike | Nintendo and Intelligent Systems credits | 50.8 FPS | 59.7 FPS |
| Grand Theft Auto — Chinatown Wars | Reached the plane sequence after accepting auto-save | 54.5 FPS | 59.9 FPS |
| Guitar Hero — On Tour and Modern Hits | Both request a Guitar Grip | — | — |

The FPS columns measure frames delivered by offline desktop Chrome during startup with neutral controls. The screen observations use a separate run with Start presses. Results depend on the machine and scene. The commercial games still need longer gameplay tests.

**Castlevania — Dawn of Sorrow** now draws the lower-screen title and the signature menu. If a state saved with missing colors still shows black panels, use **Reset** to boot from the cartridge save. Reset discards progress held only in the running session.

The [cutscene measurements](docs/TECHNICAL.md#cutscene-and-title-checks) cover the title screen and the openings of Chinatown Wars, Final Fantasy III and Heroes of Mana. Heavy scenes can still run below full speed. The browser can briefly lengthen or shorten playback using overlapping samples to reduce gaps. The emulated mixer retains its original timing.

In three 600-frame runs per build, median delivery rose from 33.14 to 36.42 FPS in the opening fight in Dawn of Sorrow and from 49.46 to 51.92 FPS during the Chinatown Wars plane sequence. Both still fall short of 59.83 FPS. Audio can sound repetitive during slowdown. The [performance audit](docs/POTENTIAL_OPTIMIZATIONS.md#graphics-and-scheduling) includes inputs, timing distributions and replay checks.

To help improve speed, see the [reproducible benchmarks](docs/POTENTIAL_OPTIMIZATIONS.md#graphics-and-scheduling) and [V8 retest checklist](docs/POTENTIAL_OPTIMIZATIONS.md#retesting-after-a-v8-update). Include browser and CPU details, the tested scene, input sequence, frame times and replay results with performance contributions.

**Golden Sun — Dark Dawn** reached character naming after a fix for an [ARM9 read after DMA3FILL](docs/TECHNICAL.md#per-cpu-devices). Later gameplay is untested.

Run `npm run benchmark` for the generated card or `npm run benchmark -- --skip 300 --frames 120 roms/example.nds` for a local game. The [performance notes](docs/TECHNICAL.md#milestone-9-verification) include timing distributions, audio gaps and the comparison with Milestone 8.

## Standby artwork

*Valley Lights* is a single **256 × 384** image. The upper screen shows rows 0–191 and the touch screen shows rows 192–383. The silver divider belongs to the shell, so leave it out of the image.

- To adjust compression, export [the PNG master](assets/standby.png) as [`assets/standby.webp`](assets/standby.webp) in GIMP or another editor. Keep the dimensions unchanged.
- To replace the scene, update both files and the canvas descriptions in [index.html](index.html). With ImageMagick 7 and WebP support installed, `npm run build:art` can regenerate a lossless WebP from the PNG. **This command overwrites the WebP.**

Run `npm run build` after changing the WebP. Both the development preview and the portable HTML embed its exact bytes. Normal builds need no image tools and leave both files untouched. Run `npm run test:browser` to check the two halves and stylus clearing offline.

## Trace the first exchange

Run `npm run trace` after installing dependencies. The [test card](tests/exchange.mjs) is generated in memory. No ROM file is required.

1. ARM7 signals that it is ready. ARM9 sends 41.
2. ARM7 reads the request, adds one and sends 42 back.
3. ARM9 stores 42 at `0x02001000`. Both message queues finish empty.
4. The command repeats with ARM9’s FIFO disabled. This time the request never arrives, and ARM7 times out after 100,000 model ticks with the result still zero.

Every line of the [transaction trace](docs/TECHNICAL.md#reading-the-trace) identifies the CPU, instruction, memory access and queue depths. The reply arrives at tick 54 and the probe finishes at tick 66 in the current model.

## Check processor timing

Run `npm run timing` to see three [small programs](tests/timing.mjs) compete for RAM, deliver a masked FIFO interrupt and keep ARM7 running during ARM9 DMA. Each run uses fresh memory and a bounded clock. The [measurement notes](docs/TECHNICAL.md#milestone-2-verification) describe the provisional timings and how to compare a capture. Physical DS timing remains unverified.

## Check the two displays

Run `npm run video` to generate a sunset on one LCD and a tiled wave pattern on the other. Open `dist/lcd.png` and `dist/lcd-swapped.png` to see the two frames. ARM9 exchanges the screens during VBlank. HBlank DMA moves the yellow sprite to the right halfway down the image.

The [two-screen experiment](docs/TECHNICAL.md#two-screen-experiment) compares both images and checks the captured pixels after remapping video memory. It runs in Node with generated data and leaves the browser standby artwork alone.

## Check 3D rendering

Run `npm run geometry` and open `dist/geometry.png` and `dist/geometry-swapped.png`. Two textured triangles intersect at different depths. A translucent third triangle crosses both and extends onto the background grid. The reference display and the rendered scene should trade places.

The [geometry experiment](docs/TECHNICAL.md#milestone-6-verification) checks polygon IDs, depth, transparency, both LCD hashes and the pixels written to video memory. It also times an ARM9 store with a full command FIFO. The test uses generated data and needs no game files.

## Check card boot and touch

Run `npm run boot` in Node. The generated card reads two sectors, then plots the four corners and center of the lower LCD. It swaps display engines and repeats the taps in different colors. The command replays the same inputs, checks both screens and verifies sleep and wake. It needs no game or firmware files.

To trace early startup with local media, choose a card or a directory of raw `.nds` files. These read-only checks stop at the tick budget or the first unsupported operation on each card. Reaching the budget alone says nothing about gameplay.

```sh
npm run boot -- --card roms/example.nds --ticks 100000
npm run boot -- --library roms --ticks 1120380
```

See [boot profiles and limits](docs/TECHNICAL.md#milestone-4-verification) for the optional local BIOS and firmware paths, the supported services and the test results.

## Check sound and microphone

In standby or while paused, select **Test** beside Volume to hear three notes move from left to right through the emulated mixer. The volume slider and mute button control playback.

**Microphone → Enable** requests access for the local level meter and sends live samples to the running card. The microphone starts off each time. **Disable**, hide the page or eject the card to release the microphone. The player never saves the stream. If the browser blocks access over local HTTP, try HTTPS or localhost.

Run `npm run sound` to check the [native stereo and two capture buffers](docs/TECHNICAL.md#milestone-5-verification) against known hashes. This test runs without a microphone or speakers.

## Try the controls

In standby, draw over the lake with a mouse, pen or finger. The stylus readout shows the last pixel touched, from (0, 0) to (255, 191). **Clear** restores the lake. During play the lower screen sends touches to the card without drawing over it. Hold a button while drawing or slide across the D-pad for diagonal input. Pixel, Smooth and LCD affect both screens.

| DS control | Keyboard | Standard pad using DS positions |
| --- | --- | --- |
| D-pad | Arrow keys | D-pad or left stick |
| B / A | Z / X | Bottom / right |
| Y / X | A / S | Left / top |
| L / R | Q / W | Left / right bumper |
| Select / Start | Shift / Enter | Back / Start |

Press a button on the controller, then open **Gamepad → Set up**. Use automatic selection or pin a controller. Choose **Xbox labels** to match printed letters. Select an assignment to remap it, or use **Test buttons → Use mapping** for a guided setup. **Apply** saves the profile. **Cancel** discards changes. For gamepad access, use a local file, localhost or HTTPS.

## Inside ts-NDS

![ARM9 feeds textured geometry to display engine A. ARM7 samples the pen through SPI and sends coordinates to ARM9 over IPC. A browser worker runs the card and sends two LCD images and stereo samples to the player.](assets/nds-architecture.svg)

The DS can send the main graphics engine to either physical display. The stylus stays with the lower LCD. The [hardware design](docs/TECHNICAL.md#display-and-input) keeps those two decisions independent. The [headless machine](docs/TECHNICAL.md#processors-and-memory) models the two ARM versions, banked registers, ARM9 caches and protection, and separate timers, interrupts and DMA channels. The [video model](docs/TECHNICAL.md#milestone-3-verification) adds nine VRAM banks, two 2D engines, display capture and LCD interrupts. The [geometry engine](src/gx.ts) consumes ARM9 commands and the [renderer](src/renderer.ts) supplies a 3D layer to engine A. The [card interface](src/slot1.ts) delivers one word per data-ready event. [ARM7 peripherals](src/peripherals.ts) track the pen, buttons, lid, power and real-time clock. The [audio model](src/sound.ts) clocks PCM, ADPCM, PSG, noise and two capture units. The [save chip](src/backup.ts) receives serial commands independently of ROM reads.

## Save progress

**In-game saves** update automatically when a supported cartridge finishes writing. **Export .sav** downloads the raw chip bytes. **Import .sav** checks the size, asks for confirmation, downloads a backup of the previous save when available and restarts the game. Check the game and revision yourself. A raw file has no reliable game identifier. For an unknown card, the first supported raw file sets the chip size. See the [device list and limits](docs/TECHNICAL.md#milestone-8-verification).

**Save states** resume the entire machine. Choose a slot, then **Save** or **Load**. A dot marks an occupied slot.

| Slot | Save | Load | Lifetime |
| --- | --- | --- | --- |
| 1–9 | Shift + number | Number | Stored per card in this browser |
| Quick | F5 | F8 | Until you replace the card, eject or reload |

If a state contains different cartridge data, the player protects the stored save. **Reset** returns to it. To keep playing from the restored data, export it and import that file to make it the new cartridge save.

The browser keeps progress locally in IndexedDB by card content. Renaming a file keeps its slots. Changing the program or revision creates a separate set. If storage is blocked, progress lasts only until the page closes or reloads. Export a `.sav` before clearing browser data, changing browsers or moving the standalone file.

## Check the build

| Command | What it checks |
| --- | --- |
| `npm run typecheck` | Strict browser build and a separate check without DOM types for the machine, state codec, header parser and input logic |
| `npm test` | Build, CPU, IPC, timing, dual displays, 3D rendering, card reads, boot, SPI, clock, audio, input, gamepad profiles, EEPROM, flash and snapshot integrity |
| `npm run trace` | Dual-program exchange and expected timeout with the sender disabled |
| `npm run timing` | Shared RAM arbitration, IRQ delivery and DMA event order |
| `npm run video` | Two native PNG pairs, screen hashes, HBlank transfers and capture readback |
| `npm run geometry` | Textured polygons, FIFO stalls, LCD swap and both 3D capture paths |
| `npm run boot` | Generated card reads, calibrated taps, LCD swap and lid replay |
| `npm run sound` | Stereo and capture hashes across different scheduling intervals |
| `npm run replay` | Generate Star Relay, compare two 600-frame runs and verify 600 more frames after a mid-write restore |
| `npm run test:browser` | Both entry points offline and a clean-profile save round trip using Playwright and installed Google Chrome |
| `npm run benchmark` | Frame intervals and Web Audio scheduling gaps in an isolated offline Chrome profile |
| `npm run rockwrestler -- path/to/rockwrestler.nds` | Optional [homebrew checks](docs/TECHNICAL.md#homebrew-and-hardware-comparison) with a locally supplied test card |
| `npm run verify` | Type checks, build, unit tests, 600-frame replay and offline browser checks |
| `npm run inspect -- path/to/library` | Optional read-only check of a file or a directory of local cards. Defaults to `roms/`. |

Keep personal media and firmware in their ignored directories. The tests generate their own headers. No game files, firmware or save data are bundled.
