import { build } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";

const root = import.meta.dirname;
const outDir = resolve(root, "../dist-board", process.platform + "-" + process.arch);
const lib = resolve(root, "../../../packages/contracts/src/galaxy/board/index.ts");
await mkdir(outDir, { recursive: true });
await build({
  root,
  configFile: false,
  publicDir: false,
  envDir: false,
  base: "./",
  plugins: [tailwindcss()],
  resolve: { alias: { "~": resolve(root, "../src"), "@t3tools/contracts/galaxy/board": lib } },
  build: { outDir, emptyOutDir: true, sourcemap: false },
});
const host = resolve(root, "../../server/src/galaxy/board/host.ts");
await build({
  root,
  configFile: false,
  publicDir: false,
  envDir: false,
  build: {
    ssr: host,
    outDir: resolve(outDir, "authority"),
    emptyOutDir: true,
    rolldownOptions: { output: { entryFileNames: "host.mjs" } },
  },
});

await writeFile(
  resolve(outDir, "launcher.json"),
  JSON.stringify({
    platform: process.platform,
    arch: process.arch,
    entry: "index.html",
    host: "authority/host.mjs",
    profile: "preview",
    updates: false,
  }),
);
