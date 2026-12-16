<script lang="ts">
  import { InfoBox } from "svelte-akui";
  import FadingNotificationArea from "$lib/components/FadingNotificationArea/FadingNotificationArea.svelte";
  import { onMount } from "svelte";
  import FileDrop from "$lib/components/FileDrop/FileDrop.svelte";
  import LastFmScrobbler from "$lib/components/LastFmScrobbler/LastFmScrobbler.svelte";
  import NowPlaying from "$lib/components/NowPlaying/NowPlaying.svelte";
  import { nowPlayingControls } from "$lib/components/NowPlaying/NowPlayingBridge";
  import { nowPlaying } from "$lib/nowPlaying/nowPlaying.svelte";
  import PlayerView from "$lib/components/PlayerView/PlayerView.svelte";
  import { toFileTrackRows, toTrackRows } from "$lib/components/TrackTable/trackRows";
  import { CDPlayer } from "$lib/playback/CDPlayer.svelte";
  import { FilePlayer } from "$lib/playback/FilePlayer.svelte";
  import { isDiscReady, isPlaybackActive } from "$lib/playback/playerMachine";
  import { filesDiscKey } from "$lib/playback/resumePoint";
  import { WebAudioHandler } from "$lib/playback/WebAudioHandler";
  import { DiscDriveSpeed } from "$lib/drive/DiscDriveSpeed";
  import { DiscEjector } from "$lib/drive/DiscEjector.svelte";
  import { canEject } from "$lib/drive/canEject";
  import { openRustFileDecoder } from "$lib/files/RustFileDecoder";
  import { DISC_FILE_CHUNK_SECONDS } from "$lib/playback/buffering";
  import { notifications } from "$lib/notifications/notifications.svelte";
  import { openSettingsWindow } from "$lib/settings/openSettingsWindow";
  import { settings } from "$lib/settings/settings.svelte";
  import { isInside, normalisePath } from "$lib/volumes/paths";
  import { VolumeFilesLoader } from "$lib/volumes/VolumeFilesLoader.svelte";
  import CoverTheme from "$lib/components/CoverTheme/CoverTheme.svelte";
  import { setWindowFullscreen } from "$lib/window/setWindowFullscreen";
  import { watchWindowFullscreen } from "$lib/window/watchWindowFullscreen";
  import { tauriWindowControls } from "$lib/window/windowControls";
  import WindowControls from "$lib/components/WindowControls/WindowControls.svelte";
  import { openUrl } from "@tauri-apps/plugin-opener";
  import { APP_VERSION } from "$lib/about/buildInfo";
  import UpdateNotification from "$lib/components/UpdateNotification/UpdateNotification.svelte";

  /** One audio output (and one visualiser tap) shared by both players; whichever starts a run takes it over. */
  const handler = new WebAudioHandler({ fadeSeconds: () => 0.1 });

  /** Which source the page is showing and controlling. Changes when either player starts. */
  let mode = $state<"cd" | "files">("cd");

  const player = new CDPlayer({
    handler,
    onBeforePlay: () => {
      filePlayer.release();
      mode = "cd";
    },
    // Putting an audio disc in takes over from files, as ejecting an MP3 CD does.
    onDiscChange: (toc) => {
      if (!toc || mode !== "files") return;
      filePlayer.stop();
      mode = "cd";
    },
  });
  /** Slows the MP3 disc's drive down while its files play steadily, so it doesn't spin up and down. */
  const driveSpeed = new DiscDriveSpeed();

  const filePlayer = new FilePlayer({
    handler,
    // Files on the disc are read without the OS's read-ahead, 10 s at a time: fewer drive reads means fewer
    // times the head has to find its place again, which is the seek noise heard between reads.
    openDecoder: (path) =>
      driveSpeed.isOnDisc(path)
        ? openRustFileDecoder(path, { readAhead: false, chunkSeconds: DISC_FILE_CHUNK_SECONDS })
        : openRustFileDecoder(path),
    onReadRate: (rate) => driveSpeed.applyReadRate(rate),
    onBeforePlay: () => {
      player.release();
      mode = "files";
    },
    // A file that can't be played shouldn't interrupt the rest of the playlist, so it is a toast, not a banner.
    onProblem: (problem) => notifications.notify(problem),
  });

  /** Plays data and MP3 CDs. An audio CD in the drive wins, and a disc of files never interrupts anything playing. */
  const volumeLoader = new VolumeFilesLoader({
    canLoad: () => player.status === "noDisc" && !player.readingDisc && !filePlayer.isActive,
    // Slow the drive as soon as the disc is mounted, before its folders are listed and its tags read, and whether
    // or not it plays yet. Not while another disc's files play: its drive keeps its own speed control.
    onSeen: (volume) => {
      if (!filePlayer.isActive) driveSpeed.setDisc(volume);
    },
    // Nothing to play on it (a data DVD, say): give the drive its full speed back for other apps.
    onNoFiles: ({ mount_path }) => {
      if (!driveSpeed.isOnDisc(mount_path)) return;
      driveSpeed.restore();
      driveSpeed.setDisc(null);
    },
    // The same disc carries on where it was left, told apart by its name and the files on it.
    onFiles: (paths, volume) => {
      const { label, mount_path } = volume;
      // Usually already set by `onSeen`; this keeps it if so.
      driveSpeed.setDisc(volume);
      mode = "files";
      filePlayer.loadDisc({
        paths,
        discKey: filesDiscKey({ label, mountPath: mount_path, paths }),
        autoplay: settings.autoplayEnabled,
      });
    },
    // The files can't be read any more, so the player goes back to the (empty) drive rather than failing on each one.
    onRemoved: ({ mount_path }) => {
      // The drive is empty now, so nothing more is sent to it.
      if (driveSpeed.isOnDisc(mount_path)) driveSpeed.setDisc(null);
      const mountPath = normalisePath(mount_path);
      if (!filePlayer.tracks.some(({ path }) => isInside(normalisePath(path), mountPath))) return;
      filePlayer.clear();
      mode = "cd";
    },
  });

  /** Opens the drive's tray. The watchers then look straight away, rather than on their next poll. */
  const discEjector = new DiscEjector({
    onEjected: () => {
      void player.checkDisc();
      void volumeLoader.checkNow();
    },
    onProblem: (problem) => notifications.notify(problem),
  });

  const filesMode = $derived(mode === "files");
  /** The player the transport, seek bar, visualiser and media keys act on. */
  const active = $derived(filesMode ? filePlayer : player);

  /** Plays the row that was chosen in the track table, whichever source it lists. */
  const playRow = (key: string) => {
    if (filesMode) {
      const fileTrack = filePlayer.tracks.find(({ id }) => id === key);
      if (fileTrack) void filePlayer.playFrom(fileTrack);
      return;
    }
    const discTrack = player.tracks.find(({ number }) => String(number) === key);
    if (discTrack) void player.playFrom(discTrack);
  };

  /**
   * macOS: the title bar is an overlay and the page runs underneath it (`titleBarStyle` in tauri.conf.json).
   * Windows: the window has no native title bar (`decorations` in tauri.windows.conf.json) and the page draws its
   * own buttons. Linux keeps the native title bar.
   */
  const titlebar = navigator.userAgent.includes("Macintosh")
    ? "mac"
    : navigator.userAgent.includes("Windows")
      ? "windows"
      : "native";

  /** The window is fullscreen, so only the visualiser shows. Follows the native window, however it got there. */
  let visualiserOnly = $state(false);

  const setFullscreen = (fullscreen: boolean) =>
    setWindowFullscreen(fullscreen).catch((error) =>
      console.error(JSON.stringify({ message: "Could not change fullscreen", fullscreen, error: String(error) })),
    );

  const leaveFullscreen = () => setFullscreen(false);

  /**
   * Escape leaves fullscreen. F11 toggles it on Windows and Linux, where the OS has no button or shortcut for it
   * (macOS has the green button and Ctrl+Cmd+F).
   */
  const onWindowKeydown = (event: KeyboardEvent) => {
    if (visualiserOnly && event.key === "Escape") {
      void leaveFullscreen();
    } else if (event.key === "F11" && titlebar !== "mac") {
      event.preventDefault();
      console.info(JSON.stringify({ message: "F11 toggles fullscreen", fullscreen: !visualiserOnly }));
      void setFullscreen(!visualiserOnly);
    }
  };

  /** The track list is shown. Hiding it leaves the visualiser behind the controls. */
  let playlistVisible = $state(true);

  // The volume control writes the saved setting; the shared audio output follows it, including the value saved last run.
  $effect(() => {
    handler.volume = settings.volume;
  });

  /** The cover is shown full size. */
  let isCoverOpen = $state(false);

  // A disc change or eject closes the viewer, so the next disc doesn't open already full size.
  $effect(() => {
    if (filesMode || !player.metadata?.coverUrl) isCoverOpen = false;
  });

  onMount(() => {
    player.start();
    volumeLoader.start();

    // Fullscreen is entered and left through the OS (green button, Ctrl+Cmd+F, Spaces), so the window is the
    // source of truth and the page follows it.
    const stopWatchingFullscreen = watchWindowFullscreen((fullscreen) => (visualiserOnly = fullscreen)).catch((error) => {
      console.error(JSON.stringify({ message: "Could not watch fullscreen", error: String(error) }));
      return () => {};
    });

    // Best effort: the drive gets its own speed back if the app closes mid-disc.
    const restoreDriveSpeed = () => driveSpeed.restore();
    window.addEventListener("beforeunload", restoreDriveSpeed);

    return () => {
      window.removeEventListener("beforeunload", restoreDriveSpeed);
      volumeLoader.stop();
      player.destroy();
      filePlayer.destroy();
      void stopWatchingFullscreen.then((stop) => stop());
    };
  });

  const hasPlayableTrack = $derived(player.tracks.some(({ is_audio }) => is_audio));
  const isActive = $derived(filesMode ? filePlayer.isActive : isPlaybackActive(player.status));
  /** Audio is moving (or about to), as opposed to stopped or paused. Both players use these status names. */
  const isSounding = $derived(["loading", "playing", "buffering"].includes(active.status));
  const rows = $derived(
    filesMode
      ? toFileTrackRows(filePlayer.tracks)
      : toTrackRows(
          player.tracks,
          (track) => player.trackTitle(track),
          (track) => player.trackArtist(track),
        ),
  );
  /**
   * Names the list in `rows`, so the table only resets for a different list. Files: the first file's id, which a new
   * disc or playlist replaces but adding files keeps. A CD: its tracks' start sectors, which tell discs apart.
   */
  const trackListKey = $derived(
    filesMode
      ? `files:${filePlayer.tracks[0]?.id ?? ""}`
      : `cd:${player.tracks.map(({ first_sector }) => first_sector).join(",")}`,
  );
  /** Number of the playing row in `rows`, from 1. */
  const currentRowNumber = $derived(
    filesMode ? (filePlayer.currentIndex === null ? null : filePlayer.currentIndex + 1) : player.trackNumber,
  );
  /**
   * The track being played, shown in the album header in place of the album. Missing parts drop out of the
   * header; a file with no title tag is titled by its file name.
   */
  const currentTrack = $derived.by(() => {
    const { track } = nowPlaying;
    return track ? { title: track.title, artist: track.artist, year: track.year } : null;
  });
  /** True while the disc is being read or looked up. */
  const isReadingDisc = $derived(player.status === "loadingMetadata" || (player.status === "noDisc" && player.readingDisc));
  /** There is nothing to show yet: no disc, or still reading it (never the case while showing files). */
  const isNothingToShow = $derived(!filesMode && (player.status === "noDisc" || player.status === "loadingMetadata"));
  /** The transport can't start anything: no playable disc track, or no files. */
  const isTransportDisabled = $derived(
    filesMode
      ? filePlayer.tracks.length === 0
      : isNothingToShow || !hasPlayableTrack || !isDiscReady(player.status),
  );
  /** Eject is offered while paused or stopped, and in files mode only for files on the loaded disc. */
  const isEjectOffered = $derived(
    canEject({
      mode,
      cdStatus: player.status,
      fileStatus: filePlayer.status,
      currentFilePath: filePlayer.current?.path ?? null,
      playlistPaths: filePlayer.tracks.map(({ path }) => path),
      loadedMountPath: volumeLoader.loaded?.mount_path ?? null,
    }),
  );
  /** What the system media keys do, acting on whichever player is showing when the key is pressed. */
  const mediaKeyControls = nowPlayingControls({
    resume: () => active.resume(),
    playPause: () => active.playPause(),
    pause: () => active.pause(),
    previous: () => active.previous(),
    next: () => active.next(),
    seek: (seconds) => active.seek(seconds),
    stop: () => active.stop(),
  });

  const albumPlaceholder = $derived(
    filesMode
      ? (filePlayer.current?.title ?? volumeLoader.loaded?.label ?? "Audio files")
      : player.status === "loadingMetadata"
      ? "Looking up album…"
      : player.status === "noDisc"
        ? isReadingDisc
          ? "Reading disc…"
          : "No disc"
        : "Unknown disc",
  );
</script>

<!-- Both read the now playing store, so they follow whichever player is showing. -->
<NowPlaying controls={mediaKeyControls} />
<LastFmScrobbler />
<CoverTheme coverUrl={filesMode ? undefined : player.metadata?.coverUrl} reading={!filesMode && isReadingDisc} />
<FileDrop onfiles={(paths) => filePlayer.enqueue(paths)} />
<!-- Only the main window checks on launch; the settings window checks when About is opened. -->
<UpdateNotification
  enabled={settings.checkForUpdatesOnLaunch}
  currentVersion={APP_VERSION}
  dismissedVersion={settings.dismissedUpdateVersion}
  rememberDismissedVersion={(version) => (settings.dismissedUpdateVersion = version)}
  openReleasePage={openUrl}
/>

<svelte:window onkeydown={onWindowKeydown} />

{#snippet windowsControls()}
  <WindowControls api={tauriWindowControls()} />
{/snippet}

<PlayerView
  metadata={filesMode ? null : player.metadata}
  message={albumPlaceholder}
  busy={!filesMode && isReadingDisc}
  track={currentTrack}
  coverless={filesMode}
  {rows}
  listKey={trackListKey}
  currentTrackNumber={currentRowNumber}
  playing={isSounding}
  transportDisabled={isTransportDisabled}
  canPrevious={isActive}
  canNext={nowPlaying.playback.canNext}
  positionSeconds={nowPlaying.playback.positionSeconds}
  durationSeconds={nowPlaying.playback.durationSeconds}
  seekDisabled={isTransportDisabled || !isActive}
  showPlaylist={!isNothingToShow}
  bind:playlistVisible
  bind:volume={settings.volume}
  bind:coverOpen={isCoverOpen}
  visualiserEnabled={settings.visualiserEnabled}  visualiserId={settings.visualiserId}
  {visualiserOnly}
  readWaveform={(target) => active.readWaveform(target)}
  {titlebar}
  windowControls={titlebar === "windows" ? windowsControls : undefined}
  onplayrow={({ key }) => playRow(key)}
  onprevious={() => void active.previous()}
  onplaypause={() => void active.playPause()}
  onnext={() => void active.next()}
  canEject={isEjectOffered}
  ejecting={discEjector.ejecting}
  oneject={() => void discEjector.eject()}
  onseek={(seconds) => void active.seek(seconds)}
  onsettings={() => void openSettingsWindow()}
>
  {#snippet notices()}
    {#if active.interrupted}
      <InfoBox variant="warning" title="Audio output was interrupted">Press Play to continue.</InfoBox>
    {/if}
    {#if !filesMode && player.unreadableSectors > 0}
      <InfoBox variant="warning" title="Unreadable sectors">
        {player.unreadableSectors} sector{player.unreadableSectors === 1 ? "" : "s"} played as silence. The disc may
        be scratched or dirty.
      </InfoBox>
    {/if}
    {#if !filesMode && player.error}
      <InfoBox variant="error" title="Playback stopped" onClose={() => player.dismissError()}>{player.error}</InfoBox>
    {/if}
    <!-- Last, so the newest toast sits nearest the controls bar. -->
    <FadingNotificationArea {notifications} position="inline" label="Notifications" />
  {/snippet}
</PlayerView>
