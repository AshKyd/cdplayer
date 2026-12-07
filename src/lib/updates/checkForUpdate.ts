/** The repository whose GitHub releases are the app's published versions. */
export const RELEASES_REPOSITORY = "AshKyd/cdplayer";

/**
 * Where "Download" sends people. The website's download page picks the right build for their OS,
 * which a GitHub release page full of assets doesn't.
 */
export const DOWNLOAD_PAGE_URL = "https://cdplayer.app/download";

/** GitHub can be slow; nothing waits on this, but a stuck request shouldn't spin forever. */
const REQUEST_TIMEOUT_MS = 10_000;

/** A version split into numbers, plus any pre-release label ("beta.1"). */
interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  preRelease: string;
}

/** What a check found. `error` is a message for the user. */
export type UpdateCheckResult =
  | { status: "update-available"; latestVersion: string; releaseUrl: string; releaseName: string }
  | { status: "up-to-date"; latestVersion: string | null }
  | { status: "error"; error: string };

interface Options {
  /** The running app's version, e.g. `APP_VERSION`. */
  currentVersion: string;
  /** "owner/name". Defaults to `RELEASES_REPOSITORY`. */
  repository?: string;
  /** Tests pass a fake. */
  fetcher?: typeof fetch;
}

/** The parts of GitHub's release JSON that we read. */
interface GitHubRelease {
  tag_name?: string;
  name?: string | null;
}

/**
 * Reads "1.2.3", "v1.2.3", "app-v1.2.3" or "1.2.3-beta.1". Tags are matched loosely because release tools
 * prefix them differently (tauri-action uses "app-v"). `null` when there is no version in it.
 */
export const parseVersion = (text: string): ParsedVersion | null => {
  const [, major, minor, patch, preRelease = ""] = text.match(/(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/) ?? [];
  if (major === undefined) return null;
  return { major: Number(major), minor: Number(minor), patch: Number(patch), preRelease };
};

/**
 * Below zero when `a` is older than `b`, above when newer, 0 when equal. Follows semver's main rule:
 * a pre-release ("1.0.0-beta") is older than the release it leads to ("1.0.0"). Pre-release labels are
 * compared as plain text, which is enough to tell "beta.1" from "beta.2".
 */
export const compareVersions = (a: ParsedVersion, b: ParsedVersion): number => {
  const numberDifference = [a.major - b.major, a.minor - b.minor, a.patch - b.patch].find((difference) => difference !== 0);
  if (numberDifference) return numberDifference;
  if (a.preRelease === b.preRelease) return 0;
  if (!a.preRelease) return 1;
  if (!b.preRelease) return -1;
  return a.preRelease.localeCompare(b.preRelease, undefined, { numeric: true });
};

/** True when `candidate` is a newer version than `current`. Unreadable versions are never newer. */
export const isNewerVersion = (candidate: string, current: string): boolean => {
  const [parsedCandidate, parsedCurrent] = [parseVersion(candidate), parseVersion(current)];
  if (!parsedCandidate || !parsedCurrent) return false;
  return compareVersions(parsedCandidate, parsedCurrent) > 0;
};

/**
 * Asks GitHub for the repository's latest release and compares it with `currentVersion`.
 *
 * Uses the webview's own `fetch`: GitHub's API allows any origin (CORS), so no Tauri plugin is needed.
 * `/releases/latest` already skips drafts and pre-releases, so testers on a beta aren't nagged by older
 * stable builds, and stable users aren't offered betas. A 404 means the repository has no releases yet.
 * Never throws.
 */
export const checkForUpdate = async ({
  currentVersion,
  repository = RELEASES_REPOSITORY,
  fetcher = fetch,
}: Options): Promise<UpdateCheckResult> => {
  const response = await fetcher(`https://api.github.com/repos/${repository}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  }).catch((error: unknown) => error as Error);

  // Messages are shown to the user, so they don't name the host.
  if (response instanceof Error) return { status: "error", error: "Couldn't connect. Check your internet connection." };
  if (response.status === 404) return { status: "up-to-date", latestVersion: null };
  if (!response.ok) return { status: "error", error: `The update server returned an error (${response.status}).` };

  const release = (await response.json().catch(() => null)) as GitHubRelease | null;
  const tag = release?.tag_name ?? "";
  const latestVersion = parseVersion(tag);
  if (!release || !latestVersion) return { status: "error", error: "The latest release has no version number." };

  const latestVersionText = `${latestVersion.major}.${latestVersion.minor}.${latestVersion.patch}${latestVersion.preRelease ? `-${latestVersion.preRelease}` : ""}`;
  if (!isNewerVersion(tag, currentVersion)) return { status: "up-to-date", latestVersion: latestVersionText };

  return {
    status: "update-available",
    latestVersion: latestVersionText,
    releaseUrl: DOWNLOAD_PAGE_URL,
    releaseName: release.name || tag,
  };
};
