import { describe, expect, it } from "vitest";
import type { Toc } from "$lib/disc/types";
import { cdTextToMetadata, readCdTextMetadata } from "./readCdText";
import type { CdText, CdTextFields } from "./parseCdText";

const toc: Toc = {
  tracks: [
    { number: 1, first_sector: 0, last_sector: 999, is_audio: true },
    { number: 2, first_sector: 1000, last_sector: 1999, is_audio: true },
    { number: 3, first_sector: 2000, last_sector: 4999, is_audio: false },
  ],
  leadout_sector: 5000,
};

const fields = (overrides: Partial<CdTextFields>): CdTextFields => ({
  title: "",
  performer: "",
  songwriter: "",
  composer: "",
  arranger: "",
  message: "",
  code: "",
  ...overrides,
});

describe("cdTextToMetadata", () => {
  it("lists the audio tracks, falling back to the album's performer", () => {
    const cdText: CdText = {
      album: fields({ title: "Mix Tape", performer: "Various" }),
      tracks: new Map([[2, fields({ title: "B Side", performer: "Someone" })]]),
    };
    expect(cdTextToMetadata(cdText, toc, "disc-id")).toEqual({
      discId: "disc-id",
      releaseId: "",
      album: "Mix Tape",
      artist: "Various",
      year: "",
      tracks: [
        { number: 1, title: "", artist: "Various" },
        { number: 2, title: "B Side", artist: "Someone" },
      ],
      coverUrl: null,
    });
  });
});

describe("readCdTextMetadata", () => {
  it("is null when the drive refuses or returns nothing", async () => {
    expect(await readCdTextMetadata(toc, { readReply: () => Promise.reject(new Error("sense key 0x5")) })).toBeNull();
    expect(await readCdTextMetadata(toc, { readReply: async () => new ArrayBuffer(0) })).toBeNull();
  });

  it("parses the reply into metadata with the disc ID", async () => {
    // One title pack for the album "Hi" and track 1 "Yo", with its CRC zeroed (accepted).
    const text = [..."Hi\0Yo\0"].map((character) => character.charCodeAt(0));
    const packBytes = [0x80, 0, 0, 0, ...text, ...Array(12 - text.length).fill(0), 0, 0];
    const reply = new Uint8Array([0, 20, 0, 0, ...packBytes]).buffer;

    const metadata = await readCdTextMetadata(toc, { readReply: async () => reply });
    expect(metadata).toMatchObject({ album: "Hi", tracks: [{ number: 1, title: "Yo" }, { number: 2, title: "" }] });
    expect(metadata?.discId).toHaveLength(28);
  });
});
