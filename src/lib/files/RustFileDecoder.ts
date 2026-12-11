import { invoke } from "@tauri-apps/api/core";
import { TimeoutError, withTimeout } from "$lib/async/withTimeout";
import { createLogger } from "$lib/debugLog/debugLog";
import { customProtocolBaseUrl } from "$lib/disc/cdTrackUrl";
import { LOCAL_FILE_CHUNK_SECONDS } from "$lib/playback/buffering";
import type { FileDecoder } from "./FileDecoder";

/** What Rust decodes to, whatever the file: stereo `f32` at this rate (the Web Audio context's rate). */
const SAMPLE_RATE = 44100;
const BYTES_PER_FRAME = 2 * Float32Array.BYTES_PER_ELEMENT;

/** Response header from the `file-track` protocol: damaged packets Rust skipped in the chunk. */
const DECODE_ERRORS_HEADER = "X-Decode-Errors";

/** Longest chunk the `file-track` protocol serves. Mirrors the cap in `files/protocol.rs`. */
export const MAX_CHUNK_SECONDS = 10;

interface Options {
  /** Calls a Tauri command. Tests pass a fake. */
  invokeCommand?: <T>(command: string, args: Record<string, unknown>) => Promise<T>;
  /** Fetches one chunk by URL. Tests pass a fake. */
  fetchChunk?: (url: string) => Promise<Response>;
  /** Root of the `file-track` protocol, which differs by platform. Defaults to what Tauri reports. */
  baseUrl?: string;
  /** False for files on a disc: Rust turns off the OS's read-ahead, so each read reaches the drive as asked. */
  readAhead?: boolean;
  /** Seconds of audio per read, capped at `MAX_CHUNK_SECONDS`. Larger means fewer, longer drive reads. */
  chunkSeconds?: number;
  /** Longest opening the file may take. A stuck disc otherwise leaves the player loading for good. */
  openTimeoutMs?: number;
  /** Longest one chunk read may take. Past it the read fails with a `TimeoutError`, and the player pauses. */
  chunkTimeoutMs?: number;
}

const log = createLogger("file-decoder");

/** Splits headerless interleaved stereo `f32` bytes into a left and a right channel. */
export const splitStereoChunk = (body: ArrayBuffer): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] => {
  const frames = Math.floor(body.byteLength / BYTES_PER_FRAME);
  const interleaved = new Float32Array(body, 0, frames * 2);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame++) {
    left[frame] = interleaved[frame * 2];
    right[frame] = interleaved[frame * 2 + 1];
  }
  return [left, right];
};

/**
 * Opens an audio file in Rust (`open_audio_file`) and reads it a chunk at a time over the `file-track`
 * protocol. Rust does the decoding, resampling and seeking, so this only copies samples into an `AudioBuffer`.
 */
export const openRustFileDecoder = async (
  path: string,
  {
    invokeCommand = (command, args) => invoke(command, args),
    fetchChunk = (url) => fetch(url),
    baseUrl = customProtocolBaseUrl("file-track"),
    readAhead = true,
    chunkSeconds = LOCAL_FILE_CHUNK_SECONDS,
    openTimeoutMs = 20_000,
    chunkTimeoutMs = 30_000,
  }: Options = {},
): Promise<FileDecoder> => {
  /** Waits for `promise` at most `milliseconds`, logging a timeout. */
  const inTime = <T>(promise: Promise<T>, milliseconds: number, message: string): Promise<T> =>
    withTimeout(promise, { milliseconds, message }).catch((reason: unknown) => {
      if (reason instanceof TimeoutError) log.warn(message, { path, timeoutMs: milliseconds });
      throw reason;
    });

  const opening = invokeCommand<{ id: number; duration_seconds: number; size_bytes: number }>("open_audio_file", {
    path,
    readAhead,
  });
  // An open that finishes after giving up is closed again, so Rust doesn't keep the file.
  const { id, duration_seconds, size_bytes } = await inTime(opening, openTimeoutMs, "opening the file took too long").catch(
    (reason: unknown) => {
      if (reason instanceof TimeoutError) {
        void opening.then(({ id }) => invokeCommand("close_audio_file", { id })).catch(() => {});
      }
      throw reason;
    },
  );
  const chunkFrames = Math.round(Math.min(chunkSeconds, MAX_CHUNK_SECONDS) * SAMPLE_RATE);
  /** The output frame the next read starts at. Rust carries on cheaply when it is where the last read ended. */
  let nextFrame = 0;

  const decoder: FileDecoder = {
    durationSeconds: duration_seconds,
    sizeBytes: size_bytes,
    read: async () => {
      const { response, body } = await inTime(
        fetchChunk(`${baseUrl}${id}?start=${nextFrame}&count=${chunkFrames}`).then(async (response) => ({
          response,
          body: await response.arrayBuffer(),
        })),
        chunkTimeoutMs,
        "reading the file took too long",
      );
      if (!response.ok) throw new Error(`${response.status}: ${new TextDecoder().decode(body)}`);

      const damagedPackets = Number(response.headers.get(DECODE_ERRORS_HEADER)) || 0;
      if (damagedPackets > 0) decoder.onDamagedAudio?.(damagedPackets);

      const [left, right] = splitStereoChunk(body);
      if (left.length === 0) return null;

      const buffer = new AudioBuffer({ numberOfChannels: 2, length: left.length, sampleRate: SAMPLE_RATE });
      buffer.copyToChannel(left, 0);
      buffer.copyToChannel(right, 1);
      nextFrame += left.length;
      return buffer;
    },
    seek: (seconds) => {
      nextFrame = Math.round(seconds * SAMPLE_RATE);
    },
    close: () => {
      void invokeCommand("close_audio_file", { id }).catch(() => {});
    },
  };
  return decoder;
};
