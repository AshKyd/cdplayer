# VolumeControl

The volume button in the controls bar, to the right of the playlist button. Scroll over it to change the volume, or click it to open a vertical slider.

## Files

- `src/lib/components/VolumeControl/VolumeControl.svelte`: the button and its slider popover.
- `src/lib/components/VolumeControl/volumeSteps.ts`: `volumeAfterWheel()`, `clampVolume()`, `volumeIconName()`, `VOLUME_PER_NOTCH`.
- `src/lib/components/VolumeControl/volumeSteps.test.ts`: tests.
- `src/lib/components/VolumeControl/VolumeControl.stories.svelte`: stories (`Interactive`, `Muted`).

## API

- Bindable `volume`: 0 (silent) to 1 (full), default 1.

## Behaviour

- Scrolling over the button or the open slider changes the volume by 5% per mouse-wheel notch (100 px of `deltaY`). Trackpads move it in proportion to the distance scrolled. Scrolling up turns it up and down turns it down, by the direction the wheel or fingers move: under macOS natural scrolling (`webkitDirectionInvertedFromDevice`) `deltaY` is flipped back. The wheel listener is not passive, so the page doesn't scroll at the same time.
- Values are rounded to whole percent.
- The icon is `volume-mute` at 0, `volume-down` below 50% and `volume-up` from 50%. It is scaled to 120%, since these icons are drawn smaller in their box than the other control icons. `volume-down` is moved 2/16 left so its speaker lines up with the other two, and the speaker doesn't move as the volume changes. The button's accessible label gives the percentage; there is no tooltip.
- Clicking the button opens a popover above it with akui's `Slider` turned upright (rotated -90°). The slider is styled like `SeekBar`: unfilled (`colour` and `afterColour` `none`) with a `rect` scrubber, and the shared `bare-slider-track` class from `src/lib/styles/bareSliderTrack.css` for the track and glow (see [ui.md](ui.md)). Focus moves to the slider, so the arrow keys work. It closes on Escape (focus goes back to the button), a press anywhere else, focus moving out of it (Tab), the window losing focus, or clicking the button again. The window listeners use the capture phase, so nothing that stops propagation can keep it open, and its Escape doesn't reach other Escape handlers.
- The popover opens and closes with CSS keyframe animations, not a Svelte transition (that rendered glitchily): 150 ms fading in while it scales from 85% out of the button below (`transform-origin: bottom center`), and 120 ms fading and shrinking back on close. A `closing` flag keeps it mounted until its own `animationend`, and it ignores pointer input meanwhile. With reduced motion (OS or akui's `data-reduced-motion`) it only fades.
- The popover's background is `--akui-bg` at 92% in light mode (nearly opaque, so the track keeps its contrast) and 70% in dark mode, with a 24px `backdrop-filter` blur so the slider stays legible over the visualiser. Its 1px border is `--akui-fg` at 10% and its shadow is a 1px lift.
- The page binds `volume` to `settings.volume`, so it is saved, kept between runs and synced between windows. The page passes it to `WebAudioHandler.volume`.

## Limits

- akui's `Slider` has no vertical mode, hence the rotation.
- Every scroll step saves the setting.
