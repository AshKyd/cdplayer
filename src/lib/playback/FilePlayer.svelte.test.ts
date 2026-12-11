import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TimeoutError } from "$lib/async/withTimeout";
import type { FileDecoder } from "$lib/files/FileDecoder";
import type { FileTag } from "$lib/files/fileMetadata";
import type { Problem } from "$lib/notifications/notifications.svelte";
import { FakeAudioContext } from "./FakeAudioContext.testing";
import { DAMAGED_FILE_KEY, FILE_ERROR_KEY, FilePlayer, type FileReadRate } from "./FilePlayer.svelte";
import { memoryDiscMetadataStore } from "$lib/files/discMetadataCache";
import { NowPlayingStore } from "$lib/nowPlaying/nowPlaying.svelte";
import { memoryResumeStore } from "./resumePoint";
import { WebAudioHandler } from "./WebAudioHandler";

const PIECE_SECONDS = 2;
const PIECES_PER_FILE = 2;

const file = (name: string) => `/music/${name}`;

/** Bytes per second of every fake file: a 320 kbps MP3. */
const FILE_BYTES_PER_SECOND = 40_000;

/** A stand-in for a decoded stereo `AudioBuffer` of silence. */
const silentBuffer = (seconds: number) => {
  const length = seconds * 44100;
  return { length, sampleRate: 44100, numberOfChannels: 2, getChannelData: () => new Float32Array(length) } as unknown as AudioBuffer;
};

/** A decoder that hands out `PIECES_PER_FILE` pieces of silence. */
const fakeDecoder = (pieces: number): FileDecoder & { closed: boolean; seekedTo: number | null } => {
  let remaining = pieces;
  const decoder = {
    durationSeconds: PIECE_SECONDS * pieces,
    sizeBytes: PIECE_SECONDS * pieces * FILE_BYTES_PER_SECOND,
    closed: false,
    seekedTo: null as number | null,
    read: async () => (remaining-- > 0 ? silentBuffer(PIECE_SECONDS) : null),
    seek: (seconds: number) => {
      decoder.seekedTo = seconds;
    },
    close: () => {
      decoder.closed = true;
    },
  };
  return decoder;
};

const setup = ({
  brokenNames = [] as string[],
  onBeforePlay = () => {},
  piecesPerFile = PIECES_PER_FILE,
  tagsByName = {} as Record<string, FileTag[]>,
  resumeStore = memoryResumeStore(),
  metadataStore = memoryDiscMetadataStore(),
  /** Files whose tag read never answers, like a file on a stuck disc. */
  stuckTagNames = [] as string[],
  /** Files whose first decoder times out on its second read, like a slow disc. */
  slowReadNames = [] as string[],
  nowPlaying = new NowPlayingStore(),
} = {}) => {
  const problems: Problem[] = [];
  const readRates: FileReadRate[] = [];
  /** File names whose tags were read off the "disc". */
  const tagsRead: string[] = [];
  const context = new FakeAudioContext();
  const handler = new WebAudioHandler({ createContext: () => context as unknown as AudioContext });
  const decoders: ReturnType<typeof fakeDecoder>[] = [];
  const opened: string[] = [];
  const player = new FilePlayer({
    handler,
    prebufferSeconds: 0,
    // Shorter than the real lead, so the lead tests need fewer fake pieces.
    leadSeconds: 15,
    onBeforePlay,
    onProblem: (problem) => problems.push(problem),
    onReadRate: (rate) => readRates.push(rate),
    resumeStore,
    metadataStore,
    nowPlaying,
    readTags: async (path) => {
      const name = path.split("/").at(-1) ?? path;
      tagsRead.push(name);
      if (stuckTagNames.includes(name)) return new Promise<FileTag[]>(() => {});
      return tagsByName[name] ?? [];
    },
    openDecoder: async (path) => {
      const name = path.split("/").at(-1) ?? path;
      opened.push(name);
      if (brokenNames.includes(name)) throw new Error("can't be decoded here");
      const decoder = fakeDecoder(piecesPerFile);
      if (slowReadNames.includes(name) && opened.filter((openedName) => openedName === name).length === 1) {
        const { read } = decoder;
        let reads = 0;
        decoder.read = () => (++reads === 2 ? Promise.reject(new TimeoutError("reading the file took too long")) : read());
      }
      decoders.push(decoder);
      return decoder;
    },
  });
  const flush = async () => {
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { context, handler, player, decoders, opened, problems, readRates, flush, resumeStore, metadataStore, tagsRead, nowPlaying };
};

describe("FilePlayer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => setTimeout(callback, 16));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe("now playing store", () => {
    const tagsByName = {
      "a.mp3": [
        { key: "TIT2", value: "Intro", standard: "TrackTitle" },
        { key: "TPE1", value: "Band", standard: "Artist" },
        { key: "TALB", value: "Record", standard: "Album" },
      ],
      "b.mp3": [{ key: "TPE1", value: "Band", standard: "Artist" }],
    };

    it("shows a loaded disc, keyed by path, and only identifies files with title and artist tags", async () => {
      const { player, flush, nowPlaying } = setup({ tagsByName });
      player.loadDisc({ paths: [file("a.mp3"), file("b.mp3")], discKey: "disc", autoplay: true });
      await flush();

      expect(nowPlaying.track).toMatchObject({ key: "/music/a.mp3", title: "Intro", artist: "Band", album: "Record", isIdentified: true });
      expect(nowPlaying.playback).toMatchObject({ status: "playing", canNext: true });

      await player.next();
      // No title tag: titled by the file name, so not identified.
      expect(nowPlaying.track).toMatchObject({ key: "/music/b.mp3", title: "b", isIdentified: false });
      player.destroy();
    });

    it("clears the store when the files go away", async () => {
      const { player, flush, nowPlaying } = setup();
      player.loadDisc({ paths: [file("a.mp3")], discKey: "disc", autoplay: false });
      await flush();
      expect(nowPlaying.playback.status).toBe("ready");

      player.clear();
      expect(nowPlaying.playback.status).toBe("noDisc");
    });
  });

  describe("loadDisc and resuming", () => {
    const discPaths = [file("a.mp3"), file("b.mp3"), file("c.mp3")];
    const savedOnB = { kind: "files", discKey: "disc", index: 1, positionSeconds: 3 } as const;

    it("lists a new disc's files and waits, or plays from the top with autoplay", async () => {
      const waiting = setup();
      waiting.player.loadDisc({ paths: discPaths, discKey: "disc", autoplay: false });
      await waiting.flush();
      expect(waiting.player.status).toBe("idle");
      expect(waiting.player.tracks).toHaveLength(3);
      expect(waiting.opened).toEqual([]);

      const autoplaying = setup();
      autoplaying.player.loadDisc({ paths: discPaths, discKey: "disc", autoplay: true });
      await autoplaying.flush();
      expect(autoplaying.player.status).toBe("playing");
      expect(autoplaying.player.currentIndex).toBe(0);
      autoplaying.player.destroy();
    });

    it("carries on, paused, from the saved file and position on the same disc", async () => {
      const resumeStore = memoryResumeStore();
      resumeStore.save(savedOnB);
      const { player, opened, decoders, flush } = setup({ resumeStore });

      player.loadDisc({ paths: discPaths, discKey: "disc", autoplay: false });
      await flush();

      expect(player.status).toBe("paused");
      expect(player.currentIndex).toBe(1);
      expect(player.positionSeconds).toBe(3);
      expect(opened).toEqual(["b.mp3"]);
      expect(decoders[0].seekedTo).toBe(3);
      player.destroy();
    });

    it("plays straight away from the saved point with autoplay", async () => {
      const resumeStore = memoryResumeStore();
      resumeStore.save(savedOnB);
      const { player, flush } = setup({ resumeStore });

      player.loadDisc({ paths: discPaths, discKey: "disc", autoplay: true });
      await flush();

      expect(player.status).toBe("playing");
      expect(player.currentIndex).toBe(1);
      player.destroy();
    });

    it("starts a different disc from the top and forgets the old point", async () => {
      const resumeStore = memoryResumeStore();
      resumeStore.save(savedOnB);
      const { player, flush } = setup({ resumeStore });

      player.loadDisc({ paths: discPaths, discKey: "another disc", autoplay: false });
      await flush();

      expect(player.status).toBe("idle");
      expect(resumeStore.load()).toBeNull();
    });

    it("saves on pause, and keeps the point when the disc's files are cleared on eject", async () => {
      const { player, flush, resumeStore } = setup();
      player.loadDisc({ paths: discPaths, discKey: "disc", autoplay: false });
      await player.playFrom(player.tracks[2]);
      await flush();

      await player.pause();
      player.clear();

      expect(resumeStore.load()).toEqual({ kind: "files", discKey: "disc", index: 2, positionSeconds: 0 });
    });

    it("forgets the point when the user stops", async () => {
      const resumeStore = memoryResumeStore();
      resumeStore.save(savedOnB);
      const { player, flush } = setup({ resumeStore });
      player.loadDisc({ paths: discPaths, discKey: "disc", autoplay: true });
      await flush();

      player.stop();

      expect(resumeStore.load()).toBeNull();
    });

    it("forgets the point when the last file plays out", async () => {
      const { player, context, flush, resumeStore } = setup();
      player.loadDisc({ paths: discPaths, discKey: "disc", autoplay: false });
      await player.playFrom(player.tracks[2]);
      await flush();

      context.sources.forEach((source) => source.finish());

      expect(player.status).toBe("idle");
      expect(resumeStore.load()).toBeNull();
    });

    it("keeps the point when the audio runs out because the later files can't be read", async () => {
      const { player, context, flush, resumeStore } = setup({ brokenNames: ["b.mp3", "c.mp3"] });
      player.loadDisc({ paths: discPaths, discKey: "disc", autoplay: true });
      await flush();

      context.sources.forEach((source) => source.finish());

      expect(player.status).toBe("idle");
      expect(resumeStore.load()).toMatchObject({ kind: "files", index: 0 });
    });

    it("saves nothing for dropped files, and leaves a disc's point alone", async () => {
      const resumeStore = memoryResumeStore();
      resumeStore.save(savedOnB);
      const { player, flush } = setup({ resumeStore });

      player.enqueue([file("dropped.mp3")]);
      await flush();
      await player.pause();
      player.stop();

      expect(resumeStore.load()).toEqual(savedOnB);
    });
  });

  describe("metadata cache", () => {
    const discPaths = [file("a.mp3"), file("b.mp3")];
    const tagsByName = { "a.mp3": [{ key: "TIT2", value: "Intro", standard: "TrackTitle" }] };

    it("reads a new disc's tags and caches them", async () => {
      const { player, flush, metadataStore, tagsRead } = setup({ tagsByName });

      player.loadDisc({ paths: discPaths, discKey: "disc", autoplay: false });
      await flush();

      expect(tagsRead).toEqual(["a.mp3", "b.mp3"]);
      expect(player.tracks.map(({ title }) => title)).toEqual(["Intro", "b"]);
      expect(metadataStore.saved).toEqual({
        discKey: "disc",
        files: [
          { tags: tagsByName["a.mp3"], durationSeconds: 0 },
          { tags: [], durationSeconds: 0 },
        ],
      });
    });

    it("fills the same disc from the cache next time, without reading the files", async () => {
      const metadataStore = memoryDiscMetadataStore();
      await metadataStore.save("disc", [
        { tags: tagsByName["a.mp3"], durationSeconds: 180 },
        { tags: [], durationSeconds: 90 },
      ]);
      const { player, flush, tagsRead } = setup({ tagsByName: {}, metadataStore });

      player.loadDisc({ paths: discPaths, discKey: "disc", autoplay: false });
      await flush();

      expect(tagsRead).toEqual([]);
      expect(player.tracks.map(({ title, durationSeconds }) => [title, durationSeconds])).toEqual([
        ["Intro", 180],
        ["b", 90],
      ]);
    });

    it("reads another disc's tags and replaces the cached disc", async () => {
      const metadataStore = memoryDiscMetadataStore();
      await metadataStore.save("old disc", [{ tags: [], durationSeconds: 10 }]);
      const { player, flush, tagsRead } = setup({ tagsByName, metadataStore });

      player.loadDisc({ paths: discPaths, discKey: "disc", autoplay: false });
      await flush();

      expect(tagsRead).toEqual(["a.mp3", "b.mp3"]);
      expect(metadataStore.saved?.discKey).toBe("disc");
    });

    it("caches lengths as files are opened", async () => {
      const { player, flush, metadataStore } = setup({ tagsByName });
      player.loadDisc({ paths: discPaths, discKey: "disc", autoplay: true });
      await flush();

      expect(metadataStore.saved?.files.map(({ durationSeconds }) => durationSeconds)).toEqual([
        PIECE_SECONDS * PIECES_PER_FILE,
        PIECE_SECONDS * PIECES_PER_FILE,
      ]);
      player.destroy();
    });

    it("keeps the cache when the disc is stopped and ejected", async () => {
      const { player, flush, metadataStore } = setup({ tagsByName });
      player.loadDisc({ paths: discPaths, discKey: "disc", autoplay: true });
      await flush();

      player.stop();
      player.clear();

      expect(metadataStore.saved?.discKey).toBe("disc");
    });

    it("never caches dropped files", async () => {
      const { player, flush, metadataStore } = setup({ tagsByName });

      player.enqueue(discPaths);
      await flush();
      player.destroy();

      expect(metadataStore.saved).toBeNull();
    });
  });

  describe("enqueue", () => {
    it("starts playing the first file when idle", async () => {
      const { player, flush } = setup();

      player.enqueue([file("a.mp3"), file("b.mp3")]);
      await flush();

      expect(player.status).toBe("playing");
      expect(player.tracks.map(({ title }) => title)).toEqual(["a", "b"]);
      expect(player.currentIndex).toBe(0);
      expect(player.durationSeconds).toBe(PIECE_SECONDS * PIECES_PER_FILE);
      player.destroy();
    });

    it("adds to the playlist while playing, and decodes the new file into the same stream", async () => {
      const { player, context, flush } = setup();
      player.enqueue([file("a.mp3")]);
      await flush();

      player.enqueue([file("b.mp3")]);
      await flush();

      expect(player.tracks).toHaveLength(2);
      expect(player.currentIndex).toBe(0);
      expect(context.sources).toHaveLength(PIECES_PER_FILE * 2);
      player.destroy();
    });

    it("only lists the files when told not to play", async () => {
      const { player, opened, flush } = setup();

      player.enqueue([file("a.mp3")], { play: false });
      await flush();

      expect(player.tracks).toHaveLength(1);
      expect(player.status).toBe("idle");
      expect(opened).toEqual([]);
    });

    it("replaces file names with the title and artist tags once they are read", async () => {
      const { player, flush } = setup({
        tagsByName: { "a.mp3": [{ key: "TIT2", value: "Intro", standard: "TrackTitle" }, { key: "TPE1", value: "Band", standard: "Artist" }] },
      });

      player.enqueue([file("a.mp3"), file("b.mp3")], { play: false });
      await flush();

      expect(player.tracks.map(({ title }) => title)).toEqual(["Intro", "b"]);
      expect(player.tracks[0].artist).toBe("Band");
    });

    it("moves on to the next file's tags when one file's never come", async () => {
      const { player, flush } = setup({
        stuckTagNames: ["a.mp3"],
        tagsByName: { "b.mp3": [{ key: "TIT2", value: "Second", standard: "TrackTitle" }] },
      });

      player.enqueue([file("a.mp3"), file("b.mp3")], { play: false });
      await vi.advanceTimersByTimeAsync(10_000);
      await flush();

      expect(player.tracks.map(({ title }) => title)).toEqual(["a", "Second"]);
    });

    it("stays paused and interrupted when the audio output won't start", async () => {
      const { player, context, flush } = setup();
      player.enqueue([file("a.mp3")]);
      await flush();
      await player.pause();

      context.resumeHangs = true;
      const resuming = player.resume();
      await vi.advanceTimersByTimeAsync(3000);
      await resuming;

      expect(player.status).toBe("paused");
      expect(player.interrupted).toBe(true);
      player.stop();
    });

    it("drops tags that arrive after the playlist was cleared", async () => {
      const { player, flush } = setup({ tagsByName: { "a.mp3": [{ key: "TIT2", value: "Intro", standard: "TrackTitle" }] } });

      player.enqueue([file("a.mp3")], { play: false });
      player.clear();
      await flush();

      expect(player.tracks).toEqual([]);
    });

    it("ignores an empty drop", () => {
      const { player } = setup();

      player.enqueue([]);

      expect(player.status).toBe("idle");
    });
  });

  describe("decoding ahead", () => {
    it("opens the next file while the first is still playing, so there is no gap", async () => {
      const { player, opened, flush, decoders } = setup();

      player.enqueue([file("a.mp3"), file("b.mp3")]);
      await flush();

      expect(opened).toEqual(["a.mp3", "b.mp3"]);
      expect(decoders.every(({ closed }) => closed)).toBe(true);
      player.destroy();
    });

    it("skips a file that can't be decoded and reports it", async () => {
      const { player, context, problems, flush } = setup({ brokenNames: ["bad.mp3"] });

      player.enqueue([file("bad.mp3"), file("good.mp3")]);
      await flush();

      expect(problems).toEqual([
        { variant: "error", title: "Couldn't play bad", message: "can't be decoded here", key: FILE_ERROR_KEY },
      ]);
      expect(player.status).toBe("playing");
      expect(context.sources).toHaveLength(PIECES_PER_FILE);
      player.destroy();
    });

    it("pauses on a read that takes too long, then carries on from there on Play", async () => {
      const { player, opened, decoders, problems, flush } = setup({ slowReadNames: ["slow.mp3"] });

      player.enqueue([file("slow.mp3"), file("next.mp3")]);
      await flush();

      expect(player.status).toBe("paused");
      expect(player.currentIndex).toBe(0);
      expect(problems).toEqual([
        {
          variant: "warning",
          title: "Paused slow",
          message: "The disc took too long to read. Press Play to try again.",
          key: FILE_ERROR_KEY,
        },
      ]);
      // Not skipped to the next file, and the slow one is closed while paused.
      expect(opened).toEqual(["slow.mp3"]);
      await vi.advanceTimersByTimeAsync(500);
      expect(decoders[0].closed).toBe(true);

      await player.resume();
      await vi.advanceTimersByTimeAsync(500);

      // Reopened after the piece that was read.
      expect(opened.slice(0, 2)).toEqual(["slow.mp3", "slow.mp3"]);
      expect(decoders[1].seekedTo).toBe(PIECE_SECONDS);
      expect(player.status).toBe("playing");
      player.destroy();
    });

    it("warns once per file when part of it was damaged", async () => {
      const { player, decoders, problems, flush } = setup();
      player.enqueue([file("scratched.flac")]);
      await flush();

      decoders[0].onDamagedAudio?.(2);
      decoders[0].onDamagedAudio?.(5);

      expect(problems).toEqual([
        {
          variant: "warning",
          title: "scratched is damaged",
          message: "Some audio couldn't be decoded and was skipped (2 packets so far).",
          key: DAMAGED_FILE_KEY,
        },
      ]);
      player.destroy();
    });

    it("goes idle when no file can be decoded", async () => {
      const { player, problems, flush } = setup({ brokenNames: ["bad.mp3"] });

      player.enqueue([file("bad.mp3")]);
      await flush();

      expect(player.status).toBe("idle");
      expect(problems).toHaveLength(1);
    });
  });

  describe("navigation", () => {
    it("next() jumps to a file that is already buffered", async () => {
      const { player, opened, flush } = setup();
      player.enqueue([file("a.mp3"), file("b.mp3")]);
      await flush();

      await player.next();

      expect(player.currentIndex).toBe(1);
      expect(player.positionSeconds).toBe(0);
      expect(opened).toEqual(["a.mp3", "b.mp3"]);
      player.destroy();
    });

    it("next() on the last file stops", async () => {
      const { player, flush } = setup();
      player.enqueue([file("a.mp3")]);
      await flush();

      await player.next();

      expect(player.status).toBe("idle");
    });

    it("previous() plays the file before when near the start", async () => {
      const { player, flush } = setup();
      player.enqueue([file("a.mp3"), file("b.mp3")]);
      await flush();
      await player.next();

      await player.previous();
      await flush();

      expect(player.currentIndex).toBe(0);
      player.destroy();
    });

    it("seek() inside the buffered audio is instant and leaves the decoder alone", async () => {
      const { player, decoders, flush } = setup();
      player.enqueue([file("a.mp3")]);
      await flush();

      await player.seek(3);

      expect(player.positionSeconds).toBe(3);
      expect(decoders).toHaveLength(1);
      expect(decoders[0].seekedTo).toBeNull();
      player.destroy();
    });

    it("seek() beyond the buffer moves the open decoder instead of reopening the file", async () => {
      // A long file, so the decode loop is still on it, waiting with a full lead.
      const { player, opened, decoders, context, flush } = setup({ piecesPerFile: 100 });
      player.enqueue([file("long.flac")]);
      await flush();
      const sourcesBefore = context.sources.length;

      await player.seek(120);
      await vi.advanceTimersByTimeAsync(300);
      await flush();

      expect(opened).toEqual(["long.flac"]);
      expect(decoders[0].seekedTo).toBe(120);
      expect(decoders[0].closed).toBe(false);
      expect(player.status).toBe("playing");
      expect(player.positionSeconds).toBe(120);
      // The old audio was stopped, and new audio from the seek point was scheduled.
      expect(context.sources.slice(0, sourcesBefore).every(({ stopped }) => stopped)).toBe(true);
      expect(context.sources.length).toBeGreaterThan(sourcesBefore);
      player.destroy();
    });

    it("keeps a pause when seeking in place", async () => {
      const { player, context, flush } = setup({ piecesPerFile: 100 });
      player.enqueue([file("long.flac")]);
      await flush();
      await player.pause();

      await player.seek(120);
      await flush();

      expect(player.status).toBe("paused");
      expect(context.state).toBe("suspended");
      player.destroy();
    });

    it("playFrom() starts at the chosen file", async () => {
      const { player, opened, flush } = setup();
      player.enqueue([file("a.mp3"), file("b.mp3")]);
      await flush();

      await player.playFrom(player.tracks[1]);
      await flush();

      expect(player.currentIndex).toBe(1);
      expect(opened.at(-1)).toBe("b.mp3");
      player.destroy();
    });
  });

  describe("transport", () => {
    it("pauses and resumes", async () => {
      const { player, context, flush } = setup();
      player.enqueue([file("a.mp3")]);
      await flush();

      await player.pause();
      expect(player.status).toBe("paused");
      expect(context.state).toBe("suspended");

      await player.resume();
      expect(player.status).toBe("playing");
      expect(context.state).toBe("running");
      player.destroy();
    });

    it("stop() goes idle but keeps the playlist", async () => {
      const { player, flush } = setup();
      player.enqueue([file("a.mp3")]);
      await flush();

      player.stop();

      expect(player.status).toBe("idle");
      expect(player.currentIndex).toBeNull();
      expect(player.tracks).toHaveLength(1);
    });

    it("clear() empties the playlist", async () => {
      const { player, flush } = setup();
      player.enqueue([file("a.mp3")]);
      await flush();

      player.clear();

      expect(player.tracks).toEqual([]);
      expect(player.status).toBe("idle");
    });

    it("goes idle once the last buffered audio has played out", async () => {
      const { player, context, flush } = setup();
      player.enqueue([file("a.mp3")]);
      await flush();

      context.sources.forEach((source) => source.finish());

      expect(player.status).toBe("idle");
    });

    it("play/pause on an idle playlist plays from the first file", async () => {
      const { player, flush } = setup();
      player.enqueue([file("a.mp3")]);
      await flush();
      player.stop();

      await player.playPause();
      await flush();

      expect(player.status).toBe("playing");
      expect(player.currentIndex).toBe(0);
      player.destroy();
    });
  });

  describe("being kind to a disc", () => {
    it("keeps about 15 s of audio scheduled ahead, topping it up as it plays", async () => {
      const { player, context, flush } = setup({ piecesPerFile: 100 });
      player.enqueue([file("long.flac")]);
      await flush();
      // Pieces are 2 s long, so the lead stops growing at 16 s.
      expect(context.sources).toHaveLength(8);

      context.currentTime += 4;
      await vi.advanceTimersByTimeAsync(300);
      await flush();

      expect(context.sources).toHaveLength(10);
      player.destroy();
    });

    it("closes the file while paused, and reopens it where it left off when more is needed", async () => {
      const { player, context, decoders, opened, flush } = setup({ piecesPerFile: 100 });
      player.enqueue([file("long.flac")]);
      await flush();

      await player.pause();
      await vi.advanceTimersByTimeAsync(300);
      expect(decoders[0].closed).toBe(true);
      expect(opened).toEqual(["long.flac"]);

      // Resuming reads nothing until the lead has shrunk; then the file is reopened at the 16 s already decoded.
      await player.resume();
      context.currentTime += 4;
      await vi.advanceTimersByTimeAsync(300);
      await flush();

      expect(opened).toEqual(["long.flac", "long.flac"]);
      expect(decoders[1].seekedTo).toBe(16);
      expect(player.status).toBe("playing");
      player.destroy();
    });

    it("sends each file's read rate when it is opened, and nothing more on a seek or stop", async () => {
      const { player, readRates, flush } = setup({ piecesPerFile: 100 });
      player.enqueue([file("long.flac")]);
      await flush();

      expect(readRates).toEqual([{ path: file("long.flac"), bytesPerSecond: FILE_BYTES_PER_SECOND }]);

      // A seek inside the open file moves its decoder, so the drive isn't asked to change speed.
      void player.seek(120);
      await vi.advanceTimersByTimeAsync(300);
      await flush();
      player.stop();

      expect(readRates).toHaveLength(1);
    });

    it("moves a reopened file to a seek made while paused", async () => {
      const { player, decoders, flush } = setup({ piecesPerFile: 100 });
      player.enqueue([file("long.flac")]);
      await flush();
      await player.pause();
      await vi.advanceTimersByTimeAsync(300);

      // With the file closed this restarts the run, whose promise only settles once the whole file is decoded.
      void player.seek(120);
      await flush();
      await player.resume();
      await vi.advanceTimersByTimeAsync(600);
      await flush();

      expect(player.status).toBe("playing");
      expect(player.positionSeconds).toBe(120);
      expect(decoders.at(-1)?.seekedTo).toBe(120);
      player.destroy();
    });
  });

  describe("sharing the handler", () => {
    it("tells the other player before it starts", async () => {
      const onBeforePlay = vi.fn();
      const { player, flush } = setup({ onBeforePlay });

      player.enqueue([file("a.mp3")]);
      await flush();

      expect(onBeforePlay).toHaveBeenCalledOnce();
      player.destroy();
    });

    it("release() goes idle without stopping the handler's audio", async () => {
      const { player, context, flush } = setup();
      player.enqueue([file("a.mp3")]);
      await flush();

      player.release();

      expect(player.status).toBe("idle");
      expect(context.sources.some(({ stopped }) => stopped)).toBe(false);
    });
  });
});
