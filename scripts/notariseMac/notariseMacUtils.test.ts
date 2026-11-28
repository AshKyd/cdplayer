import { describe, expect, it } from "vitest";
import { credentialArgs, pickNewestDmg, readNotaryCredentials, redactPassword } from "./notariseMacUtils.ts";

const credentials = { appleId: "dev@example.com", password: "abcd-efgh-ijkl-mnop", teamId: "TEAM123456" };

describe("readNotaryCredentials", () => {
  it("reads the Tauri env vars", () => {
    const env = { APPLE_ID: "dev@example.com", APPLE_PASSWORD: "abcd-efgh-ijkl-mnop", APPLE_TEAM_ID: "TEAM123456" };
    expect(readNotaryCredentials(env)).toEqual(credentials);
  });

  it("names every missing variable", () => {
    expect(() => readNotaryCredentials({ APPLE_ID: "dev@example.com", APPLE_PASSWORD: "" })).toThrow(
      "Missing APPLE_PASSWORD, APPLE_TEAM_ID",
    );
  });
});

describe("credentialArgs", () => {
  it("builds notarytool flags", () => {
    expect(credentialArgs(credentials)).toEqual([
      "--apple-id",
      "dev@example.com",
      "--password",
      "abcd-efgh-ijkl-mnop",
      "--team-id",
      "TEAM123456",
    ]);
  });
});

describe("pickNewestDmg", () => {
  it("picks the newest .dmg and ignores other files", () => {
    const files = [
      { name: "cdplayer_0.1.0_universal.dmg", modifiedMs: 100 },
      { name: "cdplayer_0.2.0_universal.dmg", modifiedMs: 200 },
      { name: "bundle_dmg.sh", modifiedMs: 300 },
    ];
    expect(pickNewestDmg(files)).toBe("cdplayer_0.2.0_universal.dmg");
  });

  it("returns undefined when there is no .dmg", () => {
    expect(pickNewestDmg([{ name: "icon.icns", modifiedMs: 1 }])).toBeUndefined();
  });
});

describe("redactPassword", () => {
  it("hides every copy of the password", () => {
    expect(redactPassword("--password abcd-efgh-ijkl-mnop x abcd-efgh-ijkl-mnop", credentials)).toBe(
      "--password ******** x ********",
    );
  });
});
