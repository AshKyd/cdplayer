import { describe, expect, it } from "vitest";
import { canEject } from "./canEject";

const cd = { mode: "cd", fileStatus: "idle", currentFilePath: null, playlistPaths: [], loadedMountPath: null } as const;
const files = {
  mode: "files",
  cdStatus: "noDisc",
  currentFilePath: null,
  playlistPaths: ["/Volumes/MP3 CD/01.mp3", "/Volumes/MP3 CD/02.mp3"],
  loadedMountPath: "/Volumes/MP3 CD",
} as const;

describe("canEject", () => {
  it("offers eject for an audio CD that is paused or stopped", () => {
    expect(canEject({ ...cd, cdStatus: "paused" })).toBe(true);
    expect(canEject({ ...cd, cdStatus: "ready" })).toBe(true);
  });

  it("doesn't offer eject for an audio CD while playing or with no disc", () => {
    expect(canEject({ ...cd, cdStatus: "playing" })).toBe(false);
    expect(canEject({ ...cd, cdStatus: "loading" })).toBe(false);
    expect(canEject({ ...cd, cdStatus: "noDisc" })).toBe(false);
    expect(canEject({ ...cd, cdStatus: "loadingMetadata" })).toBe(false);
  });

  it("offers eject for disc files that are paused", () => {
    expect(canEject({ ...files, fileStatus: "paused", currentFilePath: "/Volumes/MP3 CD/02.mp3" })).toBe(true);
  });

  it("offers eject for disc files once the playlist has ended", () => {
    expect(canEject({ ...files, fileStatus: "idle" })).toBe(true);
  });

  it("doesn't offer eject while disc files play", () => {
    expect(canEject({ ...files, fileStatus: "playing", currentFilePath: "/Volumes/MP3 CD/01.mp3" })).toBe(false);
  });

  it("doesn't offer eject for dropped files that aren't on the loaded disc", () => {
    const dropped = { ...files, playlistPaths: ["/Users/me/Music/a.flac"] };
    expect(canEject({ ...dropped, fileStatus: "paused", currentFilePath: "/Users/me/Music/a.flac" })).toBe(false);
    expect(canEject({ ...dropped, fileStatus: "idle" })).toBe(false);
    expect(canEject({ ...files, fileStatus: "idle", loadedMountPath: null })).toBe(false);
  });
});
