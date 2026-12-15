# Exposé scrubber flash (light mode)

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

Notes on a WebKit rendering bug and its workaround.

## Symptom

- macOS only, light theme only, only while playing.
- During the Mission Control (Exposé) zoom animation, the seek bar's progress scrubber (and with the real slider, its track) flashed white for the length of the animation.
- Cmd-Tab and switching desktops do not trigger it.
- Dark mode is likely affected too, but the flash is dark there and can't be seen.

## Fix

- `Visualiser.svelte` keeps an invisible Web Animations animation running on its canvas: `filter: hue-rotate()` between 0 and 0.5 degrees, 2s each way, forever (`KEEP_ALIVE_KEYFRAMES`). It is cancelled when the visualiser unmounts.
- A filter, not opacity, so it doesn't fight the canvas's fade transition. An opacity animation (1 to 0.999) worked too.
- Tested by running the animation from the Web Inspector console: no flash across five Exposé zooms each, with the blur, the akui `Slider` and per-frame updates all unchanged.

## Cause (best current understanding)

- `.controls-bar` and `.playlist-panel` in `PlayerView.svelte` use `backdrop-filter` (frosted glass over the visualiser).
- During the zoom, macOS draws the window itself. Anything inside the glass that changes during the zoom has its glass worked out again, and a blur then pulls in an empty backdrop, so that area turns white. Unchanged areas keep their saved glass.
- The players set `positionSeconds` every animation frame, and the akui `Slider` positions its pieces from the exact value, so the slider is redrawn every frame while playing.
- The backdrop matters. With the visualiser swapped for a still CSS gradient, it still flashed. With an animated CSS gradient (a `hue-rotate` animation), it did not. The visualiser is drawn by the page, so it behaves like the still one. A compositor (Core Animation) animation behind the glass seems to keep the glass correct through the zoom.
- The flash is a timing race, so it doesn't happen every time. One clean try proves little; use five or more.

## What the page can see

- Logging showed no `visibilitychange`, `resize` or `devicePixelRatio` change during Exposé. `document.hidden` stays `false`.
- Focus does not change either, so freezing the seek bar on `blur` doesn't help.
- macOS has no public API for Mission Control. The only known check is polling the window list for a Dock-owned window, which is fragile and too slow to catch the start of the zoom. Not used.

## Ruled out

- WebGL: a still CSS gradient in place of the visualiser canvas still flashes, and the test page needs no canvas at all.
- The playlist panel and the album header: hiding either still flashes.
- Safari vs the app's WKWebView: the standalone test page doesn't flash in either.
- Window or canvas background colour (`tauri.conf.json` `backgroundColor`, black canvas).
- Moving the glass to a `::before` layer behind the controls.
- `brightness()` / `saturate()` in the filter: without blur there is no artefact. Blur is required.
- Blur size changes how bad it is (2px mild, 6px and 16px bad) but no blur size is clean.
- The hidden `<input type="range">` in the akui `Slider`.
- The slider's `--f` registered-property transition and the thumb's transitions.
- Container units (`cqw`) and `container-type`.

## What makes it worse

- Large areas that change: the akui `Slider`'s split track, which resizes (or re-clips) both pieces on every update.
- Glows (`box-shadow`) on changing elements.
- Giving the thumb its own compositing layer (`will-change: transform`, `transform` movement). This made the thumb flash badly.

## Other workarounds tried

- No blur in light mode (`brightness(1.8) saturate(1.4)` only, 86% bar and 90% panel tints): no flash, but loses the glass look.
- A scrubber with a static track and a plain thumb moved with `left` (no glow, no own layer): no flash across several tries, but needs a custom slider.
- Rounding the seek bar's position to whole seconds: much rarer flash, but the scrubber moved in visible jumps. One pixel of bar width looked bad too.

## Slider bisect

Done with a temporary debug slider in `SeekBar.svelte`, with the original light-mode blur. Thrown away afterwards.

- Plain track, thumb moved with `left`: no flash (single try).
- Transparent track with inset glow, thumb glow: no flash (single try).
- Split track around the thumb (resizing, `cqw` or `%`): flashes.
- Full-width track whose tint changes each second, moving glowing thumb: thumb flashes.
- Same, thumb still: no flash.
- Same, thumb without glow: much rarer, occasional flash on track and thumb.
- Same, thumb on its own layer moved with `transform`: thumb flashes badly.
- Real akui `Slider` without glows, without input, without transitions: whole track flashes badly every time.
- Split track drawn with `clip-path` (nothing resizes): track flashes.
- Static full-width track, thumb moved with `left`: track very rarely, thumb more often.
- Static track, transparent with inset glow and an 8% black fill, plain thumb moved with `left`: no flash across several tries.

## Test page

- [webkit-backdrop-blur-mission-control-flash.html](../examples/webkit-backdrop-blur-mission-control-flash.html): a still CSS gradient, a fixed bar with `backdrop-filter: blur(16px)`, and a counter in the bar that changes every frame. Reproduces the flash in Safari.
- Toggles: the counter in its own fixed-size box (a flex item, `width: 8rem`; on by default) or as plain text in the bar, and the workaround.
- Results:
  - Counter in its own box: its box flashes white. As plain text in the bar: no flash.
  - The box flashes even when the counter is hidden (`visibility: hidden`) but still updating. The white area is what WebKit redraws, not what is drawn.
  - An animated background (the workaround) stops it. Nothing changing: no flash. A plain white page: no visible flash (white on white).
  - Not needed: WebGL, `brightness()`/`saturate()`, a border, a second blurred element, `will-change`, glows.
- Theory: it goes wrong when only part of the blurred element is redrawn. Plain text in the bar likely redraws the whole line, which is most of the bar.
- Earlier, larger versions of the page also showed: a thumb moved by `left` over a still track flashes the track to the left of the thumb, and once-a-second updates can still flash, but less reliably.
- To load it in the app's dev build, copy it into `static/` (Vite won't serve `examples/`) and set `location.href = "/webkit-backdrop-blur-mission-control-flash.html"` in Web Inspector. Don't commit the copy.

## WebKit report (draft)

- Title: Part of a `backdrop-filter: blur()` element flashes white during the macOS Mission Control zoom when a child box repaints
- Platform: macOS, Safari and WKWebView (Tauri).
- Steps:
  1. Open `webkit-backdrop-blur-mission-control-flash.html`.
  2. Open Mission Control and close it again, a few times.
  3. Watch the counter in the blurred bar while the window zooms.
- Expected: the bar keeps its blurred backdrop through the zoom.
- Actual: the counter's box is drawn white, with no backdrop, for the length of the zoom animation. The rest of the bar is fine.
- Notes:
  - The counter is a fixed-width flex item updated every animation frame. As plain inline text in the bar, it doesn't flash.
  - It still flashes with the counter hidden (`visibility: hidden`) but updating, so it follows the repainted area, not what is drawn.
  - Needs a still backdrop. Any compositor animation behind the bar, even `filter: hue-rotate()` between 0 and 0.5 degrees, stops it (tick the checkbox).
  - Needs blur. `brightness()` and `saturate()` alone don't flash.
  - No `visibilitychange`, `resize`, focus or `devicePixelRatio` change reaches the page during Mission Control, so pages can't pause updates around it.
