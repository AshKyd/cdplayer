//! Dedicated reader thread. Drive reads block and the drive can only do one thing at a time,
//! so every request (playback chunk, pre-fetch, seek, re-opening the drive) is queued here and run in order.
//!
//! The drive is only held open while it is being used. An open handle on the disc stops the OS
//! ejecting it (macOS reports the disc as in use), so it is released shortly after the last read, and
//! straight after a TOC check.
//!
//! A drive can stop answering altogether. Every wait here therefore has a limit (see `ReaderTimings`
//! and `devdocs/hang-protection.md`): a read gives up after its budget, and a request the reader thread
//! hasn't answered within the watchdog time is failed and a new reader thread takes over the queue.

use super::{Disc, ReadOutcome, SectorSource, Toc};
use crate::panic_guard::catch_panic;
use std::{
    sync::{
        Arc, Mutex, MutexGuard, RwLock,
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
    },
    thread,
    time::{Duration, Instant},
};

pub type ReadReply = Result<ReadOutcome, String>;

/// The error when the reader thread didn't answer in time and was replaced.
const DRIVE_STOPPED_RESPONDING: &str = "the drive stopped responding";
const READER_STOPPED: &str = "disc reader has stopped";

/// How long the reader waits for things. Tests pass short ones.
#[derive(Clone, Copy, Debug)]
pub struct ReaderTimings {
    /// How long the drive stays open after the last request. Longer than the gap between playback chunk reads
    /// (a 5 s chunk every 5 s, read in about 1.25 s at 4x), so a whole run shares one open and the speed request
    /// is sent once, not before every chunk. Short enough that the disc can be ejected soon after playback pauses;
    /// the app's own eject calls `release()` first and doesn't wait for it.
    pub idle_close: Duration,
    /// Time one chunk read may spend retrying bad sectors before it gives up (see `read_salvaging`).
    pub read_budget: Duration,
    /// How long a caller waits for the reader thread before the thread is treated as stuck. Above the
    /// crate's 30 s drive timeout, so a slow but working drive isn't cut off.
    pub watchdog: Duration,
}

impl Default for ReaderTimings {
    fn default() -> Self {
        // The budget and watchdog are shared with JS, which waits longer (see `timings`).
        let timings = &crate::timings::DRIVE_TIMINGS;
        Self {
            idle_close: Duration::from_secs(10),
            read_budget: timings.cd_read_budget(),
            watchdog: timings.cd_reader_watchdog(),
        }
    }
}

enum Request {
    Read { start_sector: i32, sector_count: u32, reply: Sender<ReadReply> },
    /// Open the drive, read the TOC of whichever disc is in it now, then release the drive.
    Reload { reply: Sender<Result<Toc, String>> },
    /// Close the drive now, without waiting for `idle_close`, so the OS can eject the disc.
    Release { reply: Sender<Result<(), String>> },
    /// Read the raw CD-Text of the known disc. Queued like a read, so it never talks to the drive mid-read.
    ReadCdText { reply: Sender<Result<Vec<u8>, String>> },
}

/// The TOC of the disc in the drive, or why there is none. Shared so `respond` can check it without
/// queueing behind a read.
type SharedToc = Arc<RwLock<Result<Arc<Toc>, String>>>;

/// Starts a new reader thread and returns its queue. Kept so a stuck thread can be replaced.
type StartReader = Arc<dyn Fn() -> Result<Sender<Request>, String> + Send + Sync>;

/// The queue of the reader thread now in use. `generation` goes up each time a thread is replaced, so
/// callers that all timed out on the same stuck thread replace it only once.
struct ReaderLink {
    generation: u64,
    requests: Sender<Request>,
}

/// Cheap-to-clone handle to the reader thread and the current disc's TOC.
#[derive(Clone)]
pub struct DiscHandle {
    link: Arc<Mutex<ReaderLink>>,
    start_reader: StartReader,
    watchdog: Duration,
    toc: SharedToc,
}

impl DiscHandle {
    /// The TOC as of the last open, or the reason there is no disc. Doesn't touch the drive.
    pub fn current_toc(&self) -> Result<Arc<Toc>, String> {
        self.toc.read().map_err(|_| "disc state is unavailable".to_string())?.clone()
    }

    /// Queues a read and blocks until the reader thread has finished it, or the watchdog fires.
    pub fn read_sectors(&self, start_sector: i32, sector_count: u32) -> ReadReply {
        self.request(|reply| Request::Read { start_sector, sector_count, reply })
    }

    /// Opens the drive and reads the TOC again, so a swapped or ejected disc is noticed.
    /// Queued behind any read in progress, and blocks until done. The drive is released afterwards.
    pub fn reload(&self) -> Result<Toc, String> {
        self.request(|reply| Request::Reload { reply })
    }

    /// The raw CD-Text of the disc last found by `reload()`, empty if it has none. Refused with "the disc changed"
    /// if another disc is in the drive now. Queued behind any read in progress, and blocks until done.
    pub fn read_cd_text(&self) -> Result<Vec<u8>, String> {
        self.request(|reply| Request::ReadCdText { reply })
    }

    /// Closes the drive straight away, queued behind any read in progress. Called before an eject, since an
    /// open handle stops the OS ejecting the disc. The next read opens it again.
    pub fn release(&self) -> Result<(), String> {
        self.request(|reply| Request::Release { reply })
    }

    /// Sends a request and waits for its answer, at most `watchdog`.
    fn request<T>(&self, make_request: impl FnOnce(Sender<Result<T, String>>) -> Request) -> Result<T, String> {
        let (reply, reply_receiver) = mpsc::channel();
        let (generation, requests) = {
            let link = self.link();
            (link.generation, link.requests.clone())
        };
        if requests.send(make_request(reply)).is_err() {
            self.replace_reader(generation, "its queue was closed");
            return Err(READER_STOPPED.to_string());
        }
        match reply_receiver.recv_timeout(self.watchdog) {
            Ok(result) => result,
            Err(RecvTimeoutError::Timeout) => {
                self.replace_reader(generation, "a request took too long");
                Err(DRIVE_STOPPED_RESPONDING.to_string())
            }
            Err(RecvTimeoutError::Disconnected) => {
                self.replace_reader(generation, "it stopped without answering");
                Err(READER_STOPPED.to_string())
            }
        }
    }

    /// Gives the queue to a new reader thread, unless another caller already replaced `stuck_generation`.
    /// The stuck thread can't be stopped (it is inside a drive call), but it exits by itself once that call
    /// returns, because its queue is gone. Its open handle may make the new thread's first open fail; that is
    /// an error the frontend shows, not a hang.
    fn replace_reader(&self, stuck_generation: u64, reason: &str) {
        let mut link = self.link();
        if link.generation != stuck_generation {
            return;
        }
        log::error!("[cd-reader] watchdog: starting a new reader thread because {reason} (waited up to {:?})", self.watchdog);
        // The old disc state can't be trusted; the next `get_toc` reads it again.
        if let Ok(mut toc) = self.toc.write() {
            *toc = Err(DRIVE_STOPPED_RESPONDING.to_string());
        }
        match (self.start_reader)() {
            Ok(requests) => {
                link.generation += 1;
                link.requests = requests;
            }
            Err(error) => log::error!("[cd-reader] watchdog: could not start a new reader thread: {error}"),
        }
    }

    fn link(&self) -> MutexGuard<'_, ReaderLink> {
        // A panic while the link was locked can't leave it half-changed, so carry on with it.
        self.link.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// Starts the reader. It doesn't look at the drive yet: the first `reload()` (the frontend's first
/// `get_toc`) does, so a slow or stuck drive can't hold up the app's start.
pub fn spawn_reader() -> Result<DiscHandle, String> {
    spawn_reader_with(
        || {
            let disc = Disc::open_default()?;
            let toc = disc.read_toc()?;
            Ok((disc, toc))
        },
        ReaderTimings::default(),
    )
}

/// Like `spawn_reader`, but `open` supplies the sector source and TOC (it is called every time the drive
/// is opened). `open` runs on the reader thread, so the source itself doesn't need to be `Send`. Tests use
/// it with a fake drive and short `timings`.
pub fn spawn_reader_with<Source, Open>(open: Open, timings: ReaderTimings) -> Result<DiscHandle, String>
where
    Source: SectorSource + 'static,
    Open: Fn() -> Result<(Source, Toc), String> + Send + Sync + 'static,
{
    let toc: SharedToc = Arc::new(RwLock::new(Err("disc has not been read yet".to_string())));
    let open = Arc::new(open);
    let thread_toc = Arc::clone(&toc);
    let start_reader: StartReader = Arc::new(move || start_reader_thread(Arc::clone(&open), Arc::clone(&thread_toc), timings));

    let requests = start_reader()?;
    Ok(DiscHandle {
        link: Arc::new(Mutex::new(ReaderLink { generation: 0, requests })),
        start_reader,
        watchdog: timings.watchdog,
        toc,
    })
}

/// Starts one reader thread and returns its queue.
fn start_reader_thread<Source, Open>(open: Arc<Open>, toc: SharedToc, timings: ReaderTimings) -> Result<Sender<Request>, String>
where
    Source: SectorSource + 'static,
    Open: Fn() -> Result<(Source, Toc), String> + Send + Sync + 'static,
{
    let (requests, request_receiver) = mpsc::channel::<Request>();
    thread::Builder::new()
        .name("cd-reader".into())
        .spawn(move || run_reader(&*open, &toc, &request_receiver, timings))
        .map_err(|error| error.to_string())?;
    Ok(requests)
}

/// The reader thread: answers requests in order until its queue is closed.
fn run_reader<Source: SectorSource>(
    open: &dyn Fn() -> Result<(Source, Toc), String>,
    toc: &SharedToc,
    request_receiver: &Receiver<Request>,
    timings: ReaderTimings,
) {
    let mut source: Option<Source> = None;

    loop {
        let request = match request_receiver.recv_timeout(timings.idle_close) {
            Ok(request) => request,
            Err(RecvTimeoutError::Timeout) => {
                source = None;
                continue;
            }
            Err(RecvTimeoutError::Disconnected) => break,
        };

        // A panic in the drive code fails this one request; the thread carries on with a fresh open.
        match request {
            Request::Read { start_sector, sector_count, reply } => {
                let deadline = Instant::now() + timings.read_budget;
                let outcome = catch_panic("cd-reader", || {
                    read_opening_if_needed(&mut source, open, toc, start_sector, sector_count, deadline)
                })
                .unwrap_or_else(|message| Err(format!("the drive reader failed: {message}")));
                // A failed read may mean the disc was ejected; start from a fresh open next time.
                if outcome.is_err() {
                    source = None;
                }
                let _ = reply.send(outcome);
            }
            Request::Reload { reply } => {
                // Drop the old source first: two handles on one drive can conflict.
                source = None;
                let result = catch_panic("cd-reader", || open_and_record(open, toc).map(|(_, toc)| toc))
                    .unwrap_or_else(|message| Err(format!("the drive reader failed: {message}")));
                let _ = reply.send(result);
            }
            Request::Release { reply } => {
                source = None;
                let _ = reply.send(Ok(()));
            }
            // A failure here usually just means the disc has no CD-Text, so the open drive is kept.
            Request::ReadCdText { reply } => {
                let result = catch_panic("cd-reader", || {
                    open_if_needed(&mut source, open, toc).and_then(|source| source.read_cd_text())
                })
                .unwrap_or_else(|message| Err(format!("the drive reader failed: {message}")));
                let _ = reply.send(result);
            }
        }
    }
}

/// Opens the drive and records the TOC it found (or why it found none) in `shared`.
fn open_and_record<Source>(
    open: &dyn Fn() -> Result<(Source, Toc), String>,
    shared: &SharedToc,
) -> Result<(Source, Toc), String> {
    let result = open();
    if let Ok(mut shared) = shared.write() {
        *shared = result.as_ref().map(|(_, toc)| Arc::new(toc.clone())).map_err(Clone::clone);
    }
    result
}

/// The open source, first opening the drive if it was released. A drive opened again must hold the same disc
/// as before, otherwise what the caller asks for (sector numbers, CD-Text) belongs to another disc.
fn open_if_needed<'a, Source>(
    source: &'a mut Option<Source>,
    open: &dyn Fn() -> Result<(Source, Toc), String>,
    shared: &SharedToc,
) -> Result<&'a Source, String> {
    if source.is_none() {
        let known = shared.read().map_err(|_| "disc state is unavailable".to_string())?.clone()?;
        let (opened, toc) = open_and_record(open, shared)?;
        if toc != *known {
            return Err("the disc changed".to_string());
        }
        *source = Some(opened);
    }
    source.as_ref().ok_or_else(|| "no disc".to_string())
}

/// Reads from the open source, first opening the drive if it was released (see `open_if_needed`).
fn read_opening_if_needed<Source: SectorSource>(
    source: &mut Option<Source>,
    open: &dyn Fn() -> Result<(Source, Toc), String>,
    shared: &SharedToc,
    start_sector: i32,
    sector_count: u32,
    deadline: Instant,
) -> ReadReply {
    open_if_needed(source, open, shared)?.read_sectors(start_sector, sector_count, deadline)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::disc::{SECTOR_BYTES, fake::{FakeDisc, FakeDrive}};

    const QUICK_IDLE_CLOSE: Duration = Duration::from_millis(50);

    fn timings(idle_close: Duration) -> ReaderTimings {
        ReaderTimings { idle_close, ..ReaderTimings::default() }
    }

    /// A reader on `drive` that has had its first look at the drive, as the frontend's first `get_toc` does.
    fn reader_with(drive: &FakeDrive, timings: ReaderTimings) -> DiscHandle {
        let drive = drive.clone();
        let handle = spawn_reader_with(move || drive.open(), timings).expect("reader starts");
        let _ = handle.reload();
        handle
    }

    fn reader_for(drive: &FakeDrive, idle_close: Duration) -> DiscHandle {
        reader_with(drive, timings(idle_close))
    }

    fn handle(bad_sectors: Vec<i32>) -> DiscHandle {
        reader_for(&FakeDrive::with_disc(bad_sectors), ReaderTimings::default().idle_close)
    }

    /// Waits for the reader thread to release the drive, which it does on its own timer.
    fn wait_until_closed(drive: &FakeDrive) {
        for _ in 0..100 {
            if drive.open_sessions() == 0 {
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
        panic!("drive was still open after 2 s");
    }

    #[test]
    fn starts_without_looking_at_the_drive() {
        let drive = FakeDrive::with_disc(vec![]);
        // A drive that would take a minute to answer doesn't hold up the start.
        drive.stall_reads(Duration::from_secs(60));
        let opener = drive.clone();
        let handle = spawn_reader_with(move || opener.open(), ReaderTimings::default()).unwrap();
        assert_eq!(handle.current_toc().err(), Some("disc has not been read yet".to_string()));
        assert_eq!(drive.open_sessions(), 0);
    }

    #[test]
    fn exposes_the_toc() {
        assert_eq!(handle(vec![]).current_toc().unwrap().tracks.len(), 3);
    }

    #[test]
    fn reads_a_clean_range() {
        let outcome = handle(vec![]).read_sectors(1000, 3).unwrap();
        assert_eq!(outcome.unreadable_sectors, 0);
        assert_eq!(outcome.pcm.len(), 3 * SECTOR_BYTES);
        assert_eq!(outcome.pcm[0], FakeDisc::byte_for(1000));
    }

    #[test]
    fn reports_unreadable_sectors_from_the_reader_thread() {
        let outcome = handle(vec![1001]).read_sectors(1000, 3).unwrap();
        assert_eq!(outcome.unreadable_sectors, 1);
        assert!(outcome.pcm[SECTOR_BYTES..2 * SECTOR_BYTES].iter().all(|byte| *byte == 0));
    }

    #[test]
    fn works_from_a_cloned_handle() {
        let original = handle(vec![]);
        let clone = original.clone();
        assert!(clone.read_sectors(0, 1).is_ok());
        assert!(original.read_sectors(1, 1).is_ok());
    }

    #[test]
    fn release_closes_the_drive_at_once_and_the_next_read_reopens_it() {
        let drive = FakeDrive::with_disc(vec![]);
        // An idle time no test reaches, so only `release` can close the drive.
        let handle = reader_for(&drive, Duration::from_secs(60));
        handle.read_sectors(0, 1).unwrap();
        assert_eq!(drive.open_sessions(), 1);
        handle.release().unwrap();
        assert_eq!(drive.open_sessions(), 0);
        assert!(handle.read_sectors(1, 1).is_ok());
    }

    #[test]
    fn reads_cd_text_through_the_queue_opening_the_drive_if_needed() {
        let drive = FakeDrive::with_disc(vec![]);
        let handle = reader_for(&drive, QUICK_IDLE_CLOSE);
        assert_eq!(drive.open_sessions(), 0);
        assert_eq!(handle.read_cd_text().unwrap(), FakeDisc::cd_text());
        assert_eq!(drive.open_sessions(), 1);
        wait_until_closed(&drive);
    }

    #[test]
    fn cd_text_for_a_swapped_disc_is_refused() {
        let drive = FakeDrive::with_disc(vec![]);
        let handle = reader_for(&drive, QUICK_IDLE_CLOSE);
        drive.insert(FakeDisc::single_track_toc(), vec![]);
        assert_eq!(handle.read_cd_text().err(), Some("the disc changed".to_string()));
        drive.eject();
        assert_eq!(handle.read_cd_text().err(), Some("no disc".to_string()));
    }

    #[test]
    fn starts_without_a_disc() {
        let handle = reader_for(&FakeDrive::empty(), ReaderTimings::default().idle_close);
        assert_eq!(handle.current_toc().err(), Some("no disc".to_string()));
        assert_eq!(handle.read_sectors(0, 1).err(), Some("no disc".to_string()));
    }

    #[test]
    fn reload_picks_up_a_new_disc() {
        // Disc B has one track whose sector 5 is unreadable.
        let drive = FakeDrive::with_disc(vec![]);
        let handle = reader_for(&drive, ReaderTimings::default().idle_close);
        assert_eq!(handle.current_toc().unwrap().tracks.len(), 3);
        assert!(handle.read_sectors(5, 1).is_ok());

        drive.insert(FakeDisc::single_track_toc(), vec![5]);
        let toc = handle.reload().unwrap();
        assert_eq!(toc.tracks.len(), 1);
        assert_eq!(handle.current_toc().unwrap().tracks.len(), 1);
        // Sector 5 only fails on the new disc, so this read came from it.
        assert!(handle.read_sectors(5, 1).is_err());
    }

    #[test]
    fn reload_reports_an_ejected_disc_and_recovers_when_one_returns() {
        let drive = FakeDrive::with_disc(vec![]);
        let handle = reader_for(&drive, ReaderTimings::default().idle_close);

        drive.eject();
        assert_eq!(handle.reload().err(), Some("no disc".to_string()));
        assert_eq!(handle.current_toc().err(), Some("no disc".to_string()));
        assert_eq!(handle.read_sectors(0, 1).err(), Some("no disc".to_string()));

        drive.insert(FakeDisc::single_track_toc(), vec![]);
        assert_eq!(handle.reload().unwrap().tracks.len(), 1);
        assert!(handle.read_sectors(0, 1).is_ok());
    }

    #[test]
    fn the_drive_is_not_held_open_when_idle() {
        let drive = FakeDrive::with_disc(vec![]);
        let handle = reader_for(&drive, QUICK_IDLE_CLOSE);
        // The first look at the drive reads the TOC and lets go.
        assert_eq!(drive.open_sessions(), 0);

        // A run of reads shares one open, then the drive is released on its own.
        assert!(handle.read_sectors(0, 1).is_ok());
        assert!(handle.read_sectors(1, 1).is_ok());
        assert_eq!(drive.open_sessions(), 1);
        wait_until_closed(&drive);

        // The next read opens it again.
        assert!(handle.read_sectors(2, 1).is_ok());
        assert_eq!(drive.open_sessions(), 1);
    }

    #[test]
    fn a_toc_check_releases_the_drive_straight_away() {
        let drive = FakeDrive::with_disc(vec![]);
        let handle = reader_for(&drive, ReaderTimings::default().idle_close);

        assert!(handle.read_sectors(0, 1).is_ok());
        assert_eq!(drive.open_sessions(), 1);
        assert!(handle.reload().is_ok());
        assert_eq!(drive.open_sessions(), 0);
    }

    #[test]
    fn a_read_after_the_disc_was_swapped_is_refused_not_served_from_the_new_disc() {
        let drive = FakeDrive::with_disc(vec![]);
        let handle = reader_for(&drive, QUICK_IDLE_CLOSE);
        assert!(handle.read_sectors(0, 1).is_ok());
        wait_until_closed(&drive);

        drive.insert(FakeDisc::single_track_toc(), vec![]);
        assert_eq!(handle.read_sectors(0, 1).err(), Some("the disc changed".to_string()));
        // The new disc is now the known one, and reads work against it.
        assert_eq!(handle.current_toc().unwrap().tracks.len(), 1);
        assert!(handle.read_sectors(0, 1).is_ok());
    }

    #[test]
    fn a_read_after_the_disc_was_ejected_fails_and_clears_the_toc() {
        let drive = FakeDrive::with_disc(vec![]);
        let handle = reader_for(&drive, QUICK_IDLE_CLOSE);
        assert!(handle.read_sectors(0, 1).is_ok());
        wait_until_closed(&drive);

        drive.eject();
        assert_eq!(handle.read_sectors(0, 1).err(), Some("no disc".to_string()));
        assert_eq!(handle.current_toc().err(), Some("no disc".to_string()));
    }

    #[test]
    fn a_stuck_drive_fails_the_request_and_a_new_reader_takes_over() {
        let drive = FakeDrive::with_disc(vec![]);
        let watchdog = Duration::from_millis(100);
        let handle = reader_with(&drive, ReaderTimings { watchdog, ..timings(QUICK_IDLE_CLOSE) });

        drive.stall_reads(Duration::from_millis(400));
        let started = Instant::now();
        assert_eq!(handle.read_sectors(0, 1).err(), Some(DRIVE_STOPPED_RESPONDING.to_string()));
        assert!(started.elapsed() < Duration::from_millis(300), "waited {:?}", started.elapsed());
        // The disc has to be read again before it is played.
        assert_eq!(handle.current_toc().err(), Some(DRIVE_STOPPED_RESPONDING.to_string()));

        // Once the drive answers again, the new reader serves the queue.
        drive.stall_reads(Duration::ZERO);
        assert!(handle.reload().is_ok());
        assert!(handle.read_sectors(0, 1).is_ok());
    }

    #[test]
    fn callers_stuck_on_the_same_reader_replace_it_once() {
        let drive = FakeDrive::with_disc(vec![]);
        let watchdog = Duration::from_millis(100);
        let handle = reader_with(&drive, ReaderTimings { watchdog, ..timings(QUICK_IDLE_CLOSE) });
        drive.stall_reads(Duration::from_millis(300));

        let callers: Vec<_> = (0..3)
            .map(|_| {
                let handle = handle.clone();
                thread::spawn(move || handle.read_sectors(0, 1))
            })
            .collect();
        callers.into_iter().for_each(|caller| assert!(caller.join().unwrap().is_err()));
        assert_eq!(handle.link().generation, 1);
    }

    #[test]
    fn a_panic_in_the_drive_code_fails_one_request_and_the_reader_carries_on() {
        let drive = FakeDrive::with_disc(vec![]);
        let handle = reader_for(&drive, QUICK_IDLE_CLOSE);

        drive.panic_on_reads(true);
        let error = handle.read_sectors(0, 1).unwrap_err();
        assert!(error.contains("fake drive panicked"), "{error}");

        drive.panic_on_reads(false);
        assert!(handle.read_sectors(0, 1).is_ok());
        assert_eq!(handle.link().generation, 0);
    }
}
