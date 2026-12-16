/**
 * Builds the Docker build images with buildx, then runs the named services from `docker-compose.build.yml`.
 *
 * Usage: `node scripts/dockerBuild/dockerBuild.ts <service>...`, for example `build-linux-x64`.
 *
 * Compose builds with Docker's classic builder when the buildx plugin isn't set up (as with Colima), and the
 * classic builder always builds for the host, so the x64 image came out arm64. This script builds each image with
 * buildx and `--platform` instead, then runs Compose without `--build`, so Compose never builds anything itself.
 */
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import process from "node:process";
import { promisify } from "node:util";
import { runCommand } from "../shared/runCommand.ts";
import { buildxBuildArgs, composeFile, pickBuildxCommand, readBuildImages } from "./dockerBuildUtils.ts";

/** Runs a command quietly and resolves with its trimmed stdout, or "" if it fails or doesn't exist. */
const quietOutput = (command: string, args: string[]) =>
  promisify(execFile)(command, args)
    .then(({ stdout }) => stdout.trim())
    .catch(() => "");

// ── Find buildx ──────────────────────────────────────────────────────────────

const findBuildx = async () => {
  const pluginAvailable = (await quietOutput("docker", ["buildx", "version"])) !== "";
  const homebrewPrefix = await quietOutput("brew", ["--prefix", "docker-buildx"]);
  const homebrewBuildxPath = homebrewPrefix
    ? await access(`${homebrewPrefix}/bin/docker-buildx`).then(() => `${homebrewPrefix}/bin/docker-buildx`, () => "")
    : "";
  const buildxCommand = pickBuildxCommand({
    buildxPathFromEnv: process.env.BUILDX_PATH,
    pluginAvailable,
    homebrewBuildxPath,
  });
  if (!buildxCommand) {
    throw new Error("buildx not found. Install it with `brew install docker-buildx`, or set BUILDX_PATH to its binary.");
  }
  return buildxCommand;
};

// ── Build and run ────────────────────────────────────────────────────────────

const serviceNames = process.argv.slice(2);
if (serviceNames.length === 0) {
  console.error("Usage: node scripts/dockerBuild/dockerBuild.ts <service>...");
  process.exit(1);
}

/** Runs the steps one after another. Builds run in order: two at once would compete for the VM's memory. */
const runInOrder = <Item,>(items: Item[], step: (item: Item) => Promise<unknown>) =>
  items.reduce<Promise<unknown>>((previous, item) => previous.then(() => step(item)), Promise.resolve());

const buildAndRun = async () => {
  const [buildxProgram, ...buildxPrefixArgs] = await findBuildx();
  const composeConfig = JSON.parse(await runCommand("docker", ["compose", "-f", composeFile, "config", "--format", "json"]));

  await runInOrder(readBuildImages(composeConfig, serviceNames), (buildImage) => {
    console.log(`Building ${buildImage.image} for ${buildImage.platform}`);
    return runCommand(buildxProgram, [...buildxPrefixArgs, ...buildxBuildArgs(buildImage)], { showOutput: true });
  });

  await runInOrder(serviceNames, (serviceName) =>
    runCommand("docker", ["compose", "-f", composeFile, "run", "--rm", serviceName], { showOutput: true }),
  );
};

await buildAndRun().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
