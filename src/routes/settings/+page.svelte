<script lang="ts">
  import { openUrl } from "@tauri-apps/plugin-opener";
  import { ControlGroup, ControlItemExpanded, Settings, type SettingsSection } from "svelte-akui";
  import AboutSettings from "$lib/components/AboutSettings/AboutSettings.svelte";
  import LastFmSettings from "$lib/components/LastFmSettings/LastFmSettings.svelte";
  import VisualiserSettings from "$lib/components/VisualiserSettings/VisualiserSettings.svelte";
  import { settings } from "$lib/settings/settings.svelte";

  const MUSICBRAINZ_URL = "https://musicbrainz.org";

  const sections: SettingsSection[] = [
    { id: "general", label: "General", icon: "gear", children: general },
    { id: "visualisations", label: "Visualisations", icon: "soundwave", children: visualisations },
    { id: "lastfm", label: "Last.fm", icon: "music-note-list", children: lastFm },
    { id: "about", label: "About", icon: "info-circle", children: about },
  ];
</script>

{#snippet musicBrainzDescription()}
  Finds track names and cover art by sending the disc's ID to
  <!-- A webview doesn't open links itself; hand it to the system browser. -->
  <a
    href={MUSICBRAINZ_URL}
    onclick={(event) => {
      event.preventDefault();
      event.stopPropagation();
      void openUrl(MUSICBRAINZ_URL);
    }}>MusicBrainz</a
  >. Applies the next time a disc is read.
{/snippet}

{#snippet general()}
  <ControlGroup role="group">
    <ControlItemExpanded
      label="Look up discs on MusicBrainz"
      descriptionSnippet={musicBrainzDescription}
      layout="horizontal"
      controlType="checkbox"
      wrapperRole="listitem"
      bind:checked={settings.musicBrainzEnabled}
    />
    <ControlItemExpanded
      label="Play when a disc is inserted"
      description="Starts the first track as soon as the disc has been read."
      layout="horizontal"
      controlType="checkbox"
      wrapperRole="listitem"
      bind:checked={settings.autoplayEnabled}
    />
    <ControlItemExpanded
      label="Tint with the album colours"
      description="Colours the app and the player's glass with the album cover. Off, the app keeps the default blue."
      layout="horizontal"
      controlType="checkbox"
      wrapperRole="listitem"
      bind:checked={settings.controlsTintEnabled}
    />
  </ControlGroup>
{/snippet}

{#snippet visualisations()}
  <VisualiserSettings />
{/snippet}

{#snippet lastFm()}
  <LastFmSettings />
{/snippet}

{#snippet about()}
  <AboutSettings />
{/snippet}

<!-- The window opens at 640 px: wide enough for the tab column, so only the narrowest sizes use the drill-down layout. -->
<Settings {sections} title="Settings" size="large" padding="m" mobileBreakpoint={480} />
