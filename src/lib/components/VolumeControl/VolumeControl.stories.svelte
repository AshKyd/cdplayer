<script module lang="ts">
  import { defineMeta } from "@storybook/addon-svelte-csf";
  import { UIRoot } from "svelte-akui";
  import VolumeControl from "./VolumeControl.svelte";

  const { Story } = defineMeta({
    title: "VolumeControl",
    component: VolumeControl,
  });
</script>

<script lang="ts">
  let volume = $state(0.7);
</script>

<!-- Pushed down so the slider has room to open upwards. -->
<Story name="Interactive" asChild>
  <UIRoot>
    <div class="stage">
      <VolumeControl bind:volume />
      <span>Volume {Math.round(volume * 100)}% · scroll over the button, or click it</span>
    </div>
  </UIRoot>
</Story>

<Story name="Muted" asChild>
  <UIRoot>
    <div class="stage"><VolumeControl volume={0} /></div>
  </UIRoot>
</Story>

<style>
  .stage {
    display: flex;
    gap: 1rem;
    align-items: center;
    padding-top: 12rem;
  }
</style>
