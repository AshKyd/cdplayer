import { invoke } from "@tauri-apps/api/core";
import { createLogger } from "$lib/debugLog/debugLog";
import type { Toc } from "$lib/disc/types";
import { computeDiscId } from "../discId";
import type { DiscMetadata } from "../types";
import { parseCdText, type CdText } from "./parseCdText";

const log = createLogger("cd-text");

interface Options {
  /** Reads the raw reply from the drive; defaults to the `get_cd_text` command. Tests pass a fake. */
  readReply?: () => Promise<ArrayBuffer>;
}

/**
 * CD-Text as `DiscMetadata`, for the audio tracks on `toc`. A track's artist falls back to the album's. CD-Text
 * has no year, cover or MusicBrainz release, so those are empty.
 */
export const cdTextToMetadata = ({ album, tracks }: CdText, toc: Toc, discId: string): DiscMetadata => ({
  discId,
  releaseId: "",
  album: album.title,
  artist: album.performer,
  year: "",
  tracks: toc.tracks
    .filter(({ is_audio }) => is_audio)
    .map(({ number }) => ({
      number,
      title: tracks.get(number)?.title ?? "",
      artist: tracks.get(number)?.performer || album.performer,
    })),
  coverUrl: null,
});

/**
 * The disc's CD-Text as `DiscMetadata`, or `null` if it has none or the drive can't read it. Never throws: CD-Text
 * is a fallback, and most pressed discs don't have it. The read is local, so it needs no network and no setting.
 */
export const readCdTextMetadata = async (
  toc: Toc,
  { readReply = () => invoke<ArrayBuffer>("get_cd_text") }: Options = {},
): Promise<DiscMetadata | null> => {
  const reply = await readReply().catch((reason: unknown) => {
    log.info("Drive gave no CD-Text", { reason: reason instanceof Error ? reason.message : String(reason) });
    return null;
  });
  if (!reply) return null;

  const bytes = new Uint8Array(reply);
  const { cdText, summary } = parseCdText(bytes);
  log.info("Read CD-Text", { bytes: reply.byteLength, ...summary, found: cdText !== null });
  // The raw reply (at most a few KB, once per disc), so a disc that parses wrongly can be reproduced from a user's log.
  log.debug("CD-Text reply", { hex: Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("") });
  if (!cdText) return null;

  return cdTextToMetadata(cdText, toc, (await computeDiscId(toc)) ?? "");
};
