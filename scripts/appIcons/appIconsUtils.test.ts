import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import {
  actoolArgs,
  centreOnTransparentCanvas,
  hasActoolError,
  iconComposerManifest,
  paddedCanvasSize,
  pickTopLevelFiles,
} from "./appIconsUtils.ts";

/** A solid opaque red square. */
const makeSolidSquare = (size: number) => {
  const image = new PNG({ width: size, height: size });
  image.data.fill(255);
  Array.from({ length: size * size }, (_, pixelIndex) => image.data.fill(0, pixelIndex * 4 + 1, pixelIndex * 4 + 3));
  return image;
};

const pixelAt = (image: PNG, x: number, y: number) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];

describe("paddedCanvasSize", () => {
  it("follows Apple's 824 in 1024 grid", () => {
    expect(paddedCanvasSize(824)).toBe(1024);
    expect(paddedCanvasSize(512)).toBe(636);
  });
});

describe("centreOnTransparentCanvas", () => {
  it("centres the image with a transparent margin", () => {
    const canvas = centreOnTransparentCanvas(makeSolidSquare(824));
    expect(canvas.width).toBe(1024);
    expect(pixelAt(canvas, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(pixelAt(canvas, 99, 512)).toEqual([0, 0, 0, 0]);
    expect(pixelAt(canvas, 100, 100)).toEqual([255, 0, 0, 255]);
    expect(pixelAt(canvas, 923, 923)).toEqual([255, 0, 0, 255]);
    expect(pixelAt(canvas, 924, 924)).toEqual([0, 0, 0, 0]);
  });

  it("rejects a non-square image", () => {
    expect(() => centreOnTransparentCanvas(new PNG({ width: 10, height: 20 }))).toThrow("Icon must be square");
  });
});

describe("iconComposerManifest", () => {
  const layerScale = (imageSize: number) => iconComposerManifest({ imageSize }).groups[0].layers[0].position.scale;

  it("scales the art to fill the 1024 pt canvas", () => {
    expect(layerScale(1024)).toBe(1);
    expect(layerScale(512)).toBe(2);
  });

  it("points at the copied image", () => {
    expect(iconComposerManifest({}).groups[0].layers[0]["image-name"]).toBe("macos.png");
  });
});

describe("actoolArgs", () => {
  it("compiles the .icon as the AppIcon app icon for macOS 26", () => {
    const args = actoolArgs({ iconPath: "a/AppIcon.icon", outputFolder: "out" });
    expect(args[0]).toBe("a/AppIcon.icon");
    expect(args.slice(args.indexOf("--app-icon"), args.indexOf("--app-icon") + 2)).toEqual(["--app-icon", "AppIcon"]);
    expect(args).toContain("out/assetcatalog_generated_info.plist");
  });
});

describe("hasActoolError", () => {
  it("spots errors that actool reports in its output", () => {
    expect(hasActoolError("/tmp/Icon.icon: error: The operation couldn’t be completed. Bad file descriptor")).toBe(true);
    expect(hasActoolError("/tmp/Icon.icon: warning: Accent color is not present")).toBe(false);
  });
});

describe("pickTopLevelFiles", () => {
  it("drops folders", () => {
    const entries = [
      { name: "icon.icns", isFile: () => true },
      { name: "android", isFile: () => false },
      { name: "32x32.png", isFile: () => true },
    ];
    expect(pickTopLevelFiles(entries)).toEqual(["icon.icns", "32x32.png"]);
  });
});
