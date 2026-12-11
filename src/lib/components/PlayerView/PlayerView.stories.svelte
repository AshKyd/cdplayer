<script module lang="ts">
  import { defineMeta } from "@storybook/addon-svelte-csf";
  import { InfoBox, UIRoot } from "svelte-akui";
  import FadingNotificationArea from "$lib/components/FadingNotificationArea/FadingNotificationArea.svelte";
  import type { TrackRow } from "$lib/components/TrackTable/trackRows";
  import type { DiscMetadata } from "$lib/metadata/types";
  import { Notifications } from "$lib/notifications/notifications.svelte";
  import PlayerView from "./PlayerView.svelte";

  const { Story } = defineMeta({ title: "PlayerView" });

  const disc: DiscMetadata = {
    discId: "story-disc",
    releaseId: "",
    album: "Sample Album",
    artist: "Sample Artist",
    year: "2024",
    tracks: [],
    coverUrl: null,
  };

  const rows: TrackRow[] = Array.from({ length: 14 }, (_, index) => ({
    key: String(index + 1),
    number: index + 1,
    title: `Track ${index + 1}`,
    artist: "Sample Artist",
    duration: "4:05",
    playable: true,
  }));
</script>

<script lang="ts">
  const notifications = new Notifications();

  /** Adds the file player's slow-read toast. Press it again to see the stack grow. */
  const addToast = () =>
    notifications.notify({
      variant: "warning",
      title: "Paused Track 3",
      message: "The disc took too long to read. Press Play to try again.",
    });

  let showError = $state(true);
</script>

<!--
  The notices stack floats above the controls bar, over the playlist and the visualiser (a black box here; butterchurn
  always draws on black). Toasts time out after 10 seconds.
-->
<Story name="Notices" asChild>
  <UIRoot>
    <p class="tools">
      <button type="button" onclick={addToast}>Add toast</button>
      <label><input type="checkbox" bind:checked={showError} /> "Playback stopped" banner</label>
    </p>
    <div class="window">
      <div class="fake-visualiser"></div>
      <PlayerView
        metadata={disc}
        {rows}
        listKey="story"
        currentTrackNumber={3}
        externalVisualiser
        contained
        positionSeconds={92}
        durationSeconds={245}
        canNext
      >
        {#snippet notices()}
          {#if showError}
            <InfoBox variant="error" title="Playback stopped" onClose={() => (showError = false)}>
              the drive is not responding
            </InfoBox>
          {/if}
          <FadingNotificationArea {notifications} position="inline" label="Notifications" />
        {/snippet}
      </PlayerView>
    </div>
  </UIRoot>
</Story>

<style>
  .tools {
    display: flex;
    align-items: center;
    gap: 1rem;
    font-size: 0.75rem;
  }

  /* The main window's default size. */
  .window {
    position: relative;
    width: 800px;
    height: 600px;
    overflow: hidden;
  }

  .fake-visualiser {
    position: absolute;
    inset: 0;
    background: black;
  }
</style>
