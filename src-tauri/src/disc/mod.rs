//! Audio CD access via the pure-Rust `cd-da-reader` crate.
//!
//! Sector addresses are the crate's LBAs, exactly as reported by its TOC. The protocol only
//! ever adds offsets to them, so their origin doesn't matter outside this module.

pub mod cd_text;
pub mod eject;
#[cfg(test)]
pub mod fake;
pub mod read_speed;
pub mod reader;

use cd_da_reader::{CdReader, CdReaderError, ReadOptions, ReadSpeed};
use read_speed::ReadSpeedState;
use serde::Serialize;
use std::{cell::Cell, fmt::Debug, time::Instant};

/// CD-DA sectors per second of audio.
pub const SECTORS_PER_SECOND: u32 = 75;
/// Largest chunk the protocol will serve: 5 s of audio (882,000 bytes).
pub const MAX_CHUNK_SECTORS: u32 = 5 * SECTORS_PER_SECOND;

/// Sectors the crate leaves out between the last audio track and the data session of a CD-Extra disc.
const SESSION_GAP_SECTORS: u32 = 11_400;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Track {
    pub number: u8,
    pub first_sector: i32,
    pub last_sector: i32,
    pub is_audio: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Toc {
    pub tracks: Vec<Track>,
    pub leadout_sector: i32,
}

pub struct Disc {
    reader: CdReader,
    read_options: ReadOptions,
    /// The drive's device path as the crate names it (`disk6`, `/dev/sr0`, `\\.\E:`), for `cd_text` and `read_speed`.
    drive_path: String,
    /// What read speed has been asked of the drive since this open (see `read_speed`).
    read_speed: Cell<ReadSpeedState>,
}

fn describe(error: impl Debug) -> String {
    format!("{error:?}")
}

impl Disc {
    /// Opens the first drive that contains an audio CD. Picks the drive the same way as the crate's
    /// `CdReader::open_default`, but keeps its path, which the crate doesn't expose once opened.
    pub fn open_default() -> Result<Self, String> {
        let drives = CdReader::list_drives().map_err(describe)?;
        let drive = drives.iter().find(|drive| drive.has_audio_cd).ok_or_else(|| describe(CdReaderError::NoUsableDrive))?;
        let reader = CdReader::open(drive).map_err(describe)?;
        // The crate never sends a speed request: `read_speed` asks once per open instead, and a refusal isn't fatal.
        let read_options = ReadOptions::default().with_read_speed(ReadSpeed::Unchanged);
        Ok(Self {
            reader,
            read_options,
            drive_path: drive.path.clone(),
            read_speed: Cell::new(ReadSpeedState::for_drive(&drive.path)),
        })
    }

    pub fn read_toc(&self) -> Result<Toc, String> {
        let toc = self.reader.read_toc().map_err(describe)?;

        // The crate gives start addresses only, so each track ends where the next begins
        // (or at the lead-out). Before a data session, the gap is excluded.
        let tracks = toc
            .tracks
            .iter()
            .enumerate()
            .map(|(index, track)| {
                let end_exclusive = match toc.tracks.get(index + 1) {
                    Some(next) if track.is_audio && !next.is_audio => next.start_lba.saturating_sub(SESSION_GAP_SECTORS),
                    Some(next) => next.start_lba,
                    None => toc.leadout_lba,
                };
                Track {
                    number: track.number,
                    first_sector: track.start_lba as i32,
                    last_sector: end_exclusive as i32 - 1,
                    is_audio: track.is_audio,
                }
            })
            .collect();

        Ok(Toc { tracks, leadout_sector: toc.leadout_lba as i32 })
    }

}

/// Where the reader thread gets sectors and CD-Text from: the real `Disc`, or a fake in tests.
pub trait SectorSource {
    /// Reads `sector_count` raw 16-bit/44.1kHz stereo PCM sectors (2352 bytes each), blocking.
    /// Gives up once `deadline` has passed, rather than retrying a failing disc for minutes.
    fn read_sectors(&self, start_sector: i32, sector_count: u32, deadline: Instant) -> Result<ReadOutcome, String>;

    /// The disc's raw CD-Text reply (see `cd_text`), unparsed. Empty when the drive says there is none.
    fn read_cd_text(&self) -> Result<Vec<u8>, String>;
}

impl SectorSource for Disc {
    fn read_cd_text(&self) -> Result<Vec<u8>, String> {
        cd_text::read_cd_text(&self.drive_path)
    }

    /// The crate already retries each read (4 attempts, shrinking the request); sectors that still
    /// fail are replaced with silence, see `read_salvaging`. The first read after an open slows the drive, and a
    /// clean read that is too slow for playback gives it its own speed back (see `read_speed`).
    fn read_sectors(&self, start_sector: i32, sector_count: u32, deadline: Instant) -> Result<ReadOutcome, String> {
        // ---- Slow the drive once per open ----
        let (state, speed) = self.read_speed.get().before_read();
        self.read_speed.set(state);
        if let Some(kb_per_second) = speed {
            read_speed::request(&self.drive_path, kb_per_second);
        }

        // ---- Read ----
        let started = Instant::now();
        let outcome = read_salvaging(start_sector, sector_count, deadline, &mut |start, count| {
            self.reader
                .read_sector_range(start as u32, count, &self.read_options)
                .map_err(describe)
        })?;
        if outcome.unreadable_sectors > 0 {
            return Ok(outcome);
        }

        // ---- Check the slowed drive keeps up ----
        let elapsed = started.elapsed();
        let (state, speed) = state.after_clean_read(sector_count, elapsed);
        self.read_speed.set(state);
        if let Some(kb_per_second) = speed {
            log::warn!(
                "[cd-reader] {} read {sector_count} sectors in {} ms, too slow for playback: giving it its own speed back",
                self.drive_path,
                elapsed.as_millis()
            );
            read_speed::remember_too_slow(&self.drive_path);
            read_speed::request(&self.drive_path, kb_per_second);
        }
        Ok(outcome)
    }
}

/// Raw PCM for a sector range, plus how many of its sectors could not be read and are silence.
#[derive(Debug, PartialEq)]
pub struct ReadOutcome {
    pub pcm: Vec<u8>,
    pub unreadable_sectors: u32,
}

/// Most unreadable sectors tolerated in one read before giving up. A scratch is a few sectors;
/// more than this means the disc or drive is gone (e.g. ejected) and silence would just hide it.
const MAX_UNREADABLE_SECTORS_PER_READ: u32 = 32;

pub const SECTOR_BYTES: usize = 2352;

/// The error once a read has used up its time. The frontend shows it as is.
pub const DRIVE_NOT_RESPONDING: &str = "the drive is not responding";

/// Reads a range with `read_range`; if it fails, splits it in half and retries each half, down to single
/// sectors. A single sector that still fails becomes silence, so one scratch costs a few milliseconds of
/// audio instead of ending playback. Splitting keeps the number of failing reads to about
/// `log2(range) * bad sectors` rather than one per sector.
///
/// Each failed call can take the drive's whole timeout (up to 30 s per attempt, 4 attempts in the crate), so
/// splitting stops once `deadline` has passed: a disc that bad would otherwise hold the reader for minutes.
///
/// Returns an error when every sector failed, more than `MAX_UNREADABLE_SECTORS_PER_READ` did, or the
/// deadline passed while sectors were still failing.
fn read_salvaging(
    start_sector: i32,
    sector_count: u32,
    deadline: Instant,
    read_range: &mut dyn FnMut(i32, u32) -> Result<Vec<u8>, String>,
) -> Result<ReadOutcome, String> {
    struct Salvage {
        pcm: Vec<u8>,
        unreadable_sectors: u32,
        /// The sectors sent as silence, for the log.
        silenced: Vec<i32>,
        /// Reads the drive failed (each after the crate's own retries), for the log.
        failed_reads: u32,
        last_error: String,
        deadline: Instant,
    }

    fn fill(
        salvage: &mut Salvage,
        start_sector: i32,
        sector_count: u32,
        read_range: &mut dyn FnMut(i32, u32) -> Result<Vec<u8>, String>,
    ) -> Result<(), String> {
        let result = read_range(start_sector, sector_count);
        if let Err(message) = &result {
            salvage.failed_reads += 1;
            salvage.last_error.clone_from(message);
        }
        if result.is_err() && Instant::now() >= salvage.deadline {
            log::warn!(
                "[cd-reader] read of {sector_count} sectors at {start_sector} gave up: out of time after {} unreadable sectors",
                salvage.unreadable_sectors
            );
            return Err(DRIVE_NOT_RESPONDING.to_string());
        }
        match result {
            Ok(pcm) => salvage.pcm.extend(pcm),
            Err(_) if sector_count == 1 => {
                salvage.unreadable_sectors += 1;
                salvage.silenced.push(start_sector);
                if salvage.unreadable_sectors > MAX_UNREADABLE_SECTORS_PER_READ {
                    return Err(format!("too many unreadable sectors: {}", salvage.last_error));
                }
                salvage.pcm.resize(salvage.pcm.len() + SECTOR_BYTES, 0);
            }
            Err(_) => {
                let first_half = sector_count / 2;
                fill(salvage, start_sector, first_half, read_range)?;
                fill(salvage, start_sector + first_half as i32, sector_count - first_half, read_range)?;
            }
        }
        Ok(())
    }

    let started = Instant::now();
    let mut salvage = Salvage {
        pcm: Vec::with_capacity(sector_count as usize * SECTOR_BYTES),
        unreadable_sectors: 0,
        silenced: vec![],
        failed_reads: 0,
        last_error: String::new(),
        deadline,
    };
    // Nothing salvaged at all is a failed read, not a chunk of silence.
    let filled = fill(&mut salvage, start_sector, sector_count, read_range).and_then(|()| {
        let is_all_lost = sector_count > 0 && salvage.unreadable_sectors == sector_count;
        if is_all_lost { Err(salvage.last_error.clone()) } else { Ok(()) }
    });

    // ---- Log any read the drive struggled with ----
    // A clean read logs nothing (that is every chunk). One that needed salvaging is how a scratch shows in the log:
    // which sectors were lost, and how long the retries held the reader up.
    if salvage.failed_reads > 0 {
        log::warn!(
            "[cd-reader] read of {sector_count} sectors at {start_sector} needed salvaging: {} failed reads, {} sectors sent as silence ({}), {} ms, {}, last error: {}",
            salvage.failed_reads,
            salvage.unreadable_sectors,
            describe_sector_runs(&salvage.silenced),
            started.elapsed().as_millis(),
            if filled.is_ok() { "kept" } else { "gave up" },
            salvage.last_error
        );
    }
    filled?;
    Ok(ReadOutcome { pcm: salvage.pcm, unreadable_sectors: salvage.unreadable_sectors })
}

/// Sector numbers (ascending) as runs, for the log: `[5, 6, 7, 9]` is `"5-7, 9"`, and none is `"none"`.
fn describe_sector_runs(sectors: &[i32]) -> String {
    let runs = sectors.iter().fold(Vec::<(i32, i32)>::new(), |mut runs, &sector| {
        match runs.last_mut() {
            Some((_, end)) if *end + 1 == sector => *end = sector,
            _ => runs.push((sector, sector)),
        }
        runs
    });
    if runs.is_empty() {
        return "none".to_string();
    }
    runs.iter()
        .map(|&(start, end)| if start == end { start.to_string() } else { format!("{start}-{end}") })
        .collect::<Vec<_>>()
        .join(", ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// A deadline no test reaches.
    fn later() -> Instant {
        Instant::now() + Duration::from_secs(60)
    }

    #[test]
    fn stops_splitting_once_the_deadline_has_passed() {
        let mut reads = vec![];
        let result = read_salvaging(0, 375, Instant::now(), &mut fake_drive(&[200], &mut reads));
        assert_eq!(result, Err(DRIVE_NOT_RESPONDING.to_string()));
        assert_eq!(reads, [(0, 375)]);
    }

    #[test]
    fn a_clean_read_still_succeeds_after_the_deadline() {
        let mut reads = vec![];
        assert!(read_salvaging(0, 10, Instant::now(), &mut fake_drive(&[], &mut reads)).is_ok());
    }

    /// Fake drive: sectors in `bad` fail, and any range containing one fails (like the real crate after retries).
    fn fake_drive(bad: &'static [i32], reads: &mut Vec<(i32, u32)>) -> impl FnMut(i32, u32) -> Result<Vec<u8>, String> {
        move |start, count| {
            reads.push((start, count));
            if (start..start + count as i32).any(|sector| bad.contains(&sector)) {
                return Err("read error".into());
            }
            Ok((start..start + count as i32).flat_map(|sector| vec![(sector % 200) as u8 + 1; SECTOR_BYTES]).collect())
        }
    }

    #[test]
    fn clean_range_is_one_read() {
        let mut reads = vec![];
        let outcome = read_salvaging(10, 4, later(), &mut fake_drive(&[], &mut reads)).unwrap();
        assert_eq!(reads, [(10, 4)]);
        assert_eq!(outcome.unreadable_sectors, 0);
        assert_eq!(outcome.pcm.len(), 4 * SECTOR_BYTES);
    }

    #[test]
    fn bad_sector_becomes_silence_and_neighbours_are_kept() {
        let mut reads = vec![];
        let outcome = read_salvaging(10, 4, later(), &mut fake_drive(&[12], &mut reads)).unwrap();
        assert_eq!(outcome.unreadable_sectors, 1);
        assert_eq!(outcome.pcm.len(), 4 * SECTOR_BYTES);
        let sector = |index: usize| &outcome.pcm[index * SECTOR_BYTES..(index + 1) * SECTOR_BYTES];
        assert!(sector(0).iter().all(|byte| *byte == 11));
        assert!(sector(1).iter().all(|byte| *byte == 12));
        assert!(sector(2).iter().all(|byte| *byte == 0));
        assert!(sector(3).iter().all(|byte| *byte == 14));
    }

    #[test]
    fn splitting_limits_the_number_of_reads() {
        let mut reads = vec![];
        read_salvaging(0, 375, later(), &mut fake_drive(&[200], &mut reads)).unwrap();
        assert!(reads.len() < 30, "{} reads", reads.len());
    }

    #[test]
    fn sector_runs_are_described_compactly() {
        assert_eq!(describe_sector_runs(&[]), "none");
        assert_eq!(describe_sector_runs(&[12]), "12");
        assert_eq!(describe_sector_runs(&[5, 6, 7, 9, 20, 21]), "5-7, 9, 20-21");
    }

    #[test]
    fn fails_when_every_sector_fails() {
        let mut reads = vec![];
        let result = read_salvaging(10, 2, later(), &mut fake_drive(&[10, 11], &mut reads));
        assert_eq!(result, Err("read error".to_string()));
    }

    #[test]
    fn fails_when_too_many_sectors_are_unreadable() {
        // Every even sector is bad, so any range of two or more fails and half of all sectors are lost.
        let result = read_salvaging(0, 375, later(), &mut |start, count| {
            if (start..start + count as i32).any(|sector| sector % 2 == 0) {
                Err("read error".into())
            } else {
                Ok(vec![1; count as usize * SECTOR_BYTES])
            }
        });
        assert!(result.unwrap_err().starts_with("too many unreadable sectors"));
    }
}
