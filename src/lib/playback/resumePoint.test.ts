import { describe, expect, it } from "vitest";
import type { Track } from "$lib/disc/types";
import {
  filesDiscKey,
  localStorageResumeStore,
  resumeFileFor,
  resumeQueueFor,
  type CdResumePoint,
  type FilesResumePoint,
  type ResumeStorage,
} from "./resumePoint";

const audioTrack = (number: number): Track => ({ number, first_sector: 0, last_sector: 49, is_audio: true });
const tracks: Track[] = [audioTrack(1), audioTrack(2), { ...audioTrack(3), is_audio: false }];
const cdPoint: CdResumePoint = { kind: "cd", discKey: "disc-a", queueTrackNumbers: [2, 3], positionSeconds: 12 };
const filesPoint: FilesResumePoint = { kind: "files", discKey: "disc-f", index: 1, positionSeconds: 40 };

const fakeStorage = (): ResumeStorage & { items: Map<string, string> } => {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
};

describe("localStorageResumeStore", () => {
  it.each([cdPoint, filesPoint])("saves, loads and clears a point (%o)", (point) => {
    const store = localStorageResumeStore(fakeStorage());

    store.save(point);
    expect(store.load()).toEqual(point);

    store.clear();
    expect(store.load()).toBeNull();
  });

  it.each([
    "not json",
    "null",
    '{"kind":"cd","discKey":"a"}',
    '{"kind":"cd","discKey":"a","queueTrackNumbers":[],"positionSeconds":1}',
    '{"kind":"files","discKey":"a","index":-1,"positionSeconds":1}',
    '{"discKey":"a","queueTrackNumbers":[1],"positionSeconds":1}',
  ])("reads corrupt or incomplete data as no point (%s)", (saved) => {
    const storage = fakeStorage();
    storage.items.set("cdplayer.resumePoint", saved);

    expect(localStorageResumeStore(storage).load()).toBeNull();
  });
});

describe("resumeQueueFor", () => {
  it("gives the saved queue's audio tracks and position on the same disc", () => {
    const resume = resumeQueueFor({ point: cdPoint, discKey: "disc-a", tracks });

    expect(resume?.queue.map(({ number }) => number)).toEqual([2]);
    expect(resume?.positionSeconds).toBe(12);
  });

  it("gives nothing for a different disc, or an MP3 disc's point", () => {
    expect(resumeQueueFor({ point: cdPoint, discKey: "disc-b", tracks })).toBeNull();
    expect(resumeQueueFor({ point: filesPoint, discKey: "disc-f", tracks })).toBeNull();
  });

  it("gives nothing when the current track isn't an audio track on the disc", () => {
    const onDataTrack = { ...cdPoint, queueTrackNumbers: [3, 1] };

    expect(resumeQueueFor({ point: onDataTrack, discKey: "disc-a", tracks })).toBeNull();
  });
});

describe("filesDiscKey", () => {
  const paths = ["/Volumes/MIX/01 Intro.mp3", "/Volumes/MIX/Disc 2/02 Song.mp3"];

  it("is the same for the disc mounted at another folder", () => {
    const moved = paths.map((path) => path.replace("/Volumes/MIX", "/Volumes/MIX 1"));

    expect(filesDiscKey({ label: "MIX", mountPath: "/Volumes/MIX 1", paths: moved })).toBe(
      filesDiscKey({ label: "MIX", mountPath: "/Volumes/MIX/", paths }),
    );
  });

  it("differs by disc name and by files", () => {
    const key = filesDiscKey({ label: "MIX", mountPath: "/Volumes/MIX", paths });

    expect(filesDiscKey({ label: "OTHER", mountPath: "/Volumes/MIX", paths })).not.toBe(key);
    expect(filesDiscKey({ label: "MIX", mountPath: "/Volumes/MIX", paths: paths.slice(1) })).not.toBe(key);
  });

  it("treats Windows paths like any other", () => {
    expect(filesDiscKey({ label: "MIX", mountPath: "E:\\", paths: ["E:\\01.mp3"] })).toBe(
      filesDiscKey({ label: "MIX", mountPath: "/Volumes/MIX", paths: ["/Volumes/MIX/01.mp3"] }),
    );
  });
});

describe("resumeFileFor", () => {
  it("gives the file and position on the same disc", () => {
    expect(resumeFileFor({ point: filesPoint, discKey: "disc-f", trackCount: 3 })).toEqual({ index: 1, positionSeconds: 40 });
  });

  it("gives nothing for another disc, a CD's point, or a file past the playlist", () => {
    expect(resumeFileFor({ point: filesPoint, discKey: "disc-g", trackCount: 3 })).toBeNull();
    expect(resumeFileFor({ point: cdPoint, discKey: "disc-a", trackCount: 3 })).toBeNull();
    expect(resumeFileFor({ point: filesPoint, discKey: "disc-f", trackCount: 1 })).toBeNull();
  });
});
