/**
 * The scanner against two real mainnet programs with public source, both from
 * https://github.com/blend-capital/blend-contracts-v2 (MIT, see LICENSE-blend.txt).
 * The lending pool is contract CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD,
 * the backstop runs as CCS4AZ5ORM6VLLPJTJUFRNXWBMHOO3L5WHHRPL2ZMILE35ZDMQFHOQMJ.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { analyzeWasm } from "../src/analyze.ts";
import { buildReport, type Level } from "../src/report.ts";

const code = await readFile(new URL("mainnet/blend-pool-v2.wasm", import.meta.url));
const report = buildReport(analyzeWasm(code));
const lengths = (level: Level): (number | undefined)[] =>
  [...new Set(report.findings.filter((f) => f.level === level).map((f) => f.ledgers))];
const backstop = buildReport(analyzeWasm(await readFile(new URL("mainnet/blend-backstop-v2.wasm", import.meta.url))));
const DAY = 17_280; // `const ONE_DAY_LEDGERS: u32 = 17280; // assumes 5s a ledger`

test("this is the binary that runs on mainnet", () => {
  assert.match(createHash("sha256").update(code).digest("hex"), /^a41fc53d/);
});

test("finds the auction clock: 200 and 400 ledgers, stale after 500", () => {
  assert.deepEqual(lengths("clock"), [500, 400, 200]);
  const auction = report.findings.find((f) => f.ledgers === 200);
  assert.deepEqual(auction?.functions.toSorted(), ["flash_loan", "submit", "submit_with_allowance"]);
});

test("finds the temporary data: 120, 46 and 10 days", () => {
  assert.deepEqual(lengths("temporary"), [120 * DAY, 46 * DAY, 10 * DAY]);
});

test("finds the storage life: 120, 46 and 31 days", () => {
  assert.deepEqual(lengths("storage"), [120 * DAY, 46 * DAY, 31 * DAY]);
});

test("backstop: a token approval is not a rule for users", () => {
  // `gulp_emissions` approves for 120 days. The 604,800 next to it is a week in
  // seconds, and an earlier version of the scanner took it for ledgers.
  assert.deepEqual(
    backstop.findings.filter((f) => f.level === "clock"),
    [],
  );
  const approval = backstop.findings.find((f) => f.functions.includes("gulp_emissions") && f.level === "check");
  assert.match(approval!.what, /ends a token approval 2,073,600 ledgers from now/);
});
