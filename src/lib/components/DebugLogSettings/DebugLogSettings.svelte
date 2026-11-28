<script lang="ts">
  import { revealItemInDir } from "@tauri-apps/plugin-opener";
  import { Button, ControlGroup, ControlItemExpanded } from "svelte-akui";
  import { formatLogValue } from "$lib/debugLog/debugLog";
  import { debugLogPath, fileManagerName } from "./debugLogPath";

  const fileManager = fileManagerName(navigator.userAgent);
  const description = `Shows the log file in ${fileManager}. Send it to us if something goes wrong. A new log starts each time the app opens; the last one is kept beside it.`;

  /** Shown in place of the description when the file can't be shown. The settings window has no toasts. */
  let revealError = $state("");

  const showDebugLog = async () => {
    revealError = "";
    await revealItemInDir(await debugLogPath()).catch((error: unknown) => {
      console.error(`[debug-log] ${JSON.stringify({ message: "Could not show the log", error: formatLogValue(error) })}`);
      revealError = `Couldn't open ${fileManager}. Try again, or restart the app.`;
    });
  };
</script>

<ControlGroup role="group">
  <ControlItemExpanded
    label="Debug log"
    description={revealError || description}
    layout="horizontal"
    wrapperRole="listitem"
  >
    <Button label="Show debug log" onclick={() => void showDebugLog()} />
  </ControlItemExpanded>
</ControlGroup>
