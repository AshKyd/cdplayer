<h1 align="center">cdplayer</h1>

<p align="center"><strong>A gapless audio CD player for macOS, Windows and Linux.</strong><br>
Put a disc in. It finds the album, the track names and the cover, and plays it start to finish without a gap.</p>

<p align="center">
  <a href="https://cdplayer.app"><strong>⬇ Download cdplayer at cdplayer.app</strong></a>
</p>

<p align="center">
  <a href="https://cdplayer.app"><img src=".github/cdplayer-volume-eject.avif" alt="cdplayer playing an album, with track list, cover art and visualiser" width="720"></a>
</p>

## Development

cdplayer is a Tauri v2 + SvelteKit app. Rust reads the drive and decodes files; everything else is JS.

```bash
npm ci
npm run tauri dev
```

## Licence

ISC. See [LICENSE](LICENSE).
