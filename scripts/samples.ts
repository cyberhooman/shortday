/**
 * Saves a copy of the code behind the samples marked `saved`, so the page works
 * offline. Only for our own contracts and for code with an open licence. The
 * others are read live.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { Network } from "../src/index.ts";

const FILE = new URL("../data/samples.json", import.meta.url);
const DIR = new URL("../data/samples/", import.meta.url);

interface Samples {
  savedOn: string;
  /** `old` means that this code was live before ledgers got faster in September 2026. */
  list: { name: string; id: string; network: string; saved: boolean; old: boolean }[];
}

const samples = JSON.parse(await readFile(FILE, "utf8")) as Samples;
await mkdir(DIR, { recursive: true });
for (const { name, id, network, saved } of samples.list) {
  if (!saved) continue;
  const found = await new Network(network).contract(id);
  if (found.type !== "wasm") throw new Error(`${name}: ${found.type}`);
  await writeFile(new URL(`${id}.wasm`, DIR), found.code);
  console.log(`${name.padEnd(26)} ${found.code.length} bytes`);
}
samples.savedOn = new Date().toISOString().slice(0, 10);
await writeFile(FILE, `${JSON.stringify(samples, null, 2)}\n`);
