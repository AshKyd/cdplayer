// Pure helpers for `release.ts`, kept apart so they can be tested without git, gh, xcrun or real builds.

import { dmgFolder } from "../notariseMac/notariseMacUtils.ts";

/** Every platform a release should ship. `collect` stops if one is missing (unless `--partial`). */
export const releasePlatforms = ["macos-universal", "linux-arm64", "linux-x64", "windows-x64", "windows-arm64"] as const;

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
 * `build-out` keeps bundles from earlier versions, so files without this version in their name are skipped.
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

/** Platforms with no asset, so a release isn't published with a build quietly missing. */
export const findMissingPlatforms = (assetNames: string[]) =>
  releasePlatforms.filter((platform) => !assetNames.some((name) => name.includes(`_${platform}`)));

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
