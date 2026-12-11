import { describe, expect, it } from "vitest";
import { NowPlayingStore, type NowPlayingFeed, type NowPlayingSource } from "./nowPlaying.svelte";

const feed = (source: NowPlayingSource, title: string): NowPlayingFeed => ({
  source,
  readTrack: () => ({ key: title, title, artist: "Band", album: "", year: "", coverUrl: null, trackNumber: 1, isIdentified: true }),
  readPlayback: () => ({ status: "playing", positionSeconds: 5, durationSeconds: 100, canNext: false }),
});

describe("NowPlayingStore", () => {
  it("is empty until a player sets it", () => {
    const store = new NowPlayingStore();
    expect(store.track).toBeNull();
    expect(store.playback.status).toBe("noDisc");
  });

  it("shows whichever player set it last", () => {
    const store = new NowPlayingStore();
    store.set(feed("cd", "Disc song"));
    store.set(feed("files", "File song"));
    expect(store.track?.title).toBe("File song");
  });

  it("only clears for the player that is showing", () => {
    const store = new NowPlayingStore();
    store.set(feed("files", "File song"));
    store.clear("cd");
    expect(store.track?.title).toBe("File song");
    store.clear("files");
    expect(store.track).toBeNull();
  });
});
