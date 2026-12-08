import { build } from "esbuild";
import { cp, mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

async function buildBundles(outdir, ports) {
  const define = { __BRIDGE_PORTS__: JSON.stringify(ports) };

  await mkdir(outdir + "/extension", { recursive: true });
  await Promise.all([
    build({
      entryPoints: [
        "extension/worker.ts",
        "extension/page.ts",
        "extension/panel.ts",
        "extension/inspector.ts",
      ],
      define,
      bundle: true,
      outdir: outdir + "/extension",
      target: "chrome130",
      loader: { ".css": "text" },
    }),
    build({
      entryPoints: ["server/main.ts"],
      define,
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      outfile: outdir + "/mcp-server.cjs",
      external: ["bufferutil", "utf-8-validate"],
    }),
    ...["manifest.json", "panel.html", "panel.css", "inspector.html"].map(
      (name) => cp("extension/" + name, outdir + "/extension/" + name),
    ),
  ]);
}

export async function buildTestBundles() {
  const outdir = path.resolve("dist/test");
  await buildBundles(outdir, [39273]);
  return outdir;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildBundles("dist", [39271, 39272]);
  await build({
    entryPoints: ["viewer/main.ts"],
    outfile: "dist/viewer/viewer.js",
    bundle: true,
    target: "es2022",
    loader: { ".css": "text" },
    define: { __BRIDGE_PORTS__: "[]" },
  });
  await Promise.all(
    ["index.html", "viewer.css"].map((name) =>
      cp("viewer/" + name, "dist/viewer/" + name),
    ),
  );
}
