import { spawn } from "node:child_process";

/**
 * Runs a command and resolves with its stdout. stderr goes straight to the terminal, so progress and error
 * messages show as they happen. With `showOutput`, stdout also goes to the terminal (and resolves empty).
 */
export const runCommand = (command: string, args: string[], { showOutput = false } = {}) =>
  new Promise<string>((resolveOutput, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", showOutput ? "inherit" : "pipe", "inherit"] });
    let output = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => (output += chunk));
    child.on("error", reject);
    child.on("close", (exitCode: number | null) => {
      if (exitCode !== 0) return reject(new Error(`${command} exited with ${exitCode}: ${output.trim()}`));
      resolveOutput(output);
    });
  });
