import { build } from "esbuild";
import { cp, mkdir } from "node:fs/promises";
await mkdir("dist/extension", { recursive: true });
await Promise.all([
  build({
    entryPoints: [
      "extension/worker.ts",
      "extension/page.ts",
      "extension/panel.ts",
    ],
    bundle: true,
    outdir: "dist/extension",
    target: "chrome120",
    loader: { ".css": "text" },
  }),
  build({
    entryPoints: ["server/main.ts"],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    outfile: "dist/mcp-server.cjs",
    external: ["bufferutil", "utf-8-validate"],
  }),
  ...["manifest.json", "panel.html", "panel.css"].map((name) =>
    cp("extension/" + name, "dist/extension/" + name),
  ),
]);
