import crc16xmodem from "crc/calculators/crc16xmodem";
import { describe, expect, it } from "vitest";
import { parseCdText } from "./parseCdText";

// ---- Building replies the way a drive sends them ----

interface PackOptions {
  type: number;
  track: number;
  sequence: number;
  block?: number;
  isDoubleByte?: boolean;
  text: number[];
}

/** One 18-byte pack with its inverted CRC. */
const pack = ({ type, track, sequence, block = 0, isDoubleByte = false, text }: PackOptions): number[] => {
  const body = new Uint8Array([type, track, sequence, (isDoubleByte ? 0x80 : 0) | (block << 4), ...text]);
  const crc = ~crc16xmodem(body) & 0xffff;
  return [...body, crc >> 8, crc & 0xff];
};

/**
 * The packs of one type: `strings` (album first, from `firstTrack`) as one null-terminated stream cut into
 * 12-byte packs. Each pack carries the track its first byte belongs to, as on a real disc.
 */
const textPacks = (
  type: number,
  strings: number[][],
  { firstTrack = 0, block = 0, isDoubleByte = false, sequence = { next: 0 } } = {},
): number[][] => {
  const terminator = isDoubleByte ? [0, 0] : [0];
  const trackOfByte = strings.flatMap((bytes, index) => [...bytes, ...terminator].map(() => firstTrack + index));
  const stream = strings.flatMap((bytes) => [...bytes, ...terminator]);
  const packCount = Math.ceil(stream.length / 12);
  return Array.from({ length: packCount }, (_, index) => {
    const text = Array.from({ length: 12 }, (_, offset) => stream[index * 12 + offset] ?? 0);
    const track = trackOfByte[index * 12];
    return pack({ type, track, sequence: sequence.next++, block, isDoubleByte, text });
  });
};

const latin1 = (text: string): number[] => Array.from(text, (character) => character.charCodeAt(0));

/** Size info for `block`: character code and the language code of each of the 8 blocks. */
const sizeInfoPacks = (block: number, characterCode: number, languages: number[]): number[][] => {
  const data = Array.from({ length: 36 }, () => 0);
  data[0] = characterCode;
  languages.forEach((language, index) => (data[28 + index] = language));
  return [0, 1, 2].map((sequence) =>
    pack({ type: 0x8f, track: sequence, sequence: 200 + sequence, block, text: data.slice(sequence * 12, sequence * 12 + 12) }),
  );
};

/** A full reply: header (length not counting its own 2 bytes, 2 reserved), then the packs. */
const reply = (packs: number[][]): Uint8Array => {
  const body = packs.flat();
  const length = body.length + 2;
  return new Uint8Array([length >> 8, length & 0xff, 0, 0, ...body]);
};

// ---- Tests ----

describe("parseCdText", () => {
  it("reads album and track text that runs across packs", () => {
    const sequence = { next: 0 };
    const { cdText } = parseCdText(
      reply([
        ...textPacks(0x80, ["A Very Long Album Title", "Opening", "Second Song", "Finale"].map(latin1), { sequence }),
        ...textPacks(0x81, ["The Band", "", "", "Guest Singer"].map(latin1), { sequence }),
      ]),
    );

    expect(cdText?.album).toMatchObject({ title: "A Very Long Album Title", performer: "The Band" });
    expect(cdText?.tracks.get(1)).toMatchObject({ title: "Opening", performer: "" });
    expect(cdText?.tracks.get(2)?.title).toBe("Second Song");
    expect(cdText?.tracks.get(3)).toMatchObject({ title: "Finale", performer: "Guest Singer" });
  });

  it("decodes Latin-1 and repeats the previous track for a lone tab", () => {
    const { cdText } = parseCdText(
      reply([...textPacks(0x81, ["Björk", "Sigur Rós", "\t", "Other"].map(latin1)), ...sizeInfoPacks(0, 0x00, [0x09])]),
    );
    expect(cdText?.album.performer).toBe("Björk");
    expect(cdText?.tracks.get(1)?.performer).toBe("Sigur Rós");
    expect(cdText?.tracks.get(2)?.performer).toBe("Sigur Rós");
    expect(cdText?.tracks.get(3)?.performer).toBe("Other");
  });

  it("skips packs with a wrong CRC and keeps ones whose CRC was zeroed", () => {
    const [titlePack] = textPacks(0x80, [latin1("Album"), latin1("One")]);
    const corrupt = [...titlePack];
    corrupt[17] ^= 0xff;
    const zeroed = [...titlePack.slice(0, 16), 0, 0];

    expect(parseCdText(reply([corrupt])).cdText).toBeNull();
    expect(parseCdText(reply([corrupt])).summary).toMatchObject({ packCount: 1, badCrcCount: 1 });
    expect(parseCdText(reply([zeroed])).cdText?.album.title).toBe("Album");
  });

  it("prefers the English block when there are several", () => {
    const languages = [0x08, 0x09];
    const { cdText, summary } = parseCdText(
      reply([
        ...textPacks(0x80, [latin1("Album auf Deutsch")], { block: 0 }),
        ...textPacks(0x80, [latin1("Album in English")], { block: 1 }),
        ...sizeInfoPacks(0, 0x00, languages),
        ...sizeInfoPacks(1, 0x00, languages),
      ]),
    );
    expect(cdText?.album.title).toBe("Album in English");
    expect(summary).toMatchObject({ blocks: [0, 1], block: 1 });
  });

  it("decodes double-byte Shift-JIS text", () => {
    // 日本 in Shift-JIS.
    const { cdText } = parseCdText(
      reply([
        ...textPacks(0x80, [[0x93, 0xfa, 0x96, 0x7b], [0x93, 0xfa]], { isDoubleByte: true }),
        ...sizeInfoPacks(0, 0x80, [0x69]),
      ]),
    );
    expect(cdText?.album.title).toBe("日本");
    expect(cdText?.tracks.get(1)?.title).toBe("日");
  });

  it("reads the UPC and ISRCs", () => {
    const { cdText } = parseCdText(reply(textPacks(0x8e, ["0123456789012", "USABC9900001"].map(latin1))));
    expect(cdText?.album.code).toBe("0123456789012");
    expect(cdText?.tracks.get(1)?.code).toBe("USABC9900001");
  });

  it("ignores bytes past the length in the header", () => {
    const full = reply(textPacks(0x80, [latin1("Album")]));
    const padded = new Uint8Array([...full, ...pack({ type: 0x80, track: 0, sequence: 9, text: latin1("Not this one") })]);
    expect(parseCdText(padded).summary.packCount).toBe(1);
  });

  it("reads a real burnt disc: a title split across packs, empty track strings, size info with real CRCs", () => {
    // Captured from a drive on macOS: 20 tracks, an album title only.
    const realReply =
      "006e000080000000494c4d43202d20414d46414963118000010c4900000000000000000000004785800b0200000000000000000000000000c52c" +
      "8f0003000001140003000000000000002aa88f0104000000000000000003050000008f5a8f0205000000000000000000000000004589";
    const { cdText, summary } = parseCdText(Uint8Array.fromHex(realReply));

    expect(summary).toEqual({ packCount: 6, badCrcCount: 0, blocks: [0], block: 0, characterCode: 0 });
    expect(cdText?.album.title).toBe("ILMC - AMFAII");
    expect(cdText?.album.performer).toBe("");
    expect(cdText?.tracks.size).toBe(0);
  });

  it("is null for an empty or text-less reply", () => {
    expect(parseCdText(new Uint8Array()).cdText).toBeNull();
    expect(parseCdText(reply([])).cdText).toBeNull();
    expect(parseCdText(reply(sizeInfoPacks(0, 0x00, [0x09]))).cdText).toBeNull();
  });
});
