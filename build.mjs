/** Build from this repository with node build.mjs. */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, "dist");
mkdirSync(distDir, { recursive: true });
for (const name of ["client.cjs", "extension.js", "core.js"]) copyFileSync(join(here, "src", name), join(distDir, name));
const vsixPath = join(distDir, "Slashtype.vsix");
execFileSync("npx", ["-y", "@vscode/vsce@4.1.1", "package", "--no-dependencies", "--out", vsixPath], { cwd: here, stdio: ["ignore", "ignore", "inherit"] });

