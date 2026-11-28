import { PNG } from "pngjs";

// ── Paths ────────────────────────────────────────────────────────────────────

/** Source images. `default.png` makes every platform's icons; `macos.png` replaces only `icon.icns`. */
export const iconSourceFolder = "src-tauri/icon-sources";
export const defaultIconSourcePath = `${iconSourceFolder}/default.png`;
export const macosIconSourcePath = `${iconSourceFolder}/macos.png`;

/** Where Tauri reads the bundled icons from (see `bundle.icon` in `tauri.conf.json`). */
export const iconOutputFolder = "src-tauri/icons";

// ── macOS icon grid ──────────────────────────────────────────────────────────

/**
 * Apple's macOS icon grid puts the rounded-square body at 824 px inside a 1024 px canvas, leaving a
 * transparent margin for the shadow. A body drawn edge to edge would look bigger than every other app
 * in the Dock, so the macOS source is drawn edge to edge and this margin is added here.
 */
const macosBodyToCanvasRatio = 1024 / 824;

export const paddedCanvasSize = (sourceSize: number) => Math.round(sourceSize * macosBodyToCanvasRatio);

/**
 * Centres a square image on a larger transparent canvas, at its own resolution (no resampling).
 * `tauri icon` then scales the result to each icon size.
 */
export const centreOnTransparentCanvas = (source: PNG) => {
  if (source.width !== source.height) throw new Error(`Icon must be square (got ${source.width}×${source.height}).`);

  const canvasSize = paddedCanvasSize(source.width);
  // A new PNG's pixel data is zero-filled, which is fully transparent.
  const canvas = new PNG({ width: canvasSize, height: canvasSize });
  const offset = Math.floor((canvasSize - source.width) / 2);
  PNG.bitblt(source, canvas, 0, 0, source.width, source.height, offset, offset);
  return canvas;
};

// ── Icon Composer (macOS 26+) ────────────────────────────────────────────────

/**
 * macOS 26+ draws an app icon from `Assets.car` and crops it to the system squircle itself. A plain
 * `.icns` is shrunk onto a grey squircle instead. The Tauri bundler compiles a `.icon` folder (Icon
 * Composer's format) listed in `bundle.icon` into `Assets.car` with `actool` (Xcode 26+).
 */
export const iconComposerFolderPath = `${iconOutputFolder}/AppIcon.icon`;
export const iconComposerImageName = "macos.png";

/** Icon Composer's canvas is 1024 points; a layer image is placed at its pixel size, so smaller art is scaled to fill. */
const iconComposerCanvasSize = 1024;

/** The `icon.json` for a `.icon` with one full-bleed image layer. */
export const iconComposerManifest = ({ imageSize = iconComposerCanvasSize }) => ({
  groups: [
    {
      layers: [
        {
          "image-name": iconComposerImageName,
          name: "artwork",
          position: { scale: iconComposerCanvasSize / imageSize, "translation-in-points": [0, 0] },
        },
      ],
    },
  ],
  "supported-platforms": { squares: ["macOS"] },
});

// ── Compiling Assets.car ─────────────────────────────────────────────────────

/**
 * The compiled `AppIcon.icon`, listed in `tauri.macos.conf.json`. The bundler copies a listed `.car` as is.
 * Listing the `.icon` instead makes the bundler run `actool` itself during the build, and `actool` sometimes
 * fails for no reason ("Bad file descriptor") with no retry, which breaks the whole build.
 */
export const assetsCarPath = `${iconOutputFolder}/Assets.car`;

/** How often to try `actool` before giving up, because of the random failures above. */
export const actoolAttempts = 3;

/** `actool` arguments matching the Tauri bundler's own call, so the result is what Tauri would build. */
export const actoolArgs = ({ iconPath = "", outputFolder = "" }) => [
  iconPath,
  "--compile",
  outputFolder,
  "--output-format",
  "human-readable-text",
  "--notices",
  "--warnings",
  "--output-partial-info-plist",
  `${outputFolder}/assetcatalog_generated_info.plist`,
  "--app-icon",
  "AppIcon",
  "--include-all-app-icons",
  "--enable-on-demand-resources",
  "NO",
  "--development-region",
  "en",
  "--target-device",
  "mac",
  "--minimum-deployment-target",
  "26.0",
  "--platform",
  "macosx",
];

/** `actool` can exit 0 and still report errors in its output. */
export const hasActoolError = (output: string) => /: error:/.test(output);

/** Keeps the desktop icons `tauri icon` writes at the top of its output folder, not its `android`/`ios` folders. */
export const pickTopLevelFiles = (entries: { name: string; isFile: () => boolean }[]) =>
  entries.filter((entry) => entry.isFile()).map(({ name }) => name);
