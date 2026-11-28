import { describe, expect, it } from "vitest";
import { fileManagerName } from "./debugLogPath";

describe("fileManagerName", () => {
  it("names each OS's file browser", () => {
    expect(fileManagerName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15")).toBe("Finder");
    expect(fileManagerName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/120")).toBe("File Explorer");
    expect(fileManagerName("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15")).toBe("your file manager");
  });
});
