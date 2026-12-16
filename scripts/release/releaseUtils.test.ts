import { describe, expect, it } from "vitest";
import {
  assetNameFor,
  buildReleaseNotes,
  compareVersions,
  releaseNotesFooter,
  withDownloadFooter,
  findMissingPlatforms,
  findPreflightProblems,
  formatChecksums,
  parseRequestedVersion,
  releasePaths,
  setCargoLockVersion,
  setCargoTomlVersion,
} from "./releaseUtils.ts";

describe("compareVersions", () => {
  it("orders by major, minor, then patch, as numbers", () => {
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "0.99.99")).toBeGreaterThan(0);
    expect(compareVersions("0.1.1", "0.1.2")).toBeLessThan(0);
    expect(compareVersions("0.2.0", "0.2.0")).toBe(0);
  });

  it("puts a prerelease before its release, and orders prereleases numerically", () => {
    expect(compareVersions("1.0.0-beta.1", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0", "1.0.0-beta.1")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.10")).toBeLessThan(0);
  });
});

describe("parseRequestedVersion", () => {
  it("accepts a newer exact version, with or without a leading v", () => {
    expect(parseRequestedVersion({ requested: "0.2.0", current: "0.1.0" })).toBe("0.2.0");
    expect(parseRequestedVersion({ requested: "v1.0.0-beta.1", current: "0.9.3" })).toBe("1.0.0-beta.1");
  });

  it("asks for a version when none is given, naming the current one", () => {
    expect(() => parseRequestedVersion({ current: "0.1.0" })).toThrow("current version is 0.1.0");
  });

  it("refuses keywords and malformed versions", () => {
    ["patch", "minor", "1.2", "1.2.3.4", "01.2.x"].forEach((requested) =>
      expect(() => parseRequestedVersion({ requested, current: "0.1.0" })).toThrow("is not a version"),
    );
  });

  it("refuses the current version or an older one", () => {
    expect(() => parseRequestedVersion({ requested: "0.1.0", current: "0.1.0" })).toThrow("not newer");
    expect(() => parseRequestedVersion({ requested: "0.1.0-beta.1", current: "0.1.0" })).toThrow("not newer");
  });
});

describe("setCargoTomlVersion", () => {
  it("changes the package version and leaves dependency versions alone", () => {
    const cargoToml = '[package]\nname = "cdplayer"\nversion = "0.1.0"\n\n[dependencies]\ntauri = { version = "2" }\n';
    expect(setCargoTomlVersion(cargoToml, "0.2.0")).toBe(
      '[package]\nname = "cdplayer"\nversion = "0.2.0"\n\n[dependencies]\ntauri = { version = "2" }\n',
    );
  });

  it("throws without a version line", () => {
    expect(() => setCargoTomlVersion('[package]\nname = "cdplayer"\n', "0.2.0")).toThrow("no `version");
  });
});

describe("setCargoLockVersion", () => {
  const cargoLock = [
    "[[package]]",
    'name = "cc"',
    'version = "1.0.0"',
    "",
    "[[package]]",
    'name = "cdplayer"',
    'version = "0.1.0"',
    "dependencies = [",
  ].join("\n");

  it("changes only this crate's entry", () => {
    const updated = setCargoLockVersion(cargoLock, "0.2.0");
    expect(updated).toContain('name = "cdplayer"\nversion = "0.2.0"');
    expect(updated).toContain('name = "cc"\nversion = "1.0.0"');
  });

  it("throws when the crate isn't in the lockfile", () => {
    expect(() => setCargoLockVersion(cargoLock, "0.2.0", "missing")).toThrow("no entry for missing");
  });
});

describe("assetNameFor", () => {
  const version = "0.2.0";
  const cases = [
    ["src-tauri/target/universal-apple-darwin/release/bundle/dmg/cdplayer_0.2.0_universal.dmg", "cdplayer_0.2.0_macos-universal.dmg"],
    ["build-out/linux-arm64/deb/cdplayer_0.2.0_arm64.deb", "cdplayer_0.2.0_linux-arm64.deb"],
    ["build-out/linux-x64/rpm/cdplayer-0.2.0-1.x86_64.rpm", "cdplayer_0.2.0_linux-x64.rpm"],
    ["build-out/linux-arm64/appimage/cdplayer_0.2.0_aarch64.AppImage", "cdplayer_0.2.0_linux-arm64.AppImage"],
    ["build-out/windows-arm64/nsis/cdplayer_0.2.0_arm64-setup.exe", "cdplayer_0.2.0_windows-arm64-setup.exe"],
  ];

  it.each(cases)("names %s", (path, expectedName) => {
    expect(assetNameFor({ path, version })).toBe(expectedName);
  });

  it("skips bundles from other versions", () => {
    expect(assetNameFor({ path: "build-out/linux-arm64/deb/cdplayer_0.1.0_arm64.deb", version })).toBeUndefined();
    expect(assetNameFor({ path: "build-out/linux-arm64/deb/cdplayer_0.2.01_arm64.deb", version })).toBeUndefined();
  });

  it("skips files that aren't bundles", () => {
    expect(assetNameFor({ path: "build-out/linux-arm64/deb/cdplayer_0.2.0_arm64/control.tar.gz", version })).toBeUndefined();
    expect(assetNameFor({ path: "src-tauri/target/universal-apple-darwin/release/bundle/dmg/notarisation.json", version })).toBeUndefined();
  });
});

describe("findMissingPlatforms", () => {
  it("splits platforms with no asset into required and optional", () => {
    expect(findMissingPlatforms(["cdplayer_0.2.0_macos-universal.dmg", "cdplayer_0.2.0_linux-arm64.deb"])).toEqual({
      missingRequired: ["windows-x64", "windows-arm64"],
      missingOptional: ["linux-x64"],
    });
  });

  it("reports nothing required when macOS and both Windows builds are present", () => {
    const assetNames = ["cdplayer_0.2.0_macos-universal.dmg", "cdplayer_0.2.0_windows-x64-setup.exe", "cdplayer_0.2.0_windows-arm64-setup.exe"];
    expect(findMissingPlatforms(assetNames)).toEqual({ missingRequired: [], missingOptional: ["linux-arm64", "linux-x64"] });
  });
});

describe("formatChecksums", () => {
  it("writes sorted shasum lines", () => {
    expect(formatChecksums([{ name: "b.deb", sha256: "bbb" }, { name: "a.dmg", sha256: "aaa" }])).toBe("aaa  a.dmg\nbbb  b.deb\n");
  });
});

describe("releasePaths", () => {
  it("keeps each version in its own folder", () => {
    expect(releasePaths("0.2.0")).toEqual({
      versionFolder: "release/v0.2.0",
      assetsFolder: "release/v0.2.0/assets",
      notesPath: "release/v0.2.0/notes.md",
    });
  });
});

describe("buildReleaseNotes", () => {
  it("groups features and fixes and drops other types", () => {
    const subjects = ["feat: add a visualiser", "bug: stop the flash", "chore: release v0.2.0", "docs: tidy", "feat(ui)!: new layout"];
    expect(buildReleaseNotes({ subjects, previousTag: "v0.1.0" })).toBe(
      "## Features\n\n- Add a visualiser\n- New layout\n\n## Fixes\n\n- Stop the flash\n",
    );
  });

  it("says when there is nothing to list", () => {
    expect(buildReleaseNotes({ subjects: ["chore: release v0.2.0"], previousTag: "v0.1.0" })).toBe(
      "No feature or fix commits since v0.1.0.\n",
    );
  });

  it("calls the first release the first release", () => {
    expect(buildReleaseNotes({ subjects: ["feat: everything"] })).toBe("First release.\n");
  });
});

describe("withDownloadFooter", () => {
  it("adds a horizontal rule and a link to the download page", () => {
    expect(withDownloadFooter("## Features\n\n- Add a visualiser\n")).toBe(`## Features\n\n- Add a visualiser\n\n${releaseNotesFooter}`);
    expect(releaseNotesFooter).toMatch(/^---\n\n.*\(https:\/\/cdplayer\.app\/download\)/);
  });

  it("doesn't add the footer twice", () => {
    const once = withDownloadFooter("First release.\n");
    expect(withDownloadFooter(once)).toBe(once);
    expect(withDownloadFooter(`${once}\n\n`)).toBe(once);
  });
});

describe("findPreflightProblems", () => {
  it("is empty for a clean main", () => {
    expect(findPreflightProblems({ gitStatus: "", branch: "main" })).toEqual([]);
  });

  it("reports a dirty tree and the wrong branch", () => {
    expect(findPreflightProblems({ gitStatus: " M package.json\n", branch: "feature" })).toHaveLength(2);
  });
});
