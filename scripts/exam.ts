/**
 * How good is the scanner on contracts it was not built on? The answers in
 * data/exam.json were written down from the authors' public source before the
 * scanner had seen these programs. This reads the programs from mainnet and
 * compares.
 *
 *   npm run exam        about ten seconds
 *
 * One contract is marked `seen`, because its answers were read while the scanner
 * was still being changed. It is checked too, but it does not count.
 */
import { readFile } from "node:fs/promises";
import { Network, analyzeWasm, buildReport, count, type Level } from "../src/index.ts";
import { MAX_STORAGE_LIFE } from "../src/time.ts";

interface Answer {
  kind: "clock" | "storage" | "approval";
  functions: string;
  /** The lengths written in the code. */
  ledgers?: number[];
  /** Who sets the length when it is not in the code. */
  setBy?: string;
  source: string;
}

interface Contract {
  name: string;
  id: string;
  hash: string;
  seen?: true;
  rules: Answer[];
}

const LEVELS: Record<Answer["kind"], Level[]> = {
  clock: ["clock"],
  storage: ["temporary", "storage"],
  approval: ["check"],
};

const contracts = JSON.parse(await readFile(new URL("../data/exam.json", import.meta.url), "utf8")) as Contract[];
const network = new Network("mainnet");
const programs = await Promise.all(contracts.map((c) => network.contract(c.id)));
const total = { numbers: 0, found: 0, elsewhere: 0, named: 0, wrong: 0 };

contracts.forEach((contract, i) => {
  const live = programs[i]!;
  if (live.type !== "wasm" || live.hash !== contract.hash) {
    console.log(`${contract.name}: upgraded since the answers were written, skipped`);
    return;
  }
  const { findings } = buildReport(analyzeWasm(live.code));
  const lines: string[] = [];
  const score = { numbers: 0, found: 0, elsewhere: 0, named: 0, wrong: 0 };
  /** `x >= n` can be compiled as `x > n - 1`, so one more or less is the same rule. */
  const near = (a: number | undefined, b: number): boolean => a !== undefined && Math.abs(a - b) <= 1;

  for (const { kind, functions, ledgers, setBy } of contract.rules) {
    if (ledgers) {
      score.numbers++;
      const levels = findings.filter((f) => LEVELS[kind].includes(f.level));
      const ok = ledgers.every((n) => levels.some((f) => near(f.ledgers, Math.min(n, MAX_STORAGE_LIFE)) || f.what.includes(count(n))));
      if (ok) score.found++;
      else lines.push(`  missed ${kind} ${ledgers.map(count).join(" and ")} in ${functions}`);
    } else {
      score.elsewhere++;
      const names = functions.split(/\W+/);
      if (findings.some((f) => f.functions.some((x) => names.includes(x)) && ["clock", "check", "fine"].includes(f.level))) score.named++;
      else lines.push(`  not named: ${kind} in ${functions}, set by ${setBy}`);
    }
  }
  const known = contract.rules.flatMap((r) => r.ledgers ?? []);
  for (const f of findings) {
    if (f.level !== "clock" || known.some((n) => near(f.ledgers, n))) continue;
    score.wrong++;
    lines.push(`  not in the source: ${count(f.ledgers!)} in ${f.functions.join(", ")}`);
  }
  console.log(`${contract.name}${contract.seen ? " (seen before, does not count)" : ""}: ${score.found} of ${score.numbers} numbers`);
  if (lines.length > 0) console.log(lines.join("\n"));
  if (!contract.seen) for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += score[key];
});

console.log(`
Rules with the number in the code      ${total.found} of ${total.numbers} found
Rules with the number somewhere else   ${total.named} of ${total.elsewhere} functions named
Clock rules that are not in the source ${total.wrong}`);
