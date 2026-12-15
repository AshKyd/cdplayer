# File metadata (JS)

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

Fills a file's title, artist, album and track number from its tags. Rust returns every tag unfiltered (`get_metadata`, see [file-decoder.md](file-decoder.md)); the JS side chooses which ones matter.

## Files

- `src/lib/files/fileMetadata.ts`: `FileTag`, `readFileTags`, `pickTrackInfo`.
- `src/lib/files/fileTrack.ts`: `applyTags`, and the tag fields on `FileTrack`.
- `src/lib/files/discMetadataCache.ts`: `CachedFileMetadata`, `DiscMetadataStore`, `keyValueDiscMetadataStore()`, `memoryDiscMetadataStore()`.
- `src/lib/playback/FilePlayer.svelte.ts`: reads tags when files are added.

## API

- `readFileTags(path, { invokeCommand })`: calls `get_metadata`. Resolves to `[]` if the file can't be read, so a failure only leaves the file name as the title.
- `pickTrackInfo(tags)`: `{ title, artist, album, albumArtist, trackNumber, year }`, each `undefined` when missing. Matches by `standard` name first, then by raw key (case-insensitive) for the common ID3, Vorbis, MP4 and RIFF keys. Takes the first non-empty value. `trackNumber` reads `3/12` as 3; `year` is the first four digits of a date.
- `applyTags(track, tags)`: a copy of the `FileTrack` with those fields set and `tags` stored. A missing tag keeps the existing value, so a file with no title tag keeps its file name.

## Behaviour

- `FilePlayer.enqueue` adds the tracks (titled from the file name), then reads their tags one file at a time, top to bottom, and fills them in. It is in series so an optical drive isn't made to seek between files. Playback never waits on tags.
- Each track is found again by `id` when its tags arrive, so tags for a cleared playlist are dropped.
- Files with no tags (an empty list) are left alone.

## Metadata cache

- Only for an MP3 disc loaded with `FilePlayer.loadDisc()`. Dropped files are never cached.
- One entry, for the last disc, keyed by the same `filesDiscKey()` as the resume point ([file-player.md](file-player.md)). It is stored under one fixed key (`files-disc-metadata`) in the Dexie cache, so loading another disc replaces it.
- Each file's `tags` and `durationSeconds` are stored by playlist index. The key includes the files' relative paths in order, so a match means the same files.
- `loadDisc()` with the cached key fills the tracks from the cache and reads nothing off the disc. Any other key reads the tags as above, then saves them once every file is read. A half-read disc is never saved.
- A file's length is saved again when it is first opened for playing.
- Unlike the resume point, stopping, ejecting and playing out keep it.
- `keyValueDiscMetadataStore(cache)`: a missing, corrupt or blocked cache reads as nothing stored; a failed write is ignored.

## Limits

- No cover art.
- The playlist is never reordered by track number: it stays in the order the files were given (the disc's order) on purpose.
