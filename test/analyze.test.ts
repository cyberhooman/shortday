import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { analyzeWasm, type Analysis } from "../src/analyze.ts";

const load = async (name: string): Promise<Analysis> =>
  analyzeWasm(await readFile(new URL(`../wasm/${name}.wasm`, import.meta.url)));

const fixtures = await load("fixtures");
/** Everything the scanner said about one function, as short strings. */
const said = (a: Analysis, fn: string): string[] =>
  a.rules
    .filter((r) => r.fn === fn)
    .map((r) =>
      r.kind === "ttl"
        ? `${r.storage} ${r.threshold} ${r.ledgers}`
        : `${r.kind === "hint" ? "hint" : r.use} ${r.ledgers ?? "?"}`,
    )
    .sort();

const DAY = 17_280;
/** One line per function in contracts/fixtures/src/lib.rs. */
const EXPECTED: Record<string, string[]> = {
  ttl_instance: [`instance ${29 * DAY} ${30 * DAY}`],
  ttl_persistent: [`persistent ${29 * DAY} ${30 * DAY}`],
  ttl_temporary: [`temporary ${DAY} ${7 * DAY}`],
  ttl_through_helper: [`persistent ${44 * DAY} ${45 * DAY}`, `persistent ${89 * DAY} ${90 * DAY}`].sort(),
  ttl_max: ["storage ?"],
  ttl_capped: [`persistent ${60 * DAY} ${60 * DAY}`, "storage ?"],
  ttl_over_max: [`persistent ${365 * DAY} ${365 * DAY}`],
  ttl_converted: ["converted ?"],
  clock_deadline: [`deadline ${14 * DAY}`],
  clock_elapsed: [`elapsed ${DAY}`],
  clock_added_to_stored: [`elapsed ${3 * DAY}`],
  clock_saturating: [`elapsed ${3 * DAY}`],
  clock_range: [`elapsed ${DAY}`, `elapsed ${14 * DAY}`].sort(),
  clock_vesting: [`spread ${30 * DAY}`],
  clock_epoch: [`epoch ${DAY}`],
  clock_rate: ["rate 50000"],
  clock_variable: ["variable ?"],
  clock_length_in_storage: ["variable ?"],
  approval_rounded: ["rounded 100000"],
  approval_deadline: [`approval ${120 * DAY}`],
  approval_and_deadline: [`deadline ${20 * DAY}`],
  clock_for_another_contract: [`deadline ${10 * DAY}`],
  // The ledger number is used here, but its speed does not matter.
  safe_storage_until: ["storage ?"],
  // The caller picks this ledger, so it is worth a look. The 720 is not a rule.
  safe_storage_margin: ["variable ?"],
  safe_timestamp: [],
  safe_seconds: [],
  safe_seconds_passed: [],
  safe_same_ledger: ["same ?"],
  safe_amount: [],
  hint_default: [`hint ${40 * DAY}`],
  hint_limit: [`hint ${7 * DAY}`],
  hint_choice: [...[30, 90, 180].map((d) => `hint ${d * DAY}`), "variable ?"].sort(),
};

for (const [fn, expected] of Object.entries(EXPECTED)) {
  test(`fixture ${fn}`, () => assert.deepEqual(said(fixtures, fn), expected));
}

test("every fixture has an expected answer", () => {
  assert.deepEqual(fixtures.functions.toSorted(), Object.keys(EXPECTED).toSorted());
  assert.equal(fixtures.partial, false);
});

test("knows which functions use real time", () => {
  assert.deepEqual(fixtures.readsTime.toSorted(), ["safe_seconds", "safe_seconds_passed", "safe_timestamp", "ttl_converted"]);
});

test("example locks: only the ledger lock is reported", async () => {
  const locks = await load("example_locks");
  assert.deepEqual(said(locks, "start"), [`deadline ${30 * DAY}`, `instance ${30 * DAY} ${60 * DAY}`]);
  assert.deepEqual(said(locks, "open_by_time"), []);
});

test("our own clock contract has no fixed length in ledgers", async () => {
  const clock = await load("ledger_clock");
  assert.deepEqual(
    clock.rules.filter((r) => r.ledgers !== undefined),
    [],
  );
});

test("rejects files that are not WASM", () => {
  assert.throws(() => analyzeWasm(new TextEncoder().encode("hello, this is text")), /not a WASM file/);
});

test("rejects WASM that is cut off", async () => {
  const bytes = await readFile(new URL("../wasm/fixtures.wasm", import.meta.url));
  assert.throws(() => analyzeWasm(bytes.subarray(0, 900)), /unexpected end/);
});
