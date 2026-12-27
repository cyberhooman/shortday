/**
 * How often is the scanner right? Some mainnet programs name their public source
 * repository. This downloads that source and looks for every length the scanner
 * reported among the numbers the authors wrote.
 *
 *   npm run source-check      needs data/census.json and the `tar` command
 *
 * Only repositories with an open licence are read, and nothing that is downloaded
 * gets run. The newest source can differ from the version on mainnet, and a
 * length can also come from a library.
 *
 * A number can also be there by chance, because everybody likes 17,280. So it
 * looks for the lengths of all the OTHER programs in the same source too. The
 * check only means something when that share is much lower.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Network, analyzeWasm, buildReport, hasLength } from "../src/index.ts";
import { metadata, parseWasm } from "../src/wasm.ts";
import type { Census } from "./census.ts";

const run = promisify(execFile);
const OUT = new URL("../data/source-check.json", import.meta.url);

/** The `source_repo` a program names in its own metadata, as owner/name. */
function sourceRepo(wasm: Uint8Array): string | undefined {
  const source = metadata(parseWasm(wasm)).get("source_repo") ?? "";
  return source.match(/^(?:github:|https?:\/\/github\.com\/)([\w.-]+\/[\w.-]+)/i)?.[1]?.replace(/\.git$/, "");
}

const OPEN_LICENCES = /^(MIT|MIT-0|Apache-2\.0|BSD-\d-Clause|ISC|MPL-2\.0|A?GPL-3\.0|LGPL-3\.0|Unlicense|CC0-1\.0)$/;

async function hasOpenLicence(repo: string): Promise<boolean> {
  const res = await fetch(`https://api.github.com/repos/${repo}/license`);
  if (res.status === 403 || res.status === 429) throw new Error("GitHub allows 60 questions an hour. Try again later.");
  if (!res.ok) return false;
  const { license } = (await res.json()) as { license?: { spdx_id?: string } };
  return OPEN_LICENCES.test(license?.spdx_id ?? "");
}

async function rustSource(repo: string): Promise<string | undefined> {
  if (!(await hasOpenLicence(repo))) return undefined;
  const res = await fetch(`https://codeload.github.com/${repo}/tar.gz/HEAD`);
  if (!res.ok) return undefined;
  const dir = await mkdtemp(join(tmpdir(), "shortday-"));
  try {
    await writeFile(join(dir, "src.tgz"), new Uint8Array(await res.arrayBuffer()));
    await run("tar", ["-xzf", "src.tgz"], { cwd: dir });
    const files = (await readdir(dir, { recursive: true })).filter((f) => f.endsWith(".rs"));
    const texts = await Promise.all(files.map((f) => readFile(join(dir, f), "utf8")));
    return texts.join("\n").replace(/\/\/.*/g, "");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Every number in the source: plain ones, and constants built from others. */
export function numbersIn(source: string): Set<number> {
  const plain = (text: string): string => text.replace(/(\d)_(?=\d)/g, "$1").replace(/(\d)_?[ui](?:8|32|64|128|size)\b/g, "$1");
  const constants = new Map<string, Set<number>>();
  const definitions = [...source.matchAll(/const\s+([A-Z]\w*)\s*:\s*[ui]\d+\s*=\s*([^;]+);/g)];
  const evaluate = (text: string): number[] => {
    // Only products, sums and differences of numbers and known constants.
    let options = [0];
    let sign = 1;
    for (const part of plain(text).split(/([+-])/)) {
      const term = part.trim();
      if (term === "+" || term === "-") {
        sign = term === "+" ? 1 : -1;
        continue;
      }
      let products = [1];
      for (const factor of term.split("*")) {
        const f = factor.trim();
        const values = /^\d+$/.test(f) ? [Number(f)] : [...(constants.get(f.split("::").at(-1)!) ?? [])];
        products = products.flatMap((p) => values.map((v) => p * v));
      }
      const step = sign;
      options = options.flatMap((o) => products.map((p) => o + step * p));
    }
    return options.slice(0, 50);
  };
  // Constants can be defined before the ones they use, so go round a few times.
  for (let round = 0; round < 5; round++) {
    for (const [, name, text] of definitions) {
      const known = constants.get(name!) ?? new Set<number>();
      for (const v of evaluate(text!)) known.add(v);
      constants.set(name!, known);
    }
  }
  const all = new Set([...constants.values()].flatMap((s) => [...s]));
  for (const [n] of plain(source).matchAll(/\b\d+\b/g)) all.add(Number(n));
  for (const [product] of source.matchAll(/\b[\w:]+(?:\s*\*\s*[\w:]+)+/g)) for (const v of evaluate(product)) all.add(v);
  return all;
}

const census = JSON.parse(await readFile(new URL("../data/census.json", import.meta.url), "utf8")) as Census;
const found = await new Network("mainnet").programs(census.rows.flatMap((r) => (r.heldBack ? [] : [r.hash])));
const sources = new Map<string, Promise<string | undefined>>();
const numbers = new Map<string, Set<number>>();
const programs: { hash: string; repo: string; lengths: number[]; notInSource: number[] | "no open licence" }[] = [];

for (const [hash, { code: wasm }] of found) {
  const repo = sourceRepo(wasm);
  if (!repo) continue;
  if (!sources.has(repo)) sources.set(repo, rustSource(repo));
  const source = await sources.get(repo);
  const lengths = [...new Set(buildReport(analyzeWasm(wasm)).findings.filter(hasLength).map((f) => f.ledgers))];
  const known = source === undefined ? undefined : numbersIn(source);
  if (known) numbers.set(hash, known);
  const notInSource = known ? lengths.filter((n) => !known.has(n)) : "no open licence";
  programs.push({ hash, repo, lengths, notInSource });
  console.log(`${hash.slice(0, 8)}  ${repo.padEnd(50)} ${notInSource.length === 0 ? "all" : JSON.stringify(notInSource)}`);
}

const checked = programs.filter((p) => p.notInSource !== "no open licence");
const total = checked.reduce((n, p) => n + p.lengths.length, 0);
const missing = checked.reduce((n, p) => n + p.notInSource.length, 0);

// The same question with lengths that belong to other programs.
const tries = checked.flatMap((p) => {
  const others = new Set(checked.filter((o) => o.repo !== p.repo).flatMap((o) => o.lengths));
  return [...others].filter((n) => !p.lengths.includes(n)).map((n) => numbers.get(p.hash)!.has(n));
});
const summary = {
  programs: checked.length,
  lengths: total,
  foundInSource: total - missing,
  otherLengthsFoundPercent: Math.round((100 * tries.filter(Boolean).length) / Math.max(1, tries.length)),
};
await writeFile(OUT, `${JSON.stringify({ checkedAt: new Date().toISOString(), ...summary, list: programs }, null, 1)}\n`);
console.log(summary);
