<script module lang="ts">
  import { defineMeta } from "@storybook/addon-svelte-csf";
  import { UIRoot } from "svelte-akui";
  import SettingsWindow from "./SettingsWindow.svelte";

  // The real sections, so the settings live in this browser's `localStorage`. Links, the debug log button and
  // anything else that needs Tauri fail quietly or show their error text. About asks GitHub for updates.
  const { Story } = defineMeta({
    title: "SettingsWindow",
    component: SettingsWindow,
  });
</script>

<!-- The window's size when it opens (see `openSettingsWindow`). -->
<Story name="Window size" asChild>
  <div class="window">
    <UIRoot><SettingsWindow /></UIRoot>
  </div>
</Story>

<!-- Below `mobileBreakpoint`, so the sections become a drill-down list. -->
<Story name="Narrow" asChild>
  <div class="window narrow">
    <UIRoot><SettingsWindow /></UIRoot>
  </div>
</Story>

<style>
  .window {
    width: 640px;
    height: 520px;
    outline: 1px dashed color-mix(in srgb, currentColor 25%, transparent);
  }

  .window.narrow {
    width: 400px;
  }

  /* `Settings` is sized `height: 100%`, as in the app's layout. */
  .window :global(.akui-root) {
    height: 100%;
  }
</style>
