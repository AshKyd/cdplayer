<script module lang="ts">
  import { defineMeta } from "@storybook/addon-svelte-csf";
  import { UIRoot } from "svelte-akui";
  import PlayerView from "$lib/components/PlayerView/PlayerView.svelte";
  import type { DiscMetadata } from "$lib/metadata/types";
  import type { UpdateCheckResult } from "$lib/updates/checkForUpdate";
  import UpdateNotification from "./UpdateNotification.svelte";

  const { Story } = defineMeta({ title: "UpdateNotification" });

  const disc: DiscMetadata = {
    discId: "group-therapy",
    releaseId: "",
    album: "Group Therapy",
    artist: "Above & Beyond",
    year: "2011",
    tracks: [],
    coverUrl: null,
  };

  /** Always finds a newer release, so the toast shows without asking GitHub. */
  const fakeCheck = async (): Promise<UpdateCheckResult> => ({
    status: "update-available",
    latestVersion: "99.0.0",
    releaseUrl: "https://example.com/releases/99.0.0",
    releaseName: "99.0.0",
  });
</script>

<script lang="ts">
  /** Bumped by "Show again": remounting the component runs its launch check, and so the toast, again. */
  let mountCount = $state(0);
  let lastEvent = $state("");
</script>

<!--
  The player over a black box standing in for the visualiser (butterchurn always draws on black), with the
  toast in the top-right corner as on the main page. The toast times out after 10 seconds.
-->
<Story name="Over the player" asChild>
  <UIRoot>
    <p class="tools">
      <button type="button" onclick={() => mountCount++}>Show again</button>
      <span>Last event: {lastEvent || "none"}</span>
    </p>
    <div class="window">
      <div class="fake-visualiser"></div>
      <PlayerView metadata={disc} externalVisualiser contained positionSeconds={92} durationSeconds={245} canNext />
      {#key mountCount}
        <UpdateNotification
          enabled
          currentVersion="1.0.0"
          dismissedVersion=""
          rememberDismissedVersion={(version) => (lastEvent = `dismissed ${version}`)}
          openReleasePage={(url) => void (lastEvent = `download ${url}`)}
          check={fakeCheck}
        />
      {/key}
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

  /* The main window's default size. Transformed so the toast's fixed position is relative to this box. */
  .window {
    position: relative;
    width: 800px;
    height: 600px;
    transform: translateZ(0);
    overflow: hidden;
  }

  .fake-visualiser {
    position: absolute;
    inset: 0;
    background: black;
  }
</style>
