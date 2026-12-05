/**
 * How far ahead `CDPlayer` and `FilePlayer` read, and in what sizes. Shared so an audio CD and an MP3 disc treat
 * the drive the same way: hold a few seconds back before playing, keep a long lead for a slow or scratched read,
 * and top the lead up one chunk at a time so the drive gets a steady trickle of reads rather than bursts.
 */

// ---- Lead ----

/** A run doesn't make a sound until this much audio is buffered, so a slow read right after the start can't stutter. */
export const PREBUFFER_SECONDS = 5;

/**
 * Keep this much audio scheduled ahead. Covers a drive retrying a scratched sector, and makes "next" instant for
 * the last this-many seconds of a track. Decoded audio costs the same memory from either source (about 350 KB/s).
 */
export const TARGET_LEAD_SECONDS = 30;

/** How often a full lead is checked to see whether it has room for the next chunk. */
export const LEAD_CHECK_INTERVAL_MS = 250;

// ---- Chunk sizes ----

/** The first read of a CD run is short, so playback starts quickly. */
export const CD_FIRST_CHUNK_SECONDS = 1;

/**
 * Later CD reads. Shorter than `DISC_FILE_CHUNK_SECONDS` because CD audio is raw: 5 s is 882 KB, about 1.25 s of
 * reading at 4x, and a seek waits behind a read already under way. 10 s would make that wait 2.5 s.
 */
export const CD_CHUNK_SECONDS = 5;

/**
 * Reads of files on a disc. A compressed file is a small fraction of CD audio's data rate (10 s of 320 kbps MP3
 * is 400 KB), so even a slowed drive reads it in a moment and then waits; each read after a wait can start with an
 * audible seek, so larger reads mean fewer of them.
 */
export const DISC_FILE_CHUNK_SECONDS = 10;

/** Reads of files not on a disc (dropped from a hard drive): short, since there is no drive to be kind to. */
export const LOCAL_FILE_CHUNK_SECONDS = 2;
