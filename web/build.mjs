// Builds the website into ../docs, the folder GitHub Pages serves.
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const out = new URL("../docs/", import.meta.url);
const modules = new URL("./node_modules/", import.meta.url);
const { version } = JSON.parse(await readFile(new URL("onnxruntime-web/package.json", modules)));

await rm(out, { recursive: true, force: true });
await mkdir(new URL("ort/", out), { recursive: true });
await build({
  absWorkingDir: new URL(".", import.meta.url).pathname,
  entryPoints: { app: "src/app.js", worker: "src/worker.js", "pdf.worker": "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs" },
  outdir: out.pathname,
  bundle: true, splitting: true, minify: true, format: "esm", target: "es2022",
  platform: "browser", mainFields: ["browser", "module", "main"], conditions: ["browser"],
  chunkNames: "chunks/[name]-[hash]", legalComments: "linked",
  define: { ORT_VERSION: JSON.stringify(version) },
});
for (const file of ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]) {
  await cp(new URL(`onnxruntime-web/dist/${file}`, modules), new URL(`ort/${file}`, out));
}
await mkdir(new URL("fonts/", out));
await cp(new URL("@fontsource/young-serif/files/young-serif-latin-400-normal.woff2", modules), new URL("fonts/young.woff2", out));
await cp(new URL("@fontsource/young-serif/LICENSE", modules), new URL("fonts/young-LICENSE.txt", out));
for (const [family, name] of [["literata", "literata"], ["hanken-grotesk", "hanken"]]) {
  for (const part of ["latin", "latin-ext"]) {
    await cp(new URL(`@fontsource-variable/${family}/files/${family}-${part}-wght-normal.woff2`, modules), new URL(`fonts/${name}-${part}.woff2`, out));
  }
  await cp(new URL(`@fontsource-variable/${family}/LICENSE`, modules), new URL(`fonts/${name}-LICENSE.txt`, out));
}
await cp(new URL("./public/", import.meta.url), out, { recursive: true });

const files = (await readdir(out, { recursive: true })).sort();
const early = files.filter((f) => /\.(js|css|svg|woff2)$/.test(f) && !["sw.js", "pdf.worker.js"].includes(f));
const hash = createHash("sha256");
for (const file of files) {
  if (/\.(js|mjs|css|html)$/.test(file)) hash.update(await readFile(new URL(file, out)));
}
const sw = new URL("sw.js", out);
await writeFile(sw, (await readFile(sw, "utf8"))
  .replace("BUILD", hash.digest("hex").slice(0, 12))
  .replace('["./"]', JSON.stringify(["./", ...early])));
await writeFile(new URL(".nojekyll", out), "");
