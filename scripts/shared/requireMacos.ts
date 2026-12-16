/**
 * Stops an npm script unless it runs on macOS. Used as the `pre` hook of `build:mac` and
 * `build:mac:notarise`: the `.dmg` (`hdiutil`), the `Assets.car` icon and keychain signing
 * only exist on a Mac, so on another OS the build would fail late with a confusing error.
 */
if (process.platform !== "darwin") {
  console.error(
    `This build needs macOS (this is ${process.platform}). Use \`npm run build:linux\` or \`npm run build:windows\`, which build in Docker.`,
  );
  process.exit(1);
}
