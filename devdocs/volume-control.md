# VolumeControl

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

The volume button in the controls bar, to the right of the playlist button. Scroll over it to change the volume, or click it to open a vertical slider.

## Files

- `src/lib/components/VolumeControl/VolumeControl.svelte`: the button and its slider popover.
- `src/lib/components/VolumeControl/VolumeIcon/VolumeIcon.svelte`: the button's icon (see below).
- `src/lib/components/VolumeControl/volumeSteps.ts`: `volumeAfterWheel()`, `clampVolume()`, `volumeWaveOpacity()`, `VOLUME_WAVE_COUNT`, `VOLUME_PER_NOTCH`.
- `src/lib/components/VolumeControl/volumeSteps.test.ts`: tests.
- `src/lib/components/VolumeControl/VolumeControl.stories.svelte`: stories (`Interactive`, `Muted`).

## API

- Bindable `volume`: 0 (silent) to 1 (full), default 1.

## Behaviour

- Scrolling over the button or the open slider changes the volume by 5% per mouse-wheel notch (100 px of `deltaY`). Trackpads move it in proportion to the distance scrolled. A positive `deltaY` turns it up and a negative one turns it down. That is the wheel moving up under macOS natural scrolling, which is on by default. The wheel listener is not passive, so the page doesn't scroll at the same time.
- Values are rounded to whole percent.
- The icon is `VolumeIcon`: a speaker with three sound waves, each fading in across its own third of the range (`volumeWaveOpacity()`), or a cross at 0. The button's accessible label and native tooltip give the percentage.
- Clicking the button opens a popover above it with akui's `Slider` turned upright (rotated -90°). The slider is styled like `SeekBar`: unfilled (`colour` and `afterColour` `none`) with a `rect` scrubber, and the shared `bare-slider-track` class from `src/lib/styles/bareSliderTrack.css` for the track and glow (see [ui.md](ui.md)). Focus moves to the slider, so the arrow keys work. It closes on Escape (focus goes back to the button), a press anywhere else, focus moving out of it (Tab), the window losing focus, or clicking the button again. The window listeners use the capture phase, so nothing that stops propagation can keep it open, and its Escape doesn't reach other Escape handlers.
- The popover opens and closes with CSS keyframe animations, not a Svelte transition (that rendered glitchily): 150 ms fading in while it scales from 85% out of the button below (`transform-origin: bottom center`), and 120 ms fading and shrinking back on close. A `closing` flag keeps it mounted until its own `animationend`, and it ignores pointer input meanwhile. With reduced motion (OS or akui's `data-reduced-motion`) it only fades.
- The popover's background is `--akui-bg` at 92% in light mode (nearly opaque, so the track keeps its contrast) and 70% in dark mode, with a 24px `backdrop-filter` blur so the slider stays legible over the visualiser. Its 1px border is `--akui-fg` at 10% and its shadow is a 1px lift.
- The page binds `volume` to `settings.volume`, so it is saved, kept between runs and synced between windows. The page passes it to `WebAudioHandler.volume`.

## VolumeIcon

- Prop `volume`, 0 to 1.
- One inline SVG built from the paths of bootstrap-icons' `volume-up` and `volume-mute` (MIT). The speaker is drawn once and never moves; only the waves and the cross change beside it.
- The viewBox is cropped to the drawing (`0.85 1.33 13.33 13.33`), so it fills its 1em box like the other control icons.
- Each wave's opacity follows the volume directly, with no animation: at 50% the first wave is solid, the second half faded and the third hidden. A very low volume (under about 5%) shows only a faint first wave and no cross. The cross grows from 30% as it fades in, and shrinks back as it fades out, over 250 ms (`quadOut`). It is a small zoom inside the icon, so it plays with reduced motion too.

## Limits

- The scroll direction assumes macOS natural scrolling. Browsers don't expose the user's direction setting, so it is backwards with natural scrolling off, and on Windows and Linux. Fix when going cross-platform (for example, read `com.apple.swipescrolldirection` from Rust and add a setting).
- akui's `Slider` has no vertical mode, hence the rotation.
- Every scroll step saves the setting.
