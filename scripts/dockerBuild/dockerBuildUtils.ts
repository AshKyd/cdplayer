import { resolve } from "node:path";

/** Compose file that defines the Linux and Windows build services. */
export const composeFile = "docker-compose.build.yml";

/** What buildx needs to build one service's image. */
export interface BuildImage {
  image: string;
  platform: string;
  context: string;
  /** Absolute path; Compose gives it relative to the context, buildx wants it relative to the current folder. */
  dockerfile: string;
  buildArgs: Record<string, string>;
}

/** The parts of `docker compose config --format json` this script reads. */
interface ComposeConfig {
  services: Record<
    string,
    {
      image?: string;
      platform?: string;
      build?: { context?: string; dockerfile?: string; args?: Record<string, string> };
    }
  >;
}

// ── Compose services ─────────────────────────────────────────────────────────

/** Turns the named services into the images to build, one per image tag, so a shared image is built once. */
export const readBuildImages = (composeConfig: ComposeConfig, serviceNames: string[]): BuildImage[] => {
  const images = serviceNames.map((serviceName) => {
    const service = composeConfig.services[serviceName];
    if (!service) throw new Error(`No service "${serviceName}" in ${composeFile}`);
    const { image, platform, build } = service;
    if (!image || !platform || !build?.context) {
      throw new Error(`Service "${serviceName}" needs image, platform and build.context in ${composeFile}`);
    }
    return {
      image,
      platform,
      context: build.context,
      dockerfile: resolve(build.context, build.dockerfile ?? "Dockerfile"),
      buildArgs: build.args ?? {},
    };
  });
  return [...new Map(images.map((buildImage) => [buildImage.image, buildImage])).values()];
};

// ── buildx ───────────────────────────────────────────────────────────────────

/**
 * Picks how to run buildx, as the command and its leading arguments. Compose and the classic builder can't build
 * another architecture's image, so we call buildx ourselves. In order: `BUILDX_PATH`, the `docker buildx` plugin,
 * then Homebrew's `docker-buildx` run on its own (it works standalone), so no Docker config changes are needed.
 */
export const pickBuildxCommand = ({
  buildxPathFromEnv = "",
  pluginAvailable = false,
  homebrewBuildxPath = "",
}: {
  buildxPathFromEnv?: string;
  pluginAvailable?: boolean;
  homebrewBuildxPath?: string;
}): string[] | undefined => {
  if (buildxPathFromEnv) return [buildxPathFromEnv];
  if (pluginAvailable) return ["docker", "buildx"];
  if (homebrewBuildxPath) return [homebrewBuildxPath];
  return undefined;
};

/** buildx arguments that build one image for its platform and load it into the local Docker image store. */
export const buildxBuildArgs = ({ image, platform, context, dockerfile, buildArgs }: BuildImage) => [
  "build",
  "--platform",
  platform,
  "--file",
  dockerfile,
  "--tag",
  image,
  "--load",
  ...Object.entries(buildArgs).flatMap(([name, value]) => ["--build-arg", `${name}=${value}`]),
  context,
];
