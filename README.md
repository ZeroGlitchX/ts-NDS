# ts-NDS · Nintendo DS

**Milestone 5 · Stereo sound and microphone** for the original Nintendo DS (NTR-001), written in strict TypeScript. The headless core runs two processors, renders both screens, reads a generated card and mixes 16 sound channels. The browser previews the console, controls and card headers, plays a DS mixer test and offers an optional microphone level check. **Browser gameplay is planned for Milestone 7.**

[Controls](#try-the-controls) · [Audio](#check-sound-and-microphone) · [Boot test](#check-card-boot-and-touch) · [Standby artwork](#standby-artwork) · [System diagram](#inside-ts-nds) · [Save progress](#save-progress) · [Milestones](docs/PLAN.md) · [Hardware references and experiments](docs/TECHNICAL.md)

![Silver upright ts-NDS with a continuous mountain and lake scene on two screens, front L and R buttons and a side panel](docs/console.jpg)

The two 256 × 192 LCDs share one recessed frame with a thin silver divider. The lower screen accepts stylus input. Both shoulder buttons sit on the front above the D-pad and face buttons.

## Build and open

Use Node.js 22 and npm. No game, BIOS or firmware is needed for this preview.

```sh
npm ci
npm run build
```

Open `dist/ts-NDS.html` directly in a browser. This portable file works offline and includes the artwork, controls, [font and license](assets/press-start-2p-LICENSE.txt). The same page is at `dist/app/index.html`. For development, run `npm run build:preview` and open [index.html](index.html).

**Load card** or drop a raw `.nds` file. The preview reads only its first 512 bytes and checks the header checksum and both program ranges against the file length. It recognizes the DS portion of enhanced cards and rejects DSi-only software. A failed replacement keeps the previous selection. **Eject** clears the preview. These checks do not verify the program contents.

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

## Check card boot and touch

Run `npm run boot` in Node. The generated card reads two sectors, then plots the four corners and center of the lower LCD. It swaps display engines and repeats the taps in different colors. The command replays the same inputs, checks both screens and verifies sleep and wake. It needs no game or firmware files.

To trace early startup with local media, choose a card or a directory of raw `.nds` files. These read-only checks stop at the tick budget or the first unsupported operation on each card. Reaching the budget alone says nothing about gameplay.

```sh
npm run boot -- --card roms/example.nds --ticks 100000
npm run boot -- --library roms --ticks 1120380
```

See [boot profiles and limits](docs/TECHNICAL.md#milestone-4-verification) for the optional local BIOS and firmware paths, the supported services and the test results.

## Check sound and microphone

Select **Test** beside Volume to hear three notes move from left to right through the emulated mixer. The volume slider and mute button control playback.

**Microphone → Enable** requests access for a local level meter. The microphone starts off each time. **Disable** or hide the page to release it. The meter never records or plays back your voice. If the browser blocks access over local HTTP, try HTTPS or localhost.

Run `npm run sound` to check the [native stereo and two capture buffers](docs/TECHNICAL.md#milestone-5-verification) against known hashes. This test runs without a microphone or speakers.

## Try the controls

Draw over the lake with a mouse, pen or finger. The stylus readout shows the last pixel touched, from (0, 0) to (255, 191). **Clear** restores the lake. Hold a button while drawing or slide across the D-pad for diagonal input. Pixel, Smooth and LCD affect both screens.

| DS control | Keyboard | Standard pad using DS positions |
| --- | --- | --- |
| D-pad | Arrow keys | D-pad or left stick |
| B / A | Z / X | Bottom / right |
| Y / X | A / S | Left / top |
| L / R | Q / W | Left / right bumper |
| Select / Start | Shift / Enter | Back / Start |

Press a button on the controller, then open **Gamepad → Set up**. Use automatic selection or pin a controller. Choose **Xbox labels** to match printed letters. Select an assignment to remap it, or use **Test buttons → Use mapping** for a guided setup. **Apply** saves the profile. **Cancel** discards changes. For gamepad access, use a local file, localhost or HTTPS.

## Inside ts-NDS

![ARM9 reads the card through DMA. ARM7 samples the pen through SPI and sends coordinates to ARM9 over IPC. The current preview inspects cards, samples controls and provides two browser canvases and a DS mixer test with an optional microphone meter.](assets/nds-architecture.svg)

The DS can send the main graphics engine to either physical display. The stylus stays with the lower LCD. The [hardware design](docs/TECHNICAL.md#display-and-input) keeps those two decisions independent. The [headless machine](docs/TECHNICAL.md#processors-and-memory) models the two ARM versions, banked registers, ARM9 caches and protection, and separate timers, interrupts and DMA channels. The [video model](docs/TECHNICAL.md#milestone-3-verification) adds nine VRAM banks, two 2D engines, display capture and LCD interrupts. The [card interface](src/slot1.ts) delivers one word per data-ready event. [ARM7 peripherals](src/peripherals.ts) track the pen, buttons, lid, power and real-time clock. The [audio model](src/sound.ts) clocks PCM, ADPCM, PSG, noise and two capture units. The diagram also shows planned hardware.

## Save progress

Today the browser remembers theme, display, volume, mute and controller settings under `ts-nds:`. The drawing and card selection are temporary. Planned game support includes automatic per-card saves, **Import .sav** and **Export .sav** for supported writable devices, nine separate emulator state slots and a session quick save. See [preservation checks](docs/PLAN.md#8-preserve-progress).

## Check the build

| Command | What it checks |
| --- | --- |
| `npm run typecheck` | Strict browser build and a separate check without DOM types for the machine, header parser and input logic |
| `npm test` | Build, CPU, IPC, timing, dual displays, card reads, boot, SPI, clock, audio, input and gamepad profiles |
| `npm run trace` | Dual-program exchange and expected timeout with the sender disabled |
| `npm run timing` | Shared RAM arbitration, IRQ delivery and DMA event order |
| `npm run video` | Two native PNG pairs, screen hashes, HBlank transfers and capture readback |
| `npm run boot` | Generated card reads, calibrated taps, LCD swap and lid replay |
| `npm run sound` | Stereo and capture hashes across different scheduling intervals |
| `npm run test:browser` | Both entry points offline using Playwright and installed Google Chrome |
| `npm run verify` | Type checks, build, unit tests including the exchange and timing probes, then offline browser checks |
| `npm run inspect -- path/to/library` | Optional read-only check of a file or a directory of local cards. Defaults to `roms/`. |

Keep personal media and firmware in their ignored directories. The tests generate their own headers. No game files, firmware or save data are bundled.
