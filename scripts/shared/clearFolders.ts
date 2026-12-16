/**
 * Deletes each folder given on the command line, if it exists. Used before a build so its bundle folder
 * never holds bundles from an earlier version or a failed run.
 *
 * Usage: node scripts/shared/clearFolders.ts <folder>...
 */
import { rm } from "node:fs/promises";

const folders = process.argv.slice(2);
if (!folders.length) {
  console.error("Usage: node scripts/shared/clearFolders.ts <folder>...");
  process.exit(1);
}

await Promise.all(
  folders.map(async (folder) => {
    await rm(folder, { recursive: true, force: true });
    console.log(`Cleared ${folder}`);
  }),
);
