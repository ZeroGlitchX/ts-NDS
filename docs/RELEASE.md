# ts-NDS v1.0.0

ts-NDS emulates the original Nintendo DS (NTR-001) in a browser. This first public release supports DS mode. Retail game compatibility is experimental.

## Play offline

Open `ts-NDS.html` and choose **Load card** or drop an uncompressed `.nds` image onto the console. The HTML includes the emulator, controls, artwork and font. Supply your own card. No BIOS or firmware files are required for direct boot.

To try the emulator without a retail card, build the [Star Relay test card](../README.md#play-star-relay) from source. It runs independent ARM9 and ARM7 programs and tests the stylus, sound and high-score storage.

- Use a keyboard, touch controls or a [configurable gamepad](../README.md#try-the-controls). Click or tap the lower screen to use the stylus.
- [Cartridge saves](../README.md#save-progress) are stored locally. Export a `.sav` before moving between browsers or clearing site data. Import it to transfer progress.
- Each card has nine persistent state slots plus a session quick save. Use F5 to save and F8 to load the quick state. This release retains NDSS v1 compatibility.

## Performance and compatibility

The target is 59.83 FPS. In offline Chrome on the test machine, the opening fight in *Castlevania — Dawn of Sorrow* delivered a median of 36.42 FPS across three 600-frame runs. The *Chinatown Wars* plane sequence delivered 51.92 FPS. Motion and audio can stutter in demanding scenes. *Golden Sun — Dark Dawn* reached character naming. These checks cover specific scenes. See [compatibility](../README.md#compatibility) for other games and unsupported hardware.

For performance contributions, start with the [replay routes and results](POTENTIAL_OPTIMIZATIONS.md#graphics-and-scheduling) and [V8 retest checklist](POTENTIAL_OPTIMIZATIONS.md#retesting-after-a-v8-update). Include the browser version, processor, scene, inputs, before-and-after frame times and replay comparisons. Keep personal cards, saves and snapshots out of the repository.

## Reproduce the standalone build

Use the `v1.0.0` source tag. Verification used Linux x64, Node.js 22.22.1, npm 9.2.0 and Google Chrome 159.0.8154.58. Install Chrome for the offline browser checks.

```sh
npm ci
npm run verify
cmp dist/ts-NDS.html dist/app/index.html
sha256sum dist/ts-NDS.html
```

The 232,832-byte page has SHA-256 `f3e8b2961b8380090d36a6d07e70c1fa1288abd0a67a10407c415758725d268d`. The only change to the [previous tested page](TECHNICAL.md#graphics-and-scheduling-follow-up) is the version in the generator metadata.

All 224 tests passed in a clean source export. Both 600-frame Star Relay runs and 600 frames after a mid-write restore matched. Offline Chrome verified the preview and standalone pages, including controller input, stylus, audio, cartridge imports and save states.
