# CD-Text

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

Reads the album, artist and track names stored on the disc itself. `CDPlayer` uses them when MusicBrainz has no match (often a burnt disc) or when lookups are turned off. Most pressed discs have no CD-Text.

Rust only fetches the raw bytes. Parsing is JS.

## Files

- `src-tauri/src/disc/cd_text.rs`: `read_cd_text(drive_path)`, the per-platform drive call.
- `src-tauri/src/disc/reader.rs`: `DiscHandle::read_cd_text()`, queued on the reader thread.
- `src-tauri/src/commands.rs`: the `get_cd_text` command.
- `src/lib/metadata/cdText/parseCdText.ts`: `parseCdText(reply)`. The pack CRC uses `crc16xmodem` from the `crc` package (MIT).
- `src/lib/metadata/cdText/readCdText.ts`: `readCdTextMetadata(toc)` and `cdTextToMetadata()`.

## Rust: `get_cd_text`

- Returns the drive's reply to READ TOC/PMA/ATIP format 5 as raw bytes (an `ArrayBuffer` in JS). Empty when the drive reports no packs. An error when the drive refuses, which for most drives also means the disc has none.
- `cd-da-reader` doesn't read CD-Text and doesn't expose its handle, so `Disc::open_default()` keeps the drive's path and `read_cd_text` opens a second handle to it:
  - macOS: `DKIOCCDREADTOC` ioctl with `kCDTOCFormatTEXT` on `/dev/rdiskN`, read-only. Works while the disc is mounted.
  - Linux and Windows: the READ TOC command (`43 00 05 ...`) through the SCSI transport in `volumes::drive_speed` (`open_scsi_drive`, `Scsi`).
- The reply is read in two steps: the 4-byte header for the length, then the whole reply. Some drives refuse an allocation length longer than their data.
- The request goes through the reader thread like a sector read, so it never talks to the drive mid-read. It opens the drive if needed and refuses with "the disc changed" if the TOC no longer matches.
- Logged as `[cd-text]`: bytes, pack count and time, or the drive's error.

## JS: parsing

- The reply is a 4-byte header, then 18-byte packs: type, track number, sequence number, block/character flags, 12 bytes of text and a CRC.
- Packs with a wrong CRC are skipped. A CRC of zero is accepted, because some drives zero it.
- Each text type's packs are joined into one stream of null-terminated strings: the album first, then track by track. A lone tab means "same as the previous track".
- Text types read: title (0x80), performer (0x81), songwriter, composer, arranger, message and UPC/ISRC (0x8E). Genre, disc ID and TOC packs are ignored.
- A disc can hold up to 8 blocks (languages). The English block is used if the size info (0x8F) names one, otherwise the lowest block.
- The size info's character code picks the decoder: Latin-1, ASCII, Shift-JIS, EUC-KR or GBK. Without size info, double-byte text is read as Shift-JIS, and single-byte text as Latin-1.
- `cdTextToMetadata()` makes a `DiscMetadata`: the album title and performer, and each audio track's title and performer (falling back to the album's). `releaseId` and `year` are empty and `coverUrl` is `null`.
- `readCdTextMetadata()` never throws. It returns `null` when the drive gives nothing or there is no text. It logs a summary (pack count, bad CRCs, blocks, character code) and, at debug level, the raw reply as hex, so a disc that parses wrongly can be reproduced from a user's log.

## In the player

- `CDPlayer.#lookUpMetadata()` tries MusicBrainz first (when `musicBrainzEnabled` is on). If that finds nothing, it reads CD-Text. When lookups are off, it reads CD-Text only, since that never leaves the machine.
- The read has its own time limit (`cdTextTimeoutMs`, 20 s). A failed or slow read is the same as no CD-Text.
- When CD-Text is used, `metadataError` is empty; the MusicBrainz reason is still logged.

## Limits

- Untested on Linux drives. On Windows, one drive (ASUS BC-12D2HT) returned a disc's 688-byte reply without admin rights.
- No cover or year: CD-Text has neither.
- CD-Text is not cached. It is read again each time the disc is found and MusicBrainz misses.

## Tests

- `cd_text.rs`: the two-step read, trimming, no packs, refusal, the command bytes, and the macOS ioctl struct layout and number.
- `reader.rs`: the request opens the drive if needed, and is refused for a swapped or ejected disc.
- `parseCdText.test.ts`: text across packs, Latin-1, tab repeats, bad and zeroed CRCs, choosing the English block, Shift-JIS, UPC/ISRC, the header length, and empty replies.
- `readCdText.test.ts`: conversion to `DiscMetadata` and a failing drive.
- `CDPlayer.svelte.test.ts`: CD-Text used when MusicBrainz misses, not read when it hits, read with lookups off, and a read that never finishes.
