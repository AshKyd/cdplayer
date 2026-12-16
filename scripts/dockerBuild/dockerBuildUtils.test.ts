import { describe, expect, it } from "vitest";
import { buildxBuildArgs, pickBuildxCommand, readBuildImages } from "./dockerBuildUtils.ts";

const linuxBuild = { context: "/app/docker/build", dockerfile: "linux.Dockerfile" };
const composeConfig = {
  services: {
    "build-linux-arm64": { image: "cdplayer-build:linux-arm64", platform: "linux/arm64", build: linuxBuild },
    "build-linux-x64": { image: "cdplayer-build:linux-x64", platform: "linux/amd64", build: linuxBuild },
    "build-windows": {
      image: "cdplayer-build:windows",
      platform: "linux/arm64",
      build: { context: "/app/docker/build", dockerfile: "windows.Dockerfile" },
    },
    "build-windows-again": {
      image: "cdplayer-build:windows",
      platform: "linux/arm64",
      build: { context: "/app/docker/build", dockerfile: "windows.Dockerfile" },
    },
  },
};

describe("readBuildImages", () => {
  it("reads each service's image, platform, context and Dockerfile", () => {
    expect(readBuildImages(composeConfig, ["build-linux-x64"])).toEqual([
      {
        image: "cdplayer-build:linux-x64",
        platform: "linux/amd64",
        context: "/app/docker/build",
        dockerfile: "/app/docker/build/linux.Dockerfile",
        buildArgs: {},
      },
    ]);
  });

  it("defaults to the context's Dockerfile", () => {
    const config = { services: { plain: { image: "x", platform: "linux/arm64", build: { context: "/app/ctx" } } } };
    expect(readBuildImages(config, ["plain"])[0]?.dockerfile).toBe("/app/ctx/Dockerfile");
  });

  it("builds a shared image once", () => {
    const images = readBuildImages(composeConfig, ["build-windows", "build-windows-again", "build-linux-arm64"]);
    expect(images.map(({ image }) => image)).toEqual(["cdplayer-build:windows", "cdplayer-build:linux-arm64"]);
  });

  it("names an unknown service", () => {
    expect(() => readBuildImages(composeConfig, ["build-mac"])).toThrow('No service "build-mac"');
  });

  it("refuses a service without a platform", () => {
    const config = { services: { broken: { image: "x", build: { context: "/app" } } } };
    expect(() => readBuildImages(config, ["broken"])).toThrow("needs image, platform and build.context");
  });
});

describe("pickBuildxCommand", () => {
  it("prefers BUILDX_PATH", () => {
    expect(pickBuildxCommand({ buildxPathFromEnv: "/x/buildx", pluginAvailable: true, homebrewBuildxPath: "/b" })).toEqual([
      "/x/buildx",
    ]);
  });

  it("uses the docker plugin when it is set up", () => {
    expect(pickBuildxCommand({ pluginAvailable: true, homebrewBuildxPath: "/b" })).toEqual(["docker", "buildx"]);
  });

  it("falls back to Homebrew's binary", () => {
    expect(pickBuildxCommand({ homebrewBuildxPath: "/opt/homebrew/opt/docker-buildx/bin/docker-buildx" })).toEqual([
      "/opt/homebrew/opt/docker-buildx/bin/docker-buildx",
    ]);
  });

  it("returns undefined when there is no buildx", () => {
    expect(pickBuildxCommand({})).toBeUndefined();
  });
});

describe("buildxBuildArgs", () => {
  it("builds the Dockerfile for the platform, tags and loads the image", () => {
    const args = buildxBuildArgs({
      image: "cdplayer-build:linux-x64",
      platform: "linux/amd64",
      context: "/app/docker/build",
      dockerfile: "/app/docker/build/linux.Dockerfile",
      buildArgs: { NODE_MAJOR: "25" },
    });
    expect(args).toEqual([
      "build",
      "--platform",
      "linux/amd64",
      "--file",
      "/app/docker/build/linux.Dockerfile",
      "--tag",
      "cdplayer-build:linux-x64",
      "--load",
      "--build-arg",
      "NODE_MAJOR=25",
      "/app/docker/build",
    ]);
  });
});
