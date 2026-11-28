<script lang="ts">
  import { openUrl } from "@tauri-apps/plugin-opener";
  import { onMount } from "svelte";
  import { Button, ControlGroup, ControlItemExpanded } from "svelte-akui";
  import { APP_VERSION } from "$lib/about/buildInfo";
  import { settings } from "$lib/settings/settings.svelte";
  import { UpdateCheck } from "$lib/updates/UpdateCheck.svelte";

  const updateCheck = new UpdateCheck({ currentVersion: APP_VERSION });

  // Opening this section is itself a request to check, whether or not launch checks are on.
  onMount(() => void updateCheck.run());

  /** The line under "Updates". */
  const statusText = $derived.by(() => {
    const { result, isChecking } = updateCheck;
    if (isChecking) return "Checking…";
    if (!result) return "";
    if (result.status === "update-available") return `Version ${result.latestVersion} is out.`;
    // The detail (`result.error`) is for logs; the user only needs to know it didn't work.
    if (result.status === "error") return "Couldn't check. Try again later.";
    return "You're up to date.";
  });

  const releaseUrl = $derived(updateCheck.result?.status === "update-available" ? updateCheck.result.releaseUrl : null);
</script>

<ControlGroup role="group">
  <ControlItemExpanded label="Updates" description={statusText} layout="horizontal" wrapperRole="listitem">
    {#if releaseUrl}
      <!-- A webview doesn't open links itself; hand the release page to the system browser. -->
      <Button class="update-button" variant="accent" label="Download" onclick={() => void openUrl(releaseUrl)} />
    {:else}
      <Button
        class="update-button"
        label="Check now"
        loading={updateCheck.isChecking}
        disabled={updateCheck.isChecking}
        onclick={() => void updateCheck.run()}
      />
    {/if}
  </ControlItemExpanded>
  <ControlItemExpanded
    label="Check for updates on launch"
    layout="horizontal"
    controlType="checkbox"
    wrapperRole="listitem"
    bind:checked={settings.checkForUpdatesOnLaunch}
  />
</ControlGroup>

<style>
  /* A fixed minimum so the button doesn't change size while it shows its spinner. */
  :global(.update-button) {
    min-width: 6rem;
  }
</style>
