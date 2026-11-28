import { describe, expect, it } from "vitest";
import { checkForUpdate, isNewerVersion, parseVersion } from "./checkForUpdate";

/** A fake `fetch` that answers every request with `body` and `status`, and records the URLs asked for. */
const makeFetcher = ({ status = 200, body = {} as unknown } = {}) => {
  const urls: string[] = [];
  const fetcher = (async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { fetcher, urls };
};

describe("parseVersion", () => {
  it("reads plain, prefixed and pre-release tags", () => {
    expect(parseVersion("1.2.3")).toEqual({ major: 1, minor: 2, patch: 3, preRelease: "" });
    expect(parseVersion("v1.2.3")).toEqual({ major: 1, minor: 2, patch: 3, preRelease: "" });
    expect(parseVersion("app-v0.10.0")).toEqual({ major: 0, minor: 10, patch: 0, preRelease: "" });
    expect(parseVersion("v2.0.0-beta.1")).toEqual({ major: 2, minor: 0, patch: 0, preRelease: "beta.1" });
  });

  it("returns null when there is no version", () => {
    expect(parseVersion("nightly")).toBeNull();
  });
});

describe("isNewerVersion", () => {
  it("compares numbers, not text", () => {
    expect(isNewerVersion("0.10.0", "0.9.0")).toBe(true);
    expect(isNewerVersion("0.9.0", "0.10.0")).toBe(false);
  });

  it("is false for the same version", () => {
    expect(isNewerVersion("v0.1.0", "0.1.0")).toBe(false);
  });

  it("treats a pre-release as older than its release", () => {
    expect(isNewerVersion("1.0.0", "1.0.0-beta.2")).toBe(true);
    expect(isNewerVersion("1.0.0-beta.2", "1.0.0")).toBe(false);
    expect(isNewerVersion("1.0.0-beta.10", "1.0.0-beta.2")).toBe(true);
  });

  it("is false when either side can't be read", () => {
    expect(isNewerVersion("nightly", "0.1.0")).toBe(false);
  });
});

describe("checkForUpdate", () => {
  it("asks for the repository's latest release", async () => {
    const { fetcher, urls } = makeFetcher({ body: { tag_name: "v0.1.0" } });
    await checkForUpdate({ currentVersion: "0.1.0", repository: "owner/name", fetcher });
    expect(urls).toEqual(["https://api.github.com/repos/owner/name/releases/latest"]);
  });

  it("reports a newer release", async () => {
    const { fetcher } = makeFetcher({
      body: { tag_name: "v0.2.0", name: "Spring", html_url: "https://github.com/owner/name/releases/tag/v0.2.0" },
    });
    expect(await checkForUpdate({ currentVersion: "0.1.0", fetcher })).toEqual({
      status: "update-available",
      latestVersion: "0.2.0",
      releaseName: "Spring",
      releaseUrl: "https://github.com/owner/name/releases/tag/v0.2.0",
    });
  });

  it("is up to date when the release is the same or older", async () => {
    const { fetcher } = makeFetcher({ body: { tag_name: "v0.1.0" } });
    expect(await checkForUpdate({ currentVersion: "0.1.0", fetcher })).toEqual({ status: "up-to-date", latestVersion: "0.1.0" });
  });

  it("is up to date when there are no releases", async () => {
    const { fetcher } = makeFetcher({ status: 404, body: { message: "Not Found" } });
    expect(await checkForUpdate({ currentVersion: "0.1.0", fetcher })).toEqual({ status: "up-to-date", latestVersion: null });
  });

  it("reports a failed request", async () => {
    const { fetcher } = makeFetcher({ status: 403 });
    expect(await checkForUpdate({ currentVersion: "0.1.0", fetcher })).toEqual({
      status: "error",
      error: "The update server returned an error (403).",
    });
  });

  it("reports a network error without throwing", async () => {
    const fetcher = (async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch;
    expect(await checkForUpdate({ currentVersion: "0.1.0", fetcher })).toEqual({
      status: "error",
      error: "Couldn't connect. Check your internet connection.",
    });
  });

  it("reports a release with no version in its tag", async () => {
    const { fetcher } = makeFetcher({ body: { tag_name: "nightly" } });
    expect((await checkForUpdate({ currentVersion: "0.1.0", fetcher })).status).toBe("error");
  });
});
