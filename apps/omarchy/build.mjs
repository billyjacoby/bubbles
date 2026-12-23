import { build } from "esbuild";
import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const directory = dirname(fileURLToPath(import.meta.url));
const repository = resolve(directory, "../..");
const outputDirectory = resolve(directory, "dist");
const checkOnly = process.argv.includes("--check");
const manifest = JSON.parse(
  await readFile(resolve(repository, "manifest.json"), "utf8"),
);
if (!manifest.kinds?.includes("service") || !manifest.kinds?.includes("bar-widget")) {
  throw new Error("Omarchy manifest must expose service and bar-widget kinds.");
}

// Share the protocol client between both processes. Making Ink's renderer a
// separate entry also keeps React out of the main TUI chunk without minifying.
const tui = createRequire(resolve(directory, "../tui/package.json"));
const ink = createRequire(tui.resolve("ink"));
const { outputFiles } = await build({
  absWorkingDir: directory,
  entryPoints: {
    tui: "../tui/src/index.tsx",
    notifier: "../tui/src/notifier.ts",
    renderer: ink.resolve("react-reconciler"),
  },
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "node",
  target: "node20",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  alias: { "react-devtools-core": "./devtools-stub.mjs" },
  banner: {
    js: 'import { createRequire as __bubblesCreateRequire } from "node:module"; const require = __bubblesCreateRequire(import.meta.url);',
  },
  outdir: outputDirectory,
  outExtension: { ".js": ".mjs" },
  write: false,
});

// The renderer entry is just an unused re-export of the shared React chunk.
const files = outputFiles.filter((file) => basename(file.path) !== "renderer.mjs");
for (const file of files) {
  if (file.contents.length > 512 * 1024) {
    throw new Error(`${basename(file.path)} exceeds the marketplace's 512 KiB scan limit`);
  }
}

if (!checkOnly) await mkdir(outputDirectory, { recursive: true });
const stale = new Set((await readdir(outputDirectory)).filter((name) => name.endsWith(".mjs")));
for (const file of files) {
  stale.delete(basename(file.path));
  if (checkOnly) {
    const current = await readFile(file.path).catch(() => null);
    if (!current?.equals(file.contents)) {
      throw new Error("Outdated plugin bundle. Run pnpm --filter @bubbles/omarchy build");
    }
  } else {
    await writeFile(file.path, file.contents, { mode: file.text.startsWith("#!") ? 0o755 : 0o644 });
  }
}
for (const name of stale) {
  if (checkOnly) throw new Error(`Stale plugin bundle: ${name}`);
  await unlink(resolve(outputDirectory, name));
}
