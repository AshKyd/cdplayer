# Component exports

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

Subpath exports in `package.json` expose the Svelte UI components and non-Tauri helpers so another Vite + Svelte 5 app (such as the product website) can import them directly without an `index.ts` barrel.

## Files

- `package.json`: `exports` map pointing each subpath directly to its `.svelte` or `.ts` source file under `src/lib/`, with `svelte`, `types`, and `default` conditions.
- `src/lib/components/PlayerView/PlayerView.svelte`: the shared player window layout (visualiser backdrop, `CoverViewer`, frosted-glass `TrackTable` section with `riseFade`, and frosted-glass `AppControls` bar). Used by `src/routes/+page.svelte` and exported as `cdplayer/components/PlayerView`.
- `src/lib/components/Visualiser/Visualiser.svelte` and `src/lib/components/CoverViewer/CoverViewer.svelte`: accept `contained` (`false` by default) to position themselves `absolute` inside an embedded frame instead of `fixed` over the viewport.

## API

Exported subpaths include:

- Components: `cdplayer/components/PlayerView`, `AppControls`, `AlbumHeader`, `CopyfitText`, `CoverViewer`, `DiscSpinner`, `SeekBar`, `TrackTable`, `TransportControls`, `Visualiser`, `WindowControls`.
- Helpers and types: `cdplayer/components/TrackTable/trackRows`, `cdplayer/visualisers/visualiserCatalogue`, `cdplayer/visualisers/butterchurnPresets`, `cdplayer/theme/coverColours/extractCoverColours`, `cdplayer/theme/coverColours/pickCoverColours`, `cdplayer/transitions/riseFade`, `cdplayer/transitions/withViewTransition`, `cdplayer/playback/WebAudioHandler`, `cdplayer/playback/format`, `cdplayer/metadata/types`.

## Behaviour

- Every exported file and its transitive imports use relative paths instead of `$lib/`, so a consumer app's own `$lib` alias never collides.
- `Visualiser` imports `butterchurn` dynamically inside `onMount` rather than at module top level, because `butterchurn` writes to `window` on load and would fail during SvelteKit SSR.
- `PlayerView` renders `<main>` in standalone desktop mode and `<div>` when `contained` is `true`, avoiding nested `<main>` landmarks inside a host page. Passing `externalVisualiser` keeps the frame transparent and skips mounting an inner `Visualiser` canvas so a host can share one backdrop canvas behind both the page and the player. Passing `playPauseOnly` leaves only the play/pause button interactive while keeping the other controls visible and `inert`.
- `Visualiser` accepts `fade` (`true` by default; pass `false` when a host manages opacity itself, such as a crossfade) and `onready` (called once after the first preset frame renders).

## Consumer setup

A Vite + SvelteKit consumer installing `cdplayer` (for example via `"cdplayer": "file:../cdplayer"`) needs:

- `svelte-akui` and `bootstrap-icons` installed in its own dependencies (`svelte-akui`'s `Icon` globs `/node_modules/bootstrap-icons/icons/*.svg`).
- `resolve.dedupe: ['svelte', 'svelte-akui']` so symlinked packages share one Svelte runtime and theme context.
- `ssr.noExternal: ['cdplayer']` and `optimizeDeps.exclude: ['cdplayer']` so Vite compiles the `.svelte` sources.
- `server.fs.allow` covering the linked `cdplayer` directory during dev.

## Limits

- Exports point to TypeScript and Svelte source files, so consumers must build with Vite and `@sveltejs/vite-plugin-svelte`.
- Tauri-backed components (`CoverTheme`, `CoverAccent`, `FileDrop`, `LastFmScrobbler`, `NativeWindowTheme`, `RevealWindow`) are not exported.
