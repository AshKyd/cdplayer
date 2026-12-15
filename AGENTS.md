# cdplayer

Tauri v2 + SvelteKit audio CD player. See `devdocs/architecture.md` for the overall design.

## Keep it a JS app

- Rust only does what JS cannot: talk to the drive (read the TOC, read sectors, re-open the drive) and decode audio files (`devdocs/file-decoder.md`). Keep Rust commands thin.
- State, timing, polling, queueing and decisions live in JS (`src/lib`). When a feature can be done in either, do it in JS.
- Pass anything time-based or Tauri-specific into JS classes as options (for example `DiscWatcher`'s `loadToc`) so they can be tested without Tauri.

## Documentation rule

- Each component of the build is documented in `devdocs/{componentname}.md` (kebab-case, e.g. `devdocs/cd-bridge.md`).
- Create the doc when you add a component. Update it in the same change when the component's behaviour, API or files change.
- Start each doc with its `# Title`, then a blank line, then this notice exactly, so readers who land there from a search know where to go:

  ```markdown
  > **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).
  ```

- Keep each doc short and plain: purpose, files, API, behaviour, limits.
- List the components in `devdocs/architecture.md` and link their docs.

## Logging

- New features write to the debug log (`devdocs/debug-log.md`): decisions, state changes, drive and OS calls with their results, and every caught error. Users send us this file when something goes wrong.
- JS: `createLogger("scope")` from `$lib/debugLog/debugLog`, with details as one JSON string. Plain `console.*` also reaches the file. Rust: `log::debug!`, `log::warn!`, `log::error!`, prefixed with `[scope]`.
- Never log secrets (the Last.fm session key, passwords, tokens).
- Keep hot paths (per chunk, per frame) out of the log, or log a summary.

## Commits

- Start every commit message with a type prefix: `feat:`, `bug:`, `chore:`, `docs:`, and so on (`refactor:`, `test:`, `style:` when they fit). Use `bug:` rather than `fix:`.

## Licensing

- The project is ISC. Do not add GPL/LGPL dependencies (check with `cargo deny check licenses` in `src-tauri`).
