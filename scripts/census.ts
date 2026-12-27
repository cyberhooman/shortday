/**
 * Scans the contracts that were active on mainnet during the last seven days.
 *
 *   npm run census              240 short windows, about four minutes
 *   npm run census -- 60        fewer windows, faster
 *   npm run census -- again     the programs from last time, with this scanner
 *
 * It is a sample, not a full list: it reads the events of `windows` short
 * stretches spread evenly over the week and scans every contract it meets. The
 * node gives at most 10,000 events at a time, so a busy stretch is cut short.
 *
 * HOLD=<program hash>,...  counts these programs but does not say which they
 *                          are, for a team that should hear about it first
 */
import { readFile, writeFile } from "node:fs/promises";
import { Network, analyzeWasm, buildReport, hasLength, type Finding } from "../src/index.ts";
import { metadata, parseWasm } from "../src/wasm.ts";
import history from "../data/history.json" with { type: "json" };

const OUT = new URL("../data/census.json", import.meta.url);
const AGAIN = process.argv[2] === "again";
const WINDOWS = AGAIN ? 0 : Number(process.argv[2] ?? 240);
const LEDGERS_PER_WINDOW = 40;
const MAX_EVENTS = 10_000;
const PARALLEL = 5;
const HOLD = new Set((process.env.HOLD ?? "").split(",").filter(Boolean));

export interface CensusRow {
  hash: string;
  /** One contract that runs this code. */
  example: string;
  /** What the program says it is, in its own metadata. */
  name?: string;
  /** Counted, but left without a name until its team has been told. */
  heldBack?: true;
  /** This code was on mainnet before ledgers got faster in September 2026. */
  beforeSpeedUp: boolean;
  /** How many contracts in the sample run it. */
  contracts: number;
  partial: boolean;
  /** Findings with a known length. Storage findings only as a list of ledgers. */
  clock: Pick<Finding, "ledgers" | "what" | "functions">[];
  temporary: Pick<Finding, "ledgers" | "functions">[];
  storage: number[];
  check: number;
}

export interface Census {
  takenAt: string;
  ledgers: [from: number, to: number];
  /** Real milliseconds per ledger during the same days. */
  measuredMs: number;
  windows: number;
  /** How many ledgers the windows really covered. */
  ledgersRead: number;
  /** Contracts in the sample that have code of their own. */
  contracts: number;
  binaries: number;
  unreadable: number;
  /** Of `binaries`. */
  withFixedStorage: number;
  withTemporary: number;
  withClock: number;
  beforeSpeedUp: number;
  rows: CensusRow[];
}

const network = new Network("mainnet");

/** Keeps only what the counts need. The numbers alone could give a program away. */
function hide(row: CensusRow): void {
  row.clock = row.clock.slice(0, 1).map(() => ({ ledgers: 0, what: "", functions: [] }));
  row.temporary = row.temporary.slice(0, 1).map(() => ({ ledgers: 0, functions: [] }));
  row.storage = row.storage.slice(0, 1).map(() => 0);
}

async function activeContracts(): Promise<{ ids: string[]; range: [number, number]; ledgersRead: number }> {
  const health = await network.call<{ latestLedger: number; oldestLedger: number }>("getHealth");
  const first = health.oldestLedger + 200; // the oldest ledgers are about to be dropped
  const span = health.latestLedger - LEDGERS_PER_WINDOW - first;
  const ids = new Set<string>();
  let next = 0;
  let ledgersRead = 0;
  const worker = async (): Promise<void> => {
    while (next < WINDOWS) {
      const start = first + Math.floor((next++ * span) / WINDOWS);
      const page = await network.call<{ events: { contractId?: string; ledger: number }[] }>("getEvents", {
        startLedger: start,
        endLedger: start + LEDGERS_PER_WINDOW,
        filters: [{ type: "contract" }],
        pagination: { limit: MAX_EVENTS },
      });
      const last = page.events.length < MAX_EVENTS ? start + LEDGERS_PER_WINDOW : page.events.at(-1)!.ledger;
      ledgersRead += last - start;
      for (const e of page.events) if (e.contractId) ids.add(e.contractId);
      if (next % 20 === 0) console.log(`  ${next}/${WINDOWS} windows, ${ids.size} contract addresses`);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return { ids: [...ids], range: [first, health.latestLedger], ledgersRead };
}

/** What there is to scan: for each program one contract that runs it, and how many do. */
const programs = new Map<string, { example: string; contracts: number }>();
const rows: CensusRow[] = [];
let sample: Pick<Census, "takenAt" | "ledgers" | "windows" | "ledgersRead" | "measuredMs">;

if (AGAIN) {
  const last = JSON.parse(await readFile(OUT, "utf8")) as Census;
  sample = last;
  for (const row of last.rows) {
    if (row.heldBack) rows.push(row);
    else programs.set(row.hash, row);
  }
} else {
  console.log("Looking for active contracts");
  const { ids, range, ledgersRead } = await activeContracts();
  for (const [id, runs] of await network.wasmHashes(ids)) {
    if (runs.type !== "wasm") continue;
    const { example, contracts } = programs.get(runs.hash) ?? { example: id, contracts: 0 };
    programs.set(runs.hash, { example: id < example ? id : example, contracts: contracts + 1 });
  }
  const { measuredMs } = await network.speed();
  sample = { takenAt: new Date().toISOString(), ledgers: range, windows: WINDOWS, ledgersRead, measuredMs };
}
console.log(`Scanning ${programs.size} different programs`);
const found = await network.programs([...programs.keys()]);

let unreadable = 0;
for (const [hash, { example, contracts }] of programs) {
  const program = found.get(hash);
  if (!program) {
    unreadable++;
    continue;
  }
  try {
    const { findings, partial } = buildReport(analyzeWasm(program.code));
    const timed = findings.filter(hasLength);
    const held = HOLD.has(hash);
    const about = metadata(parseWasm(program.code));
    const name = about.get("source_repo")?.replace(/^(github:|https?:\/\/github\.com\/)/, "") ?? about.get("desc")?.slice(0, 60);
    rows.push({
      hash: held ? "" : hash,
      example: held ? "" : example,
      ...(held ? { heldBack: true as const } : name ? { name } : {}),
      beforeSpeedUp: program.since < history.firstLedgerOfProtocol28,
      contracts,
      partial,
      clock: timed.filter((f) => f.level === "clock").map(({ ledgers, what, functions }) => ({ ledgers, what, functions })),
      temporary: timed.filter((f) => f.level === "temporary").map(({ ledgers, functions }) => ({ ledgers, functions })),
      storage: [...new Set(timed.filter((f) => f.level === "storage").map((f) => f.ledgers))],
      check: findings.filter((f) => f.level === "check").length,
    });
    if (held) hide(rows.at(-1)!);
  } catch (error) {
    unreadable++;
    console.log(`  could not read ${hash}: ${(error as Error).message}`);
  }
}
if (rows.length === 0) throw new Error("No programs found, so data/census.json stays as it is.");
rows.sort((a, b) => b.clock.length - a.clock.length || b.contracts - a.contracts);

const census: Census = {
  takenAt: sample.takenAt,
  ledgers: sample.ledgers,
  measuredMs: sample.measuredMs,
  windows: sample.windows,
  ledgersRead: sample.ledgersRead,
  contracts: rows.reduce((n, r) => n + r.contracts, 0),
  binaries: rows.length,
  unreadable,
  withFixedStorage: rows.filter((r) => r.storage.length + r.temporary.length > 0).length,
  withTemporary: rows.filter((r) => r.temporary.length > 0).length,
  withClock: rows.filter((r) => r.clock.length > 0).length,
  beforeSpeedUp: rows.filter((r) => r.beforeSpeedUp).length,
  rows,
};
await writeFile(OUT, `${JSON.stringify(census, null, 1)}\n`);
const { rows: _, ...summary } = census;
console.log(summary);
