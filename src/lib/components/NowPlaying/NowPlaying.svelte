<script lang="ts">
  import { onMount } from "svelte";
  import { nowPlaying } from "$lib/nowPlaying/nowPlaying.svelte";
  import { NowPlayingBridge, nowPlayingState, type NowPlayingControls } from "./NowPlayingBridge";

  interface Props {
    /** What the media keys do. Called at the moment of the key press, so it can pick the player then. */
    controls: NowPlayingControls;
  }

  let { controls }: Props = $props();

  /** Made on mount, since it needs the browser's `navigator.mediaSession`. */
  let bridge = $state.raw<NowPlayingBridge>();

  onMount(() => {
    bridge = new NowPlayingBridge({ controls });
    return () => bridge?.clear();
  });

  $effect(() => bridge?.update(nowPlayingState(nowPlaying)));
</script>
