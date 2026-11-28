/**
 * Builds the bundled app icons in `src-tauri/icons` from the images in `src-tauri/icon-sources`.
 *
 * - `default.png`: every platform's icons (Windows `.ico`, Linux and Windows Store `.png`s).
 * - `macos.png`: the macOS icons. Drawn edge to edge. It makes `AppIcon.icon` and its compiled `Assets.car`
 *   (macOS 26+, cropped to the squircle by the system; needs Xcode 26+) and `icon.icns` (older macOS, with
 *   the grid margin added here).
 *
 * Either source may be missing, and the icons it would make are left as they are. Use 1024×1024 sources.
 * Run with `npm run icons`, then commit `src-tauri/icons`.
 */
import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { PNG } from "pngjs";
import {
  actoolArgs,
  actoolAttempts,
  assetsCarPath,
  centreOnTransparentCanvas,
  hasActoolError,
  defaultIconSourcePath,
  iconComposerFolderPath,
  iconComposerImageName,
  iconComposerManifest,
  iconOutputFolder,
  macosIconSourcePath,
  pickTopLevelFiles,
} from "./appIconsUtils.ts";

// ── Running `tauri icon` ─────────────────────────────────────────────────────

const runCommand = (command: string, args: string[]) =>
  new Promise<void>((resolveRun, reject) => {
    const child = spawn(command, args, { stdio: "inherit" });
    child.on("error", reject);
    child.on("close", (exitCode: number | null) =>
      exitCode === 0 ? resolveRun() : reject(new Error(`${command} exited with ${exitCode}`)),
    );
  });

/**
 * Runs `tauri icon` into a temporary folder and returns that folder. Writing straight into
 * `src-tauri/icons` would also add `android` and `ios` folders this desktop app doesn't use.
 */
const renderIconSet = async (sourcePath: string) => {
  const outputFolder = await mkdtemp(join(tmpdir(), "cdplayer-icons-"));
  await runCommand("node_modules/.bin/tauri", ["icon", sourcePath, "--output", outputFolder]);
  return outputFolder;
};

/** Runs a command and resolves with its combined stdout and stderr, whatever the exit code. */
const captureCommand = (command: string, args: string[]) =>
  new Promise<{ exitCode: number | null; output: string }>((resolveRun, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.on("error", reject);
    child.on("close", (exitCode: number | null) => resolveRun({ exitCode, output }));
  });

const sourceExists = (path: string) =>
  readFile(path)
    .then(() => true)
    .catch(() => false);

// ── Steps ────────────────────────────────────────────────────────────────────

/** Replaces every desktop icon with ones made from `default.png`. */
const buildDefaultIcons = async () => {
  const renderedFolder = await renderIconSet(defaultIconSourcePath);
  const fileNames = pickTopLevelFiles(await readdir(renderedFolder, { withFileTypes: true }));
  await Promise.all(fileNames.map((name) => copyFile(join(renderedFolder, name), join(iconOutputFolder, name))));
  await rm(renderedFolder, { recursive: true });
  console.log(`Wrote ${fileNames.length} icons from ${defaultIconSourcePath}.`);
};

/** Pads `macos.png` to the macOS grid and replaces only `icon.icns` with it. */
const buildMacosIcon = async () => {
  const workFolder = await mkdtemp(join(tmpdir(), "cdplayer-macos-icon-"));
  const paddedSourcePath = join(workFolder, "macos-padded.png");
  const source = PNG.sync.read(await readFile(macosIconSourcePath));
  await writeFile(paddedSourcePath, PNG.sync.write(centreOnTransparentCanvas(source)));

  const renderedFolder = await renderIconSet(paddedSourcePath);
  await copyFile(join(renderedFolder, "icon.icns"), join(iconOutputFolder, "icon.icns"));
  await Promise.all([workFolder, renderedFolder].map((folder) => rm(folder, { recursive: true })));
  console.log(`Wrote icon.icns from ${macosIconSourcePath}.`);
};

/** Writes `AppIcon.icon` for macOS 26+, which uses the art unpadded and crops it to the squircle. */
const buildIconComposerIcon = async () => {
  const source = PNG.sync.read(await readFile(macosIconSourcePath));
  await rm(iconComposerFolderPath, { recursive: true, force: true });
  await mkdir(join(iconComposerFolderPath, "Assets"), { recursive: true });
  await Promise.all([
    copyFile(macosIconSourcePath, join(iconComposerFolderPath, "Assets", iconComposerImageName)),
    writeFile(
      join(iconComposerFolderPath, "icon.json"),
      `${JSON.stringify(iconComposerManifest({ imageSize: source.width }), null, 2)}\n`,
    ),
  ]);
  console.log(`Wrote ${iconComposerFolderPath} from ${macosIconSourcePath}.`);
};

/** Compiles `AppIcon.icon` into `Assets.car` with `actool` (Xcode 26+), retrying its random failures. */
const compileAssetsCar = async (attemptsLeft = actoolAttempts): Promise<void> => {
  const outputFolder = await mkdtemp(join(tmpdir(), "cdplayer-actool-"));
  const { exitCode, output } = await captureCommand("xcrun", [
    "actool",
    ...actoolArgs({ iconPath: iconComposerFolderPath, outputFolder }),
  ]);
  const compiledCarPath = join(outputFolder, "Assets.car");
  const compiled = exitCode === 0 && !hasActoolError(output) && (await sourceExists(compiledCarPath));

  if (compiled) {
    await copyFile(compiledCarPath, assetsCarPath);
    await rm(outputFolder, { recursive: true });
    console.log(`Wrote ${assetsCarPath}.`);
    return;
  }

  await rm(outputFolder, { recursive: true });
  if (attemptsLeft <= 1) throw new Error(`actool could not compile ${iconComposerFolderPath}:\n${output}`);
  console.warn(`actool failed, retrying (${attemptsLeft - 1} left).`);
  return compileAssetsCar(attemptsLeft - 1);
};

// ── Entry point ──────────────────────────────────────────────────────────────

const [hasDefaultSource, hasMacosSource] = await Promise.all([
  sourceExists(defaultIconSourcePath),
  sourceExists(macosIconSourcePath),
]);

if (!hasDefaultSource && !hasMacosSource) {
  console.error(`No icon sources. Add ${defaultIconSourcePath} and/or ${macosIconSourcePath}.`);
  process.exit(1);
}

// The macOS step runs last so its `icon.icns` wins over the one made from `default.png`.
await Promise.resolve()
  .then(() => hasDefaultSource && buildDefaultIcons())
  .then(() => hasMacosSource && buildMacosIcon())
  .then(() => hasMacosSource && buildIconComposerIcon())
  .then(() => hasMacosSource && compileAssetsCar())
  .catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
