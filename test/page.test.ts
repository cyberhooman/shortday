import assert from "node:assert/strict";
import { test } from "node:test";
import { pageData } from "../scripts/page-data.ts";
import { STEPS, headline, scaleFor } from "../web/words.ts";

const [AUGUST, TODAY, VOTE, ROADMAP] = STEPS.map((s) => s.ms) as [number, number, number, number];

test("the headline says what a rule is and what it becomes", () => {
  assert.deepEqual(headline(518_400, ROADMAP), ["30 days", "becomes 15"]);
  assert.deepEqual(headline(518_400, VOTE), ["30 days", "becomes 24"]);
  assert.deepEqual(headline(500, ROADMAP), ["42 minutes", "becomes 21"]);
  assert.deepEqual(headline(500, TODAY), ["42 minutes", "is 42 today"]);
  assert.deepEqual(headline(500, AUGUST), ["42 minutes", "was 47 in August"]);
});

test("the headline does not round away what matters", () => {
  assert.deepEqual(headline(535_680, ROADMAP), ["31 days", "becomes 15.5"]);
  assert.deepEqual(headline(120_960, ROADMAP), ["7 days", "becomes 3.5"]);
});

test("the headline names the unit again when it changes", () => {
  assert.deepEqual(headline(51_840, ROADMAP), ["3 days", "becomes 36 hours"]);
  assert.deepEqual(headline(12, ROADMAP), ["1 minute", "becomes 30 seconds"]);
});

test("the tape has a few round numbers, whatever the length", () => {
  for (const ledgers of [3, 12, 30, 180, 500, 720, 17_280, 51_840, 120_960, 518_400, 3_110_400]) {
    for (const most of [2.5, 8.5]) {
      const { ledgers: unit, major } = scaleFor(ledgers, most);
      const numbers = ledgers / unit / major;
      assert.ok(numbers >= 1 && numbers <= Math.max(most, 2), `${ledgers} ledgers give ${numbers} numbers`);
    }
  }
  assert.deepEqual(scaleFor(518_400), { unit: "days", ledgers: 17_280, major: 5, minor: 1 });
});

test("the page counts the programs that are held back and says nothing else about them", async () => {
  const { census } = await pageData();
  assert.equal(census.rows.length + census.held, census.clock);
  for (const row of census.rows) assert.match(row.id, /^C[A-Z2-7]{55}$/);
});

test("the numbers of the page come from the data files", async () => {
  const { first, exam, testnet } = await pageData();
  assert.deepEqual(first.findings.filter((f) => f.level === "clock").map((f) => f.ledgers), [500, 400, 200]);
  assert.equal(exam.second.found + exam.second.hint + exam.second.missed, exam.second.rules);
  assert.match(testnet.clock, /^C/);
  assert.match(testnet.tick ?? testnet.deployed, /^[0-9a-f]{64}$/);
});
