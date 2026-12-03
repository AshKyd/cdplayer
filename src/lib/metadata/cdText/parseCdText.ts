/**
 * Parses the CD-Text the drive returns for READ TOC format 5 (`get_cd_text`). See `devdocs/cd-text.md`.
 *
 * The reply is a 4-byte header, then 18-byte packs:
 *
 * - byte 0: pack type (0x80 title, 0x81 performer, ..., 0x8F size info)
 * - byte 1: track number of the first character in this pack (0 is the album); bit 7 marks an extension pack
 * - byte 2: sequence number
 * - byte 3: bit 7 double-byte text, bits 4-6 block (language) number, bits 0-3 character position
 * - bytes 4-15: text
 * - bytes 16-17: CRC-16 of bytes 0-15 (the XMODEM variant: polynomial 0x1021, start 0), inverted
 *
 * The text of one pack type within one block is one stream of null-terminated strings, carried on from pack to
 * pack: the album's first, then track 1's, and so on. A string that is only a tab means "same as the track
 * before". A disc can hold up to 8 blocks, one per language.
 */

import crc16xmodem from "crc/calculators/crc16xmodem";

/** The text fields CD-Text has for the album and for each track. Empty when the disc doesn't have one. */
export interface CdTextFields {
  title: string;
  performer: string;
  songwriter: string;
  composer: string;
  arranger: string;
  message: string;
  /** The album's UPC/EAN, or the track's ISRC. */
  code: string;
}

export interface CdText {
  album: CdTextFields;
  /** By track number. Tracks with no text at all are left out. */
  tracks: Map<number, CdTextFields>;
}

/** The parts of a reply that decide what text there is, for the debug log. */
export interface CdTextSummary {
  packCount: number;
  /** Packs whose CRC didn't match, which are skipped. */
  badCrcCount: number;
  /** The blocks present and the one read. */
  blocks: number[];
  block: number | null;
  /** The character set the size info gives, or `null` without size info. */
  characterCode: number | null;
}

const HEADER_BYTES = 4;
const PACK_BYTES = 18;
const TEXT_BYTES = 12;

/** Pack types that hold text, and the field each one fills. */
const FIELD_BY_PACK_TYPE: Record<number, keyof CdTextFields> = {
  0x80: "title",
  0x81: "performer",
  0x82: "songwriter",
  0x83: "composer",
  0x84: "arranger",
  0x85: "message",
  0x8e: "code",
};

const SIZE_INFO_PACK_TYPE = 0x8f;

/** Language code (in the size info) for English, the block preferred when a disc has several. */
const ENGLISH = 0x09;

/** `TextDecoder` labels for the size info's character codes. Anything else is read as Latin-1. */
const ENCODING_BY_CHARACTER_CODE: Record<number, string> = {
  0x00: "latin1",
  0x01: "ascii",
  0x80: "shift_jis",
  0x81: "euc-kr",
  0x82: "gbk",
};

interface Pack {
  type: number;
  track: number;
  sequence: number;
  isDoubleByte: boolean;
  block: number;
  text: Uint8Array;
}

const emptyFields = (): CdTextFields => ({
  title: "",
  performer: "",
  songwriter: "",
  composer: "",
  arranger: "",
  message: "",
  code: "",
});

// ---- Bytes ----

/** The big-endian 16-bit number at `offset`. */
const readUint16 = (bytes: Uint8Array, offset: number): number =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset);

/** The text of several packs, joined in order. */
const joinText = (packs: Pack[]): Uint8Array => new Uint8Array(packs.flatMap(({ text }) => [...text]));

// ---- Packs ----

/**
 * Whether a pack's CRC is right. A CRC of zero is accepted: some drives and OS drivers zero it rather than pass
 * it through, and the rest of the pack is still good.
 */
const hasGoodCrc = (pack: Uint8Array): boolean => {
  const stored = readUint16(pack, 16);
  return stored === 0 || stored === (~crc16xmodem(pack.subarray(0, 16)) & 0xffff);
};

const parsePack = (bytes: Uint8Array): Pack => ({
  type: bytes[0],
  track: bytes[1],
  sequence: bytes[2],
  isDoubleByte: (bytes[3] & 0x80) !== 0,
  block: (bytes[3] >> 4) & 0x07,
  text: bytes.subarray(4, 4 + TEXT_BYTES),
});

/** Every pack in the reply, split into those with a good CRC and a count of the rest. */
const readPacks = (reply: Uint8Array): { packs: Pack[]; badCrcCount: number } => {
  // The header's length counts the bytes after its own 2, and may be shorter than the buffer.
  const declaredLength = reply.length >= 2 ? readUint16(reply, 0) + 2 : 0;
  const end = Math.min(reply.length, declaredLength);
  const packCount = Math.max(0, Math.floor((end - HEADER_BYTES) / PACK_BYTES));
  const raw = Array.from({ length: packCount }, (_, index) =>
    reply.subarray(HEADER_BYTES + index * PACK_BYTES, HEADER_BYTES + (index + 1) * PACK_BYTES),
  );
  const good = raw.filter(hasGoodCrc);
  return { packs: good.map(parsePack), badCrcCount: raw.length - good.length };
};

// ---- Size info ----

/** The size info of one block: 3 packs whose text, joined, gives the character code (byte 0) and languages (28-35). */
const readSizeInfo = (packs: Pack[], block: number): { characterCode: number; languages: Uint8Array } | null => {
  const sizePacks = packs
    .filter(({ type, block: packBlock }) => type === SIZE_INFO_PACK_TYPE && packBlock === block)
    .sort((a, b) => a.sequence - b.sequence);
  if (sizePacks.length === 0) return null;
  const data = joinText(sizePacks);
  return { characterCode: data[0], languages: data.subarray(28, 36) };
};

/** The English block if the size info names one, else the lowest block that has text. */
const pickBlock = (packs: Pack[], blocks: number[]): number | null => {
  const languages = readSizeInfo(packs, blocks[0] ?? 0)?.languages;
  const english = blocks.find((block) => languages?.[block] === ENGLISH);
  return english ?? blocks[0] ?? null;
};

// ---- Text ----

/**
 * Splits one pack type's text stream into its strings, starting at `firstTrack`. A string of a tab alone repeats
 * the previous track's. Trailing padding after the last terminator is dropped.
 */
const splitStrings = (
  stream: Uint8Array,
  { firstTrack, isDoubleByte, decoder }: { firstTrack: number; isDoubleByte: boolean; decoder: TextDecoder },
): Map<number, string> => {
  const step = isDoubleByte ? 2 : 1;
  const isAt = (index: number, byte: number) => stream[index] === byte && (!isDoubleByte || stream[index + 1] === byte);

  // Each string runs from just after the previous terminator to its own. An unterminated tail is padding.
  const terminators = Array.from({ length: Math.floor(stream.length / step) }, (_, unit) => unit * step).filter(
    (index) => isAt(index, 0),
  );
  const ranges = terminators.map((end, index) => [index === 0 ? 0 : terminators[index - 1] + step, end]);

  return ranges.reduce((strings, [start, end], index) => {
    const bytes = stream.subarray(start, end);
    const isRepeat = bytes.length === step && isAt(start, 0x09);
    const text = isRepeat ? (strings.get(firstTrack + index - 1) ?? "") : decoder.decode(bytes).trim();
    return strings.set(firstTrack + index, text);
  }, new Map<number, string>());
};

/**
 * The album's and each track's CD-Text from a `get_cd_text` reply, or `null` if it holds no text. `summary`
 * describes what was found, for the debug log.
 */
export const parseCdText = (reply: Uint8Array): { cdText: CdText | null; summary: CdTextSummary } => {
  const { packs, badCrcCount } = readPacks(reply);
  // Extension packs (track byte bit 7) carry nothing this reads.
  const textPacks = packs.filter(({ type, track }) => type in FIELD_BY_PACK_TYPE && (track & 0x80) === 0);
  const blocks = [...new Set(textPacks.map(({ block }) => block))].sort((a, b) => a - b);
  const block = pickBlock(packs, blocks);
  const characterCode = block === null ? null : (readSizeInfo(packs, block)?.characterCode ?? null);
  const summary = { packCount: packs.length + badCrcCount, badCrcCount, blocks, block, characterCode };
  if (block === null) return { cdText: null, summary };

  const blockPacks = textPacks.filter((pack) => pack.block === block).sort((a, b) => a.sequence - b.sequence);
  const isDoubleByte = blockPacks.some((pack) => pack.isDoubleByte);
  // Without size info, double-byte text is most likely Japanese.
  const encoding = ENCODING_BY_CHARACTER_CODE[characterCode ?? (isDoubleByte ? 0x80 : 0x00)] ?? "latin1";
  const decoder = new TextDecoder(encoding);

  const album = emptyFields();
  const tracks = new Map<number, CdTextFields>();
  Object.entries(FIELD_BY_PACK_TYPE).forEach(([packType, field]) => {
    const ofType = blockPacks.filter(({ type }) => type === Number(packType));
    if (ofType.length === 0) return;
    splitStrings(joinText(ofType), { firstTrack: ofType[0].track, isDoubleByte, decoder }).forEach((text, track) => {
      if (!text) return;
      if (track === 0) {
        album[field] = text;
        return;
      }
      tracks.set(track, { ...(tracks.get(track) ?? emptyFields()), [field]: text });
    });
  });

  const hasText = Object.values(album).some(Boolean) || tracks.size > 0;
  return { cdText: hasText ? { album, tracks } : null, summary };
};
