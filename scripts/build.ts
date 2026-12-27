/** Builds the demo page into dist/. The result is static files, no server needed. */
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { pageData } from "./page-data.ts";

const path = (p: string): string => fileURLToPath(new URL(`../${p}`, import.meta.url));

export async function buildPage(): Promise<string> {
  const out = path("dist");
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const { metafile } = await build({
    entryPoints: [path("web/main.ts"), path("web/worker.ts")],
    outdir: out,
    bundle: true,
    minify: true,
    format: "esm",
    splitting: true,
    chunkNames: "[name]-[hash]",
    target: "es2022",
    logLevel: "warning",
    metafile: true,
  });
  await writeFile(`${out}/licenses.txt`, await licences(Object.keys(metafile.inputs)));
  await Promise.all([
    writeFile(`${out}/index.html`, await html()),
    ...["style.css", "icon.svg", "og.jpg", "fonts"].map((f) => cp(path(`web/${f}`), `${out}/${f}`, { recursive: true })),
    cp(path("data/samples"), `${out}/samples`, { recursive: true }),
  ]);
  return out;
}

/** The page with its data in it, so the first picture needs no other request. */
async function html(): Promise<string> {
  const data = JSON.stringify(await pageData()).replaceAll("<", "\\u003c");
  const page = await readFile(path("web/index.html"), "utf8");
  return page.replace("</footer>", () => `</footer>\n    <script type="application/json" id="data">${data}</script>`);
}

/** The licence text of every package and font that ended up in the page. */
async function licences(files: string[]): Promise<string> {
  const packages = new Set(files.flatMap((f) => /^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+/.exec(f)?.[0] ?? []));
  const parts: string[] = [];
  for (const dir of [...packages].sort()) {
    const { name, version, license } = JSON.parse(await readFile(path(`${dir}/package.json`), "utf8")) as Record<string, string>;
    const file = (await readdir(path(dir))).find((f) => /^(licen[cs]e|copying)/i.test(f));
    parts.push(`${name} ${version}, ${license}\n\n${file ? await readFile(path(`${dir}/${file}`), "utf8") : "No licence file in the package."}`);
  }
  for (const font of await readdir(path("web/fonts/licences"))) {
    parts.push(`Font ${font.replace(".txt", "")}\n\n${await readFile(path(`web/fonts/licences/${font}`), "utf8")}`);
  }
  return parts.join(`\n\n${"-".repeat(72)}\n\n`);
}

if (import.meta.main) console.log(`Built ${await buildPage()}`);
