/**
 * Builds Slashtype for VS Code, Cursor & Windsurf into a standard `.vsix` package at
 * `apps/app/public/download/vscode/Slashtype-<version>.vsix` and writes `apps/shared/data/vscode-release.json`.
 *   node integrations/vscode/build.mjs
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const version = pkg.version;
const fileName = `Slashtype-${version}.vsix`;

const distDir = join(here, "dist");
const publicOut = join(root, "apps/app/public/download/vscode");
const attachOut = join(root, ".attachments/vscode");
mkdirSync(distDir, { recursive: true });
mkdirSync(publicOut, { recursive: true });
mkdirSync(attachOut, { recursive: true });

copyFileSync(join(here, "src/core.js"), join(distDir, "core.js"));
copyFileSync(join(here, "src/extension.js"), join(distDir, "extension.js"));

// Render 128x128 icon.png (for VSIX) and 512x512 icon (for store/marketing)
execFileSync("python3", [
  "-c",
  `
import struct, zlib
def render_slash_png(size, out_path):
    bg = (190, 48, 26)
    fg = (255, 255, 255)
    rows = []
    scale = 128.0 / size
    offsets = (0.125, 0.375, 0.625, 0.875)
    for py in range(size):
        row = bytearray([0])
        for px in range(size):
            hits = 0
            for oy in offsets:
                y = (py + oy) * scale
                if 26.0 <= y <= 102.0:
                    xl = 72.5 - 31.5 * (y - 26.0) / 76.0
                    xr = xl + 14.5
                    for ox in offsets:
                        x = (px + ox) * scale
                        if xl <= x <= xr:
                            hits += 1
            if hits == 0:
                row.extend((bg[0], bg[1], bg[2], 255))
            elif hits == 16:
                row.extend((fg[0], fg[1], fg[2], 255))
            else:
                a = hits / 16.0
                row.extend((int(round(bg[0]*(1-a)+fg[0]*a)), int(round(bg[1]*(1-a)+fg[1]*a)), int(round(bg[2]*(1-a)+fg[2]*a)), 255))
        rows.append(bytes(row))
    raw = b"".join(rows)
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = b"\\x89PNG\\r\\n\\x1a\\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    with open(out_path, "wb") as f:
        f.write(png)
render_slash_png(128, ${JSON.stringify(join(here, "icon.png"))})
render_slash_png(512, ${JSON.stringify(join(attachOut, "icon-512.png"))})
`,
]);

const vsixPath = join(publicOut, fileName);

// Microsoft's own packager, so the Marketplace takes the file. Our hand-written archive was refused on 24 Dec 2026: it held
// "extension/LICENSE", and a package part with no file extension has no content type (vsce stores it as LICENSE.txt).
// What goes in is package.json's "files".
execFileSync("npx", ["-y", "@vscode/vsce@4.1.1", "package", "--no-dependencies", "--out", vsixPath], { cwd: here, stdio: ["ignore", "ignore", "inherit"] });

const bytes = statSync(vsixPath).size;
const sha256 = createHash("sha256").update(readFileSync(vsixPath)).digest("hex");
const releaseJson = {
  version,
  file: fileName,
  sha256,
  bytes,
  built: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  notes: "Written by integrations/vscode/build.mjs: the VS Code, Cursor & Windsurf .vsix /download/Slashtype.vsix serves.",
};
writeFileSync(join(root, "apps/shared/data/vscode-release.json"), JSON.stringify(releaseJson, null, 2) + "\n");
console.log(`Built ${fileName} (${bytes} bytes, sha256 ${sha256.slice(0, 12)}...) into ${publicOut}`);
