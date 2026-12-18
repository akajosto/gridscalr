import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const runGit = (args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

try {
  runGit(["rev-parse", "--show-toplevel"]);
} catch {
  console.log("Git hooks not installed: this directory is not a Git checkout.");
  process.exit(0);
}

const hooksPath = runGit(["rev-parse", "--git-path", "hooks"]);
const hooksDirectory = path.isAbsolute(hooksPath) ? hooksPath : path.resolve(root, hooksPath);
mkdirSync(hooksDirectory, { recursive: true });
const hookPath = path.join(hooksDirectory, "pre-commit");
const marker = "# GridScalr automatic Prettier check";
const hook = `#!/bin/sh
${marker}
REPO_ROOT="$(git rev-parse --show-toplevel)"
node "$REPO_ROOT/scripts/format-staged.mjs"
`;

if (existsSync(hookPath)) {
  const existing = readFileSync(hookPath, "utf8");
  if (!existing.includes(marker)) {
    writeFileSync(hookPath, `${existing.replace(/\\s*$/, "")}\n\n${hook}`);
  }
} else {
  writeFileSync(hookPath, hook);
}
chmodSync(hookPath, 0o755);
runGit(["config", "core.hooksPath", hooksPath]);
console.log("Installed GridScalr pre-commit formatting hook.");
