// Pure helpers for `release.ts`, kept apart so they can be tested without git, gh, xcrun or real builds.

import { dmgFolder } from "../notariseMac/notariseMacUtils.ts";

/** Platforms every release ships. `collect` stops if one is missing (unless `--partial`). */
export const requiredReleasePlatforms = ["macos-universal", "windows-x64", "windows-arm64"] as const;

/** Platforms added when built, but not required yet: `collect` lists them as missing and carries on. */
export const optionalReleasePlatforms = ["linux-arm64", "linux-x64"] as const;

/** Folder that holds each version's assets and notes: `release/v1.2.3/assets`, `release/v1.2.3/notes.md`. */
export const releaseFolder = "release";

export const versionTag = (version: string) => `v${version}`;

export const releasePaths = (version: string) => {
  const versionFolder = `${releaseFolder}/${versionTag(version)}`;
  return { versionFolder, assetsFolder: `${versionFolder}/assets`, notesPath: `${versionFolder}/notes.md` };
};

// ── Version sync ─────────────────────────────────────────────────────────────

/**
 * Sets the `[package]` version in `Cargo.toml`. Only the first top-level `version = "…"` line is changed:
 * dependency versions are written inline (`{ version = "2" }`), so they never start a line.
 */
export const setCargoTomlVersion = (cargoToml: string, version: string) => {
  const versionLine = /^version = "[^"]*"$/m;
  if (!versionLine.test(cargoToml)) throw new Error('Cargo.toml has no `version = "…"` line.');
  return cargoToml.replace(versionLine, `version = "${version}"`);
};

/**
 * Sets this crate's version in `Cargo.lock`, so the first build after a bump doesn't leave the lockfile changed.
 * The crate's entry is a `name = "…"` line followed directly by its `version = "…"` line.
 */
export const setCargoLockVersion = (cargoLock: string, version: string, crateName = "cdplayer") => {
  const crateEntry = new RegExp(`(^name = "${crateName}"\\nversion = )"[^"]*"`, "m");
  if (!crateEntry.test(cargoLock)) throw new Error(`Cargo.lock has no entry for ${crateName}.`);
  return cargoLock.replace(crateEntry, `$1"${version}"`);
};

// ── Asset names ──────────────────────────────────────────────────────────────

/** Bundle file endings, and the ending each gets in its release name. */
const assetEndings = [
  { sourceEnding: ".dmg", assetEnding: ".dmg" },
  { sourceEnding: ".deb", assetEnding: ".deb" },
  { sourceEnding: ".rpm", assetEnding: ".rpm" },
  { sourceEnding: ".AppImage", assetEnding: ".AppImage" },
  { sourceEnding: "-setup.exe", assetEnding: "-setup.exe" },
];

/**
 * The release name for a built bundle, or `undefined` if the file isn't a bundle of this version.
 *
 * Tauri names bundles differently per format (`cdplayer_1.2.3_arm64.deb`, `cdplayer-1.2.3-1.aarch64.rpm`,
 * `cdplayer_1.2.3_x64-setup.exe`), so every asset is renamed to `cdplayer_<version>_<platform><ending>`.
 * The platform comes from the folder (`build-out/linux-arm64/…`), not the file name.
 * Each build clears its own `build-out` folder, but a platform that wasn't rebuilt still holds an earlier
 * version, so files without this version in their name are skipped.
 */
export const assetNameFor = ({ path, version }: { path: string; version: string }) => {
  const fileName = path.split("/").at(-1) ?? "";
  const isThisVersion = fileName.includes(`_${version}_`) || fileName.includes(`-${version}-`);
  const ending = assetEndings.find(({ sourceEnding }) => fileName.endsWith(sourceEnding));
  if (!isThisVersion || !ending) return undefined;

  const platform = path.startsWith(`${dmgFolder}/`) ? "macos-universal" : path.match(/^build-out\/([^/]+)\//)?.[1];
  if (!platform) return undefined;
  return `cdplayer_${version}_${platform}${ending.assetEnding}`;
};

/** Platforms with no asset, split into required and optional, so a release isn't published with a build quietly missing. */
export const findMissingPlatforms = (assetNames: string[]) => {
  const isMissing = (platform: string) => !assetNames.some((name) => name.includes(`_${platform}`));
  return {
    missingRequired: requiredReleasePlatforms.filter(isMissing),
    missingOptional: optionalReleasePlatforms.filter(isMissing),
  };
};

/** `SHA256SUMS` in the format `shasum -a 256 -c` reads: `<hash>  <name>` per line. */
export const formatChecksums = (checksums: { name: string; sha256: string }[]) =>
  checksums
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map(({ name, sha256 }) => `${sha256}  ${name}\n`)
    .join("");

// ── Release notes ────────────────────────────────────────────────────────────

/** Commit prefixes that go in the notes. Others (`chore:`, `docs:`, `test:`, `refactor:`, `style:`) are left out. */
const noteSections = [
  { prefix: "feat", heading: "Features" },
  { prefix: "bug", heading: "Fixes" },
];

const capitaliseFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Markdown release notes from commit subjects, grouped by type prefix (see AGENTS.md "Commits").
 * Without a previous tag the commits are the whole history, so the notes just say it's the first release.
 */
export const buildReleaseNotes = ({ subjects, previousTag }: { subjects: string[]; previousTag?: string }) => {
  if (!previousTag) return "First release.\n";

  const sections = noteSections
    .map(({ prefix, heading }) => ({
      heading,
      lines: subjects
        .map((subject) => subject.match(new RegExp(`^${prefix}(?:\\([^)]*\\))?!?:\\s*(.+)$`))?.[1])
        .filter((text): text is string => Boolean(text))
        .map((text) => `- ${capitaliseFirst(text)}`),
    }))
    .filter(({ lines }) => lines.length);

  if (!sections.length) return `No feature or fix commits since ${previousTag}.\n`;
  return `${sections.map(({ heading, lines }) => `## ${heading}\n\n${lines.join("\n")}\n`).join("\n")}`;
};

/** Where people should download the app. GitHub release pages go stale, so every release points here. */
export const downloadPageUrl = "https://cdplayer.app/download";

/**
 * The footer every release ends with: a horizontal rule, then a link to the download page.
 * The website strips everything from the last horizontal rule on, so keep the footer below one.
 */
export const releaseNotesFooter = `---\n\nDownload CD Player from [cdplayer.app/download](${downloadPageUrl}) for the most up to date version.\n`;

/**
 * Adds `releaseNotesFooter` to the notes, unless they already end with it.
 * Run at `collect` (so it shows while editing) and again at `publish` (so a hand edit can't drop it).
 */
export const withDownloadFooter = (notes: string) => {
  const body = notes.trimEnd();
  if (body.endsWith(releaseNotesFooter.trimEnd())) return `${body}\n`;
  return `${body}\n\n${releaseNotesFooter}`;
};

// ── Requested version ────────────────────────────────────────────────────────

/** `1.2.3`, or a prerelease such as `1.2.3-beta.1`. Captures the three numbers and the prerelease part. */
const exactVersion = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/**
 * Orders two exact versions: negative when `first` is older. Equal numbers put a prerelease before its release
 * (`1.2.0-beta.1` < `1.2.0`); two prereleases are compared with numeric collation, so `beta.2` < `beta.10`.
 */
export const compareVersions = (first: string, second: string) => {
  const [, ...firstParts] = first.match(exactVersion) ?? [];
  const [, ...secondParts] = second.match(exactVersion) ?? [];
  const numberOrder = [0, 1, 2]
    .map((index) => Number(firstParts[index]) - Number(secondParts[index]))
    .find((difference) => difference !== 0);
  if (numberOrder) return numberOrder;

  const [firstPrerelease, secondPrerelease] = [firstParts[3], secondParts[3]];
  if (firstPrerelease === secondPrerelease) return 0;
  if (!firstPrerelease) return 1;
  if (!secondPrerelease) return -1;
  return firstPrerelease.localeCompare(secondPrerelease, "en", { numeric: true });
};

/**
 * The version to release, typed by hand: `npm run release:bump -- 1.2.0`. A leading `v` is dropped, since the tag
 * has one. Keywords such as `patch` are refused, so the version is always chosen on purpose, and it must be newer
 * than the current one, so a tag is never reused or a release made older.
 */
export const parseRequestedVersion = ({ requested = "", current }: { requested?: string; current: string }) => {
  const version = requested.trim().replace(/^v/, "");
  if (!version) throw new Error(`Give the version to release, for example \`npm run release:bump -- 1.2.3\`. The current version is ${current}.`);
  if (!exactVersion.test(version)) throw new Error(`"${requested}" is not a version. Use the form 1.2.3 (or 1.2.3-beta.1).`);
  if (compareVersions(version, current) <= 0) throw new Error(`${version} is not newer than the current version, ${current}.`);
  return version;
};

// ── Preflight ────────────────────────────────────────────────────────────────

/** Problems that must be fixed before bumping the version. Empty when it's safe to go. */
export const findPreflightProblems = ({
  gitStatus,
  branch,
  releaseBranch = "main",
}: {
  /** Output of `git status --porcelain`. */
  gitStatus: string;
  branch: string;
  releaseBranch?: string;
}) =>
  [
    gitStatus.trim() && "The working tree has uncommitted changes. Commit or stash them first.",
    branch !== releaseBranch && `On branch ${branch}. Releases are cut from ${releaseBranch}.`,
  ].filter((problem): problem is string => Boolean(problem));
