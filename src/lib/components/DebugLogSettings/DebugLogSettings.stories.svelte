<script module lang="ts">
  import { defineMeta } from "@storybook/addon-svelte-csf";
  import { UIRoot } from "svelte-akui";
  import DebugLogSettings from "./DebugLogSettings.svelte";

  // The button needs Tauri, so in Storybook it shows the error text when pressed.
  const { Story } = defineMeta({
    title: "DebugLogSettings",
    component: DebugLogSettings,
  });
</script>

<Story name="Default" asChild>
  <UIRoot><DebugLogSettings /></UIRoot>
</Story>
