<script module lang="ts">
  import { defineMeta } from "@storybook/addon-svelte-csf";
  import { UIRoot } from "svelte-akui";
  import WindowControls from "./WindowControls.svelte";
  import type { WindowControlsApi } from "../../window/windowControls";

  const { Story } = defineMeta({
    title: "WindowControls",
    component: WindowControls,
  });
</script>

<script lang="ts">
  /** What the buttons asked the window to do, newest first. */
  let actions = $state<{ id: number; action: string }[]>([]);
  let nextId = 0;
  let maximized = $state(false);
  let notifyMaximized: (value: boolean) => void = () => {};

  const record = (action: string) => {
    actions = [{ id: nextId++, action }, ...actions].slice(0, 5);
  };

  /** Stands in for the Tauri window: no overlay, so the maximise button's own click and hover are used. */
  const fakeApi: WindowControlsApi = {
    minimize: async () => record("minimise"),
    toggleMaximize: async () => {
      maximized = !maximized;
      notifyMaximized(maximized);
      record(maximized ? "maximise" : "restore");
    },
    close: async () => record("close"),
    watchMaximized: async (onChange) => {
      notifyMaximized = onChange;
      onChange(maximized);
      return () => (notifyMaximized = () => {});
    },
    snapOverlay: {
      setBounds: async () => {},
      remove: async () => {},
      listen: async () => () => {},
    },
  };
</script>

<!-- Laid out like the app's main window: the buttons in the top right corner, over the page. -->
<Story name="Interactive" asChild parameters={{ layout: "fullscreen" }}>
  <UIRoot>
    <div class="window">
      <div class="controls"><WindowControls api={fakeApi} snapLayouts={false} /></div>
      <p>Hover and press the buttons. Click outside the frame to see them dim as an inactive window.</p>
      <ul>
        {#each actions as { id, action } (id)}
          <li>{action}</li>
        {/each}
      </ul>
    </div>
  </UIRoot>
</Story>

<style>
  .window {
    position: relative;
    height: 100vh;
    padding: 3rem 1rem 1rem;
    box-sizing: border-box;
  }

  .controls {
    position: absolute;
    top: 0;
    right: 0;
  }
</style>
