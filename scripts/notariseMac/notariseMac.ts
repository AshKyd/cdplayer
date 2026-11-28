/**
 * Notarises the macOS `.dmg` in separate steps, so a slow or offline connection doesn't hold a build open.
 *
 * `npm run build:mac` only signs. `npm run build:mac:notarise` notarises with `notarytool submit --wait`, which
 * blocks until Apple answers (sometimes hours). This script uploads without waiting, then checks and staples later:
 *
 * - `submit`: uploads the newest `.dmg` and saves the submission id to `notarisation.json`.
 * - `status`: prints Apple's result. If Apple rejected it, prints the issues from the notary log.
 * - `staple`: once accepted, attaches the ticket to the `.dmg` so Gatekeeper can check it offline.
 *
 * Notarising the `.dmg` also covers the signed `.app` inside it.
 * Run through npm, which loads `.env`: `npm run notarise:mac`, `notarise:mac:status`, `notarise:mac:staple`.
 */
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import process from "node:process";
import { runCommand } from "../shared/runCommand.ts";
import {
  credentialArgs,
  dmgFolder,
  type NotaryCredentials,
  pickNewestDmg,
  readNotaryCredentials,
  redactPassword,
  type SubmissionRecord,
  submissionRecordPath,
} from "./notariseMacUtils.ts";

// ── Running commands ─────────────────────────────────────────────────────────

/** Runs `xcrun notarytool` with JSON output. The password is kept out of any error text. */
const runNotarytool = async (args: string[], credentials: NotaryCredentials) => {
  const output = await runCommand("xcrun", ["notarytool", ...args, ...credentialArgs(credentials), "--output-format", "json"]).catch(
    (error: Error) => {
      throw new Error(redactPassword(error.message, credentials));
    },
  );
  return JSON.parse(output) as Record<string, unknown>;
};

// ── Submission record ────────────────────────────────────────────────────────

const findNewestDmgPath = async () => {
  const names = await readdir(dmgFolder).catch(() => [] as string[]);
  const files = await Promise.all(
    names.map(async (name) => ({ name, modifiedMs: (await stat(`${dmgFolder}/${name}`)).mtimeMs })),
  );
  const newestDmgName = pickNewestDmg(files);
  if (!newestDmgName) throw new Error(`No .dmg in ${dmgFolder}. Run \`npm run build:mac\` first.`);
  return `${dmgFolder}/${newestDmgName}`;
};

const readSubmissionRecord = async () => {
  const recordText = await readFile(submissionRecordPath, "utf8").catch(() => {
    throw new Error(`No submission found (${submissionRecordPath}). Run \`npm run notarise:mac\` first.`);
  });
  return JSON.parse(recordText) as SubmissionRecord;
};

// ── Steps ────────────────────────────────────────────────────────────────────

const submit = async (credentials: NotaryCredentials) => {
  const dmgPath = await findNewestDmgPath();
  console.log(`Uploading ${dmgPath} to Apple. This can take a while on a slow connection.`);

  // No `--wait`: notarytool returns as soon as the upload finishes, and Apple checks it in the background.
  const { id } = await runNotarytool(["submit", dmgPath], credentials);
  const record: SubmissionRecord = { id: String(id), dmgPath, submittedAt: new Date().toISOString() };
  await writeFile(submissionRecordPath, `${JSON.stringify(record, null, 2)}\n`);

  console.log(`Uploaded. Submission id: ${record.id}`);
  console.log("Check with `npm run notarise:mac:status`. Staple with `npm run notarise:mac:staple` once accepted.");
};

/** Prints the status and returns it. For a rejected submission, also prints Apple's list of issues. */
const status = async (credentials: NotaryCredentials) => {
  const { id, dmgPath, submittedAt } = await readSubmissionRecord();
  const { status: submissionStatus } = await runNotarytool(["info", id], credentials);
  console.log(`${dmgPath} (submitted ${submittedAt}, id ${id}): ${submissionStatus}`);

  if (submissionStatus !== "Invalid") return submissionStatus;

  // `notarytool log` always prints JSON, so it is run without `runNotarytool`'s `--output-format`.
  const logText = await runCommand("xcrun", ["notarytool", "log", id, ...credentialArgs(credentials)]).catch(
    (error: Error) => redactPassword(error.message, credentials),
  );
  console.log(logText);
  return submissionStatus;
};

const staple = async (credentials: NotaryCredentials) => {
  const submissionStatus = await status(credentials);
  if (submissionStatus !== "Accepted") throw new Error(`Can only staple an accepted submission (it is ${submissionStatus}).`);

  const { dmgPath } = await readSubmissionRecord();
  await runCommand("xcrun", ["stapler", "staple", dmgPath]);
  await runCommand("xcrun", ["stapler", "validate", dmgPath]);
  console.log(`Stapled ${dmgPath}. It is ready to distribute.`);
};

// ── Entry point ──────────────────────────────────────────────────────────────

const stepsByName = { submit, status, staple };
const stepName = process.argv[2] as keyof typeof stepsByName;
const step = stepsByName[stepName];

if (!step) {
  console.error(`Usage: node scripts/notariseMac/notariseMac.ts <${Object.keys(stepsByName).join("|")}>`);
  process.exit(1);
}

await Promise.resolve()
  .then(() => step(readNotaryCredentials(process.env)))
  .catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
