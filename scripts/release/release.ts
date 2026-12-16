/**
 * Release steps, run through npm (see RELEASING.md):
 *
 * - `bump <version>`: checks the version typed by hand (exact, newer than the current one), then runs
 *   `npm version <version>`, which runs `check`, the tests, `sync-version`, and makes the release commit and tag.
 * - `check`: stops a release from a dirty tree or the wrong branch, and checks `gh` is logged in.
 * - `sync-version`: copies the `package.json` version into `Cargo.toml` and `Cargo.lock`. Run by npm's
 *   `version` lifecycle script, between bumping `package.json` and making the release commit.
 *   `tauri.conf.json` reads the version from `package.json` itself.
 * - `collect`: copies this version's bundles into `release/v<version>/assets` with one naming scheme,
 *   writes `SHA256SUMS` and drafts `notes.md` from the commits since the last tag. macOS and Windows are required
 *   (`--partial` allows them to be missing); Linux is added when built.
 * - `publish`: pushes `main` and the tag, then creates a draft GitHub release with the assets and notes.
 *   The draft is published by hand on GitHub, after a look over.
 */
import { copyFile, glob, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import process from "node:process";
import { dmgFolder } from "../notariseMac/notariseMacUtils.ts";
import { runCommand } from "../shared/runCommand.ts";
import {
  assetNameFor,
  buildReleaseNotes,
  findMissingPlatforms,
  findPreflightProblems,
  formatChecksums,
  parseRequestedVersion,
  releasePaths,
  setCargoLockVersion,
  setCargoTomlVersion,
  versionTag,
  withDownloadFooter,
} from "./releaseUtils.ts";

const cargoTomlPath = "src-tauri/Cargo.toml";
const cargoLockPath = "src-tauri/Cargo.lock";

// ── Shared ───────────────────────────────────────────────────────────────────

const readPackageVersion = async () => {
  const { version } = JSON.parse(await readFile("package.json", "utf8")) as { version: string };
  return version;
};

const git = async (args: string[]) => (await runCommand("git", args)).trim();

/**
 * The bundles must be built from the tagged release commit, or the app inside could differ from the tag.
 * `npm version` makes the commit and tag together, so HEAD is the tag until something else is committed.
 */
const assertHeadIsTag = async (tag: string) => {
  const tagCommit = await git(["rev-parse", `${tag}^{commit}`]).catch(() => {
    throw new Error(`No tag ${tag}. Run \`npm run release:bump -- <version>\` first.`);
  });
  const headCommit = await git(["rev-parse", "HEAD"]);
  if (tagCommit !== headCommit) throw new Error(`HEAD is not ${tag}. Check out ${tag} (or move the tag) and rebuild.`);
};

const sha256OfFile = async (path: string) => createHash("sha256").update(await readFile(path)).digest("hex");

// ── Steps ────────────────────────────────────────────────────────────────────

const bump = async ([requested]: string[]) => {
  const version = parseRequestedVersion({ requested, current: await readPackageVersion() });
  // npm's `preversion` and `version` scripts (package.json) do the checks, the Cargo sync, the commit and the tag.
  await runCommand("npm", ["version", version], { showOutput: true });
};

const check = async () => {
  const [gitStatus, branch] = await Promise.all([git(["status", "--porcelain"]), git(["branch", "--show-current"])]);
  const problems = findPreflightProblems({ gitStatus, branch });
  if (problems.length) throw new Error(problems.join("\n"));

  await runCommand("gh", ["auth", "status"]).catch(() => {
    throw new Error("`gh` is not logged in. Run `gh auth login` first.");
  });
  console.log("Ready to release.");
};

const syncVersion = async () => {
  const version = await readPackageVersion();
  const [cargoToml, cargoLock] = await Promise.all([readFile(cargoTomlPath, "utf8"), readFile(cargoLockPath, "utf8")]);
  await Promise.all([
    writeFile(cargoTomlPath, setCargoTomlVersion(cargoToml, version)),
    writeFile(cargoLockPath, setCargoLockVersion(cargoLock, version)),
  ]);
  console.log(`Set ${cargoTomlPath} and ${cargoLockPath} to ${version}.`);
};

const collect = async (flags: string[]) => {
  const version = await readPackageVersion();
  const tag = versionTag(version);
  await assertHeadIsTag(tag);

  // ── Find this version's bundles ──
  const candidatePaths = await Array.fromAsync(glob([`${dmgFolder}/*.dmg`, "build-out/*/*/*"]));
  const assets = candidatePaths
    .map((path) => ({ path, name: assetNameFor({ path, version }) }))
    .filter((asset): asset is { path: string; name: string } => Boolean(asset.name));

  const duplicateNames = assets.map(({ name }) => name).filter((name, index, names) => names.indexOf(name) !== index);
  if (duplicateNames.length) throw new Error(`More than one bundle for ${[...new Set(duplicateNames)].join(", ")}.`);

  const { missingRequired, missingOptional } = findMissingPlatforms(assets.map(({ name }) => name));
  if (missingRequired.length && !flags.includes("--partial")) {
    throw new Error(`No ${version} bundles for ${missingRequired.join(", ")}. Build them, or pass --partial to skip them.`);
  }
  const missingPlatforms = [...missingRequired, ...missingOptional];

  // A stapled ticket lets Gatekeeper pass the .dmg offline. Without it, downloads are blocked on other Macs.
  const macAsset = assets.find(({ name }) => name.endsWith(".dmg"));
  if (macAsset) {
    await runCommand("xcrun", ["stapler", "validate", macAsset.path]).catch(() => {
      throw new Error(`${macAsset.path} is not notarised and stapled. Run \`npm run notarise:mac:staple\`.`);
    });
  }

  // ── Copy, checksum, notes ──
  const { versionFolder, assetsFolder, notesPath } = releasePaths(version);
  await rm(versionFolder, { recursive: true, force: true });
  await mkdir(assetsFolder, { recursive: true });

  const checksums = await Promise.all(
    assets.map(async ({ path, name }) => {
      await copyFile(path, `${assetsFolder}/${name}`);
      return { name, sha256: await sha256OfFile(`${assetsFolder}/${name}`) };
    }),
  );
  await writeFile(`${assetsFolder}/SHA256SUMS`, formatChecksums(checksums));

  const previousTag = await git(["describe", "--tags", "--abbrev=0", "--match", "v*", `${tag}^`]).catch(() => undefined);
  const range = previousTag ? `${previousTag}..${tag}` : tag;
  const subjects = (await git(["log", "--no-merges", "--format=%s", range])).split("\n").filter(Boolean);
  await writeFile(notesPath, withDownloadFooter(buildReleaseNotes({ subjects, previousTag })));

  console.log(`Collected ${assets.length} bundles in ${assetsFolder}:`);
  assets.forEach(({ name }) => console.log(`  ${name}`));
  if (missingPlatforms.length) console.log(`Missing: ${missingPlatforms.join(", ")}.`);
  console.log(`Notes drafted in ${notesPath}. Edit them, then run \`npm run release:publish\`.`);
};

const publish = async () => {
  const version = await readPackageVersion();
  const tag = versionTag(version);
  await assertHeadIsTag(tag);

  const { assetsFolder, notesPath } = releasePaths(version);
  const assetNames = await readdir(assetsFolder).catch(() => [] as string[]);
  if (!assetNames.includes("SHA256SUMS")) throw new Error(`No assets in ${assetsFolder}. Run \`npm run release:collect\` first.`);

  // The notes may have been edited by hand since `collect`, so make sure the download footer is still there.
  const notes = withDownloadFooter(await readFile(notesPath, "utf8"));
  await writeFile(notesPath, notes);

  // Atomic, so the tag is never on GitHub without the commit it points at.
  await runCommand("git", ["push", "--atomic", "origin", "main", tag], { showOutput: true });
  await runCommand(
    "gh",
    ["release", "create", tag, "--draft", "--verify-tag", "--title", tag, "--notes-file", notesPath, ...assetNames.map((name) => `${assetsFolder}/${name}`)],
    { showOutput: true },
  );
  console.log(`Draft release ${tag} created. Look it over on GitHub and publish it.`);
};

// ── Entry point ──────────────────────────────────────────────────────────────

const stepsByName = { bump, check, "sync-version": syncVersion, collect, publish };
const [stepName, ...flags] = process.argv.slice(2);
const step = stepsByName[stepName as keyof typeof stepsByName];

if (!step) {
  console.error(`Usage: node scripts/release/release.ts <${Object.keys(stepsByName).join("|")}> [<version> | --partial]`);
  process.exit(1);
}

await Promise.resolve()
  .then(() => step(flags))
  .catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
