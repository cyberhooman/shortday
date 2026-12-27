/** Everything the page shows before anybody scans something, taken from the files in data/. */
import { readFile } from "node:fs/promises";
import samples from "../data/samples.json" with { type: "json" };
import { analyzeWasm, buildReport, type Report } from "../src/index.ts";
import type { Census } from "./census.ts";

export interface PageData {
  /** The scan of the first sample, so the first picture does not wait for a scan. */
  first: Report;
  census: {
    programs: number;
    storage: number;
    clock: number;
    /** Programs whose code was live before ledgers got faster. */
    old: number;
    /** Programs with a clock rule that are counted but not shown. */
    held: number;
    rows: { id: string; name?: string; old: boolean; fn: string; more: number; ledgers: number }[];
  };
  exam: {
    contracts: number;
    /** Rules that have their number in the code. */
    rules: number;
    second: { contracts: number; rules: number; found: number; hint: number; missed: number };
  };
  testnet: { clock: string; locks: string; deployed: string; tick?: string };
}

interface Exam {
  seen?: true;
  rules: { ledgers?: number[] }[];
}
interface SecondCheck {
  inSource: number;
  found: number;
  hint: number;
  missed: number;
}
interface Testnet {
  clock: string;
  locks: string;
  steps: { what: string; tx: string }[];
}

const file = (name: string): URL => new URL(`../data/${name}`, import.meta.url);
const json = async <T>(name: string): Promise<T> => JSON.parse(await readFile(file(name), "utf8")) as T;

export async function pageData(): Promise<PageData> {
  const [code, census, exam, second, testnet] = await Promise.all([
    readFile(file(`samples/${samples.list[0]!.id}.wasm`)),
    json<Census>("census.json"),
    json<Exam[]>("exam.json"),
    json<SecondCheck[]>("second-check.json"),
    json<Testnet>("testnet.json"),
  ]);
  const clocks = census.rows.filter((r) => r.clock.length > 0);
  const counted = exam.filter((c) => !c.seen);
  const sum = (key: keyof SecondCheck): number => second.reduce((n, c) => n + c[key], 0);
  const tick = testnet.steps.findLast((s) => s.what === "tick the clock");
  return {
    first: buildReport(analyzeWasm(code)),
    census: {
      programs: census.binaries,
      storage: census.withFixedStorage,
      clock: census.withClock,
      old: census.beforeSpeedUp,
      held: clocks.filter((r) => r.heldBack).length,
      rows: clocks
        .filter((r) => !r.heldBack)
        .map((r) => ({
          id: r.example,
          ...(r.name ? { name: r.name } : {}),
          old: r.beforeSpeedUp,
          fn: r.clock[0]!.functions[0]!,
          more: r.clock.length - 1,
          ledgers: r.clock[0]!.ledgers!,
        })),
    },
    exam: {
      contracts: counted.length,
      rules: counted.flatMap((c) => c.rules).filter((r) => r.ledgers).length,
      second: { contracts: second.length, rules: sum("inSource"), found: sum("found"), hint: sum("hint"), missed: sum("missed") },
    },
    testnet: {
      clock: testnet.clock,
      locks: testnet.locks,
      deployed: testnet.steps.find((s) => s.what === "create ledger_clock")!.tx,
      ...(tick ? { tick: tick.tx } : {}),
    },
  };
}
