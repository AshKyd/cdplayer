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

<!-- Laid out like the app's main window on Windows: the buttons in the top right corner, over the page. -->
<Story name="Windows" asChild parameters={{ layout: "fullscreen" }}>
  <UIRoot>
    <div class="window">
      <div class="controls windows"><WindowControls platform="windows" api={fakeApi} snapLayouts={false} /></div>
      <p>Hover and press the buttons. Click outside the frame to see them dim as an inactive window.</p>
      <ul>
        {#each actions as { id, action } (id)}
          <li>{action}</li>
        {/each}
      </ul>
    </div>
  </UIRoot>
</Story>

<!-- Laid out like the app's main window on macOS: traffic lights in the top left corner, over the page. -->
<Story name="Mac" asChild parameters={{ layout: "fullscreen" }}>
  <UIRoot>
    <div class="window">
      <div class="controls mac"><WindowControls platform="mac" api={fakeApi} /></div>
      <p>Hover the traffic lights to reveal glyphs, or click outside the frame to see them dim.</p>
      <ul>
        {#each actions as { id, action } (id)}
          <li>{action}</li>
        {/each}
      </ul>
    </div>
  </UIRoot>
</Story>

<!-- Decorative preview (no `api`), as embedded on cdplayer.app over the dark visualiser. -->
<Story name="Embed previews" asChild>
  <UIRoot>
    <div class="previews">
      <div class="preview-frame">
        <div class="controls mac"><WindowControls platform="mac" /></div>
        <span class="label">macOS (default)</span>
      </div>
      <div class="preview-frame">
        <div class="controls windows"><WindowControls platform="windows" /></div>
        <span class="label">Windows</span>
      </div>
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
  }

  .controls.windows {
    top: 0;
    right: 0;
  }

  .controls.mac {
    top: 0.65rem;
    left: 0.85rem;
  }

  .previews {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
    gap: 1rem;
  }

  .preview-frame {
    position: relative;
    display: grid;
    place-items: center;
    height: 8rem;
    border-radius: 14px;
    background: #0d1017;
    --window-controls-fg: #fff;
  }

  .label {
    font-size: 0.85rem;
    color: rgb(255 255 255 / 0.72);
  }
</style>
