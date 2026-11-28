import { describe, expect, it } from "vitest";
import type { Notice } from "$lib/notifications/notifications.svelte";
import type { UpdateCheckResult } from "./checkForUpdate";
import { notifyUpdateOnLaunch } from "./notifyUpdateOnLaunch";

/** Runs a launch check that returns `result`, recording toasts, opened URLs, remembered versions and whether GitHub was asked. */
const run = async ({
  enabled = true,
  dismissedVersion = "",
  result,
}: {
  enabled?: boolean;
  dismissedVersion?: string;
  result: UpdateCheckResult;
}) => {
  const notices: Notice[] = [];
  const openedUrls: string[] = [];
  const rememberedVersions: string[] = [];
  let checked = false;
  await notifyUpdateOnLaunch({
    enabled,
    currentVersion: "0.1.0",
    dismissedVersion,
    rememberDismissedVersion: (version) => rememberedVersions.push(version),
    notify: (notice) => notices.push(notice),
    openReleasePage: (url) => void openedUrls.push(url),
    check: async () => {
      checked = true;
      return result;
    },
  });
  return { notices, openedUrls, rememberedVersions, checked };
};

const UPDATE: UpdateCheckResult = {
  status: "update-available",
  latestVersion: "0.2.0",
  releaseName: "v0.2.0",
  releaseUrl: "https://example.test/release",
};

describe("notifyUpdateOnLaunch", () => {
  it("does nothing when turned off", async () => {
    const { checked, notices } = await run({ enabled: false, result: UPDATE });
    expect(checked).toBe(false);
    expect(notices).toEqual([]);
  });

  it("shows a toast whose action opens the release", async () => {
    const { notices, openedUrls } = await run({ result: UPDATE });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ message: "New version available", actionLabel: "Download" });
    expect(notices[0].title).toBeUndefined();
    await notices[0].onAction?.();
    expect(openedUrls).toEqual(["https://example.test/release"]);
  });

  it("remembers the version when the toast is closed", async () => {
    const { notices, rememberedVersions } = await run({ result: UPDATE });
    notices[0].onDismiss?.();
    expect(rememberedVersions).toEqual(["0.2.0"]);
  });

  it("skips a version the user already closed, but not a newer one", async () => {
    expect((await run({ dismissedVersion: "0.2.0", result: UPDATE })).notices).toEqual([]);
    expect((await run({ dismissedVersion: "0.1.5", result: UPDATE })).notices).toHaveLength(1);
  });

  it("stays quiet when up to date or when the check fails", async () => {
    expect((await run({ result: { status: "up-to-date", latestVersion: "0.1.0" } })).notices).toEqual([]);
    expect((await run({ result: { status: "error", error: "offline" } })).notices).toEqual([]);
  });
});
