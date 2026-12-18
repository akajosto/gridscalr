import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const stagedOutput = execFileSync(
  "git",
  ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"],
  { cwd: root },
);
const staged = stagedOutput.toString("utf8").split("\0").filter(Boolean);

const isFormatTarget = (file) => {
  const normalized = file.replaceAll("\\", "/");
  return (
    /^src\/.*\.(ts|css)$/.test(normalized) ||
    /^tests\/.*\.ts$/.test(normalized) ||
    /^scripts\/.*\.mjs$/.test(normalized) ||
    /^dev\/.*\.(ts|css|html)$/.test(normalized) ||
    ["vite.config.ts", "eslint.config.mjs"].includes(normalized)
  );
};

const files = staged.filter(isFormatTarget);
if (files.length === 0) process.exit(0);

const prettier = path.join(root, "node_modules", "prettier", "bin", "prettier.cjs");
if (!existsSync(prettier)) {
  console.error("Prettier is not installed. Run npm ci before committing.");
  process.exit(1);
}

const result = spawnSync(process.execPath, [prettier, "--write", "--", ...files], {
  cwd: root,
  stdio: "inherit",
});
if (result.status !== 0) process.exit(result.status ?? 1);

execFileSync("git", ["add", "--", ...files], { cwd: root, stdio: "inherit" });
console.log(`Prettier formatted and re-staged ${files.length} changed file(s).`);
