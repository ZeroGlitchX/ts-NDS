# ts-NDS · Nintendo DS

**Milestone 1 · First ARM9 and ARM7 exchange** for the original Nintendo DS (NTR-001), written in strict TypeScript. The headless core runs two generated ARM programs and traces their messages. The browser still previews the console, stylus, controllers and card headers. **This build does not run games yet.**

[Controls](#try-the-controls) · [System diagram](#inside-ts-nds) · [Save progress](#save-progress) · [Milestones](docs/PLAN.md) · [Hardware references and experiments](docs/TECHNICAL.md)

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

## Trace the first exchange

Run `npm run trace` after installing dependencies. The [test card](tests/exchange.mjs) is generated in memory. No ROM file is required.

1. ARM7 signals that it is ready. ARM9 sends 41.
2. ARM7 reads the request, adds one and sends 42 back.
3. ARM9 stores 42 at `0x02001000`. Both message queues finish empty.
4. The command repeats with ARM9’s FIFO disabled. This time the request never arrives, and ARM7 times out after 100,000 model ticks with the result still zero.

Every line of the [transaction trace](docs/TECHNICAL.md#reading-the-trace) identifies the CPU, instruction, memory access and queue depths. Timing is provisional.

## Try the controls

Draw over the lake with a mouse, pen or finger. The stylus readout shows the last pixel touched, from (0, 0) to (255, 191). **Clear** restores the lake. Hold a button while drawing or slide across the D-pad for diagonal input. **Test** plays a short left-to-right browser chime. Pixel, Smooth and LCD affect both screens.

| DS control | Keyboard | Standard pad using DS positions |
| --- | --- | --- |
| D-pad | Arrow keys | D-pad or left stick |
| B / A | Z / X | Bottom / right |
| Y / X | A / S | Left / top |
| L / R | Q / W | Left / right bumper |
| Select / Start | Shift / Enter | Back / Start |

Press a button on the controller, then open **Gamepad → Set up**. Use automatic selection or pin a controller. Choose **Xbox labels** to match printed letters. Select an assignment to remap it, or use **Test buttons → Use mapping** for a guided setup. **Apply** saves the profile. **Cancel** discards changes. For gamepad access, use a local file, localhost or HTTPS.

## Inside ts-NDS

![The ARM9 and ARM7 test programs share main memory and use two directional IPC queues. The current preview inspects cards, samples controls and provides two browser canvases and a sound test.](assets/nds-architecture.svg)

The DS can send the main graphics engine to either physical display. The stylus stays with the lower LCD. The [hardware design](docs/TECHNICAL.md#display-and-input) keeps those two decisions independent. The [first CPU experiment](docs/TECHNICAL.md#first-experiment) exercises direct entry, a subset of ARM instructions and polling. The diagram also shows planned hardware.

## Save progress

Today the browser remembers theme, display, volume, mute and controller settings under `ts-nds:`. The drawing and card selection are temporary. Planned game support includes automatic per-card saves, **Import .sav** and **Export .sav** for supported writable devices, nine separate emulator state slots and a session quick save. See [preservation checks](docs/PLAN.md#8-preserve-progress).

## Check the build

| Command | What it checks |
| --- | --- |
| `npm run typecheck` | Strict browser build and a separate check without DOM types for the machine, header parser and input logic |
| `npm test` | Build, CPU and IPC regressions, card headers, input and gamepad profiles |
| `npm run trace` | Dual-program exchange and expected timeout with the sender disabled |
| `npm run test:browser` | Both entry points offline using Playwright and installed Google Chrome |
| `npm run verify` | All of the above |
| `npm run inspect -- path/to/library` | Optional read-only check of a file or a directory of local cards. Defaults to `roms/`. |

Keep personal media and firmware in their ignored directories. The tests generate their own headers. No game files, firmware or save data are bundled.
