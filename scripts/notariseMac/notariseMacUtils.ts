// Pure helpers for `notariseMac.ts`, kept apart so they can be tested without `xcrun` or the network.

/** Where `npm run build:mac` puts the universal `.dmg`. */
export const dmgFolder = "src-tauri/target/universal-apple-darwin/release/bundle/dmg";

/**
 * Saved next to the `.dmg` after a submit, so `status` and `staple` work later (even after a restart)
 * without typing the submission id. It is under `target/`, so a clean build deletes it.
 */
export const submissionRecordPath = `${dmgFolder}/notarisation.json`;

export interface NotaryCredentials {
  appleId: string;
  /** App-specific password, not the Apple Account password. */
  password: string;
  teamId: string;
}

export interface SubmissionRecord {
  /** Apple's submission id, used by `notarytool info` and `notarytool log`. */
  id: string;
  dmgPath: string;
  submittedAt: string;
}

export interface FileWithTime {
  name: string;
  modifiedMs: number;
}

/** The same env vars Tauri uses, so one `.env` covers both `build:mac` and these scripts. */
const credentialEnvNames = ["APPLE_ID", "APPLE_PASSWORD", "APPLE_TEAM_ID"] as const;

/** Reads the notarisation credentials from the environment. Throws, naming every missing variable. */
export const readNotaryCredentials = (env: Record<string, string | undefined>): NotaryCredentials => {
  const missingNames = credentialEnvNames.filter((name) => !env[name]);
  if (missingNames.length) {
    throw new Error(`Missing ${missingNames.join(", ")}. Set them in .env (see DEVELOPING.md).`);
  }
  return { appleId: env.APPLE_ID!, password: env.APPLE_PASSWORD!, teamId: env.APPLE_TEAM_ID! };
};

export const credentialArgs = ({ appleId, password, teamId }: NotaryCredentials) => [
  "--apple-id",
  appleId,
  "--password",
  password,
  "--team-id",
  teamId,
];

/** The most recently modified `.dmg`, in case old versions are still in the folder. */
export const pickNewestDmg = (files: FileWithTime[]) =>
  files.filter(({ name }) => name.endsWith(".dmg")).toSorted((a, b) => b.modifiedMs - a.modifiedMs)[0]?.name;

/** Removes the password from text before it is printed, e.g. a failed command line. */
export const redactPassword = (text: string, { password }: NotaryCredentials) =>
  text.replaceAll(password, "********");
