# Releasing

Cut a release from macOS, on a clean `main`. Set up the build first (`BUILDING.md`): Rust, Docker, the signing cert and the notarisation details in `.env`. You also need `gh` logged in (`gh auth login`) and `cargo-deny` (`cargo install cargo-deny`).

Details: `devdocs/release.md`.

## Steps

1. Set the version. Type it in full; it must be newer than the current one (`patch`, `minor` and `major` are not accepted):
   ```bash
   npm run release:bump -- 0.2.0
   ```
   This checks the tree is clean and on `main`, runs the tests and the licence check, sets the version in `package.json`, `Cargo.toml` and `Cargo.lock`, and makes a `chore: release v<version>` commit and a `v<version>` tag. Nothing is pushed.
2. Build macOS, send the `.dmg` to Apple, then build the Windows x64 and ARM64 installers in Docker:
   ```bash
   npm run release:build
   ```
   Docker must be running. To add Linux bundles, run `npm run build:linux` before collecting.
3. Staple the `.dmg` and gather the files:
   ```bash
   npm run release:collect
   ```
   If Apple hasn't finished, it stops and says so. Run it again later. The files go to `release/v<version>/assets`, with a `SHA256SUMS`. It stops if the macOS or either Windows bundle is missing. Missing Linux bundles are listed and left out.
4. Edit the release notes in `release/v<version>/notes.md`. They're drafted from the `feat:` and `bug:` commits since the last tag. Keep your text above the `---` footer that links to the download page; `publish` puts the footer back if it's removed.
5. Push and make a draft GitHub release:
   ```bash
   npm run release:publish
   ```
6. Open the draft on GitHub, look it over, and click Publish. The app's update check only sees published releases.

## If something goes wrong

- A build fails after the bump: fix it, commit, then move the tag to the new commit (it isn't pushed yet):
  ```bash
  git tag -f v0.2.0
  ```
  Then run `npm run release:build` again.
- To abandon a bump that isn't pushed:
  ```bash
  git tag -d v0.2.0
  ```
  ```bash
  git reset --hard HEAD~1
  ```
