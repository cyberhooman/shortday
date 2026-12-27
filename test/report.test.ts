import assert from "node:assert/strict";
import { test } from "node:test";
import type { Analysis } from "../src/analyze.ts";
import { buildReport, printReport } from "../src/report.ts";
import { duration } from "../src/time.ts";

const analysis = (rules: Analysis["rules"]): Analysis => ({
  rules,
  readsLedger: [],
  readsTime: [],
  functions: ["a", "b"],
  partial: false,
});

test("durations read like a person wrote them", () => {
  assert.equal(duration(518_400, 5000), "30 days");
  assert.equal(duration(518_400, 2500), "15 days");
  assert.equal(duration(17_280, 5000), "24 hours");
  assert.equal(duration(17_280, 2500), "12 hours");
  assert.equal(duration(200, 5000), "16.7 minutes");
  assert.equal(duration(12, 5000), "1 minute");
  assert.equal(duration(3, 2500), "7.5 seconds");
  assert.equal(duration(6_307_200, 5000), "365 days");
});

test("the same rule in two functions is one finding", () => {
  const { findings } = buildReport(
    analysis([
      { kind: "clock", fn: "a", use: "elapsed", ledgers: 17_280 },
      { kind: "clock", fn: "b", use: "elapsed", ledgers: 17_280 },
    ]),
  );
  assert.equal(findings.length, 1);
  assert.deepEqual(findings[0]!.functions, ["a", "b"]);
});

test("rules users feel come first", () => {
  const { findings } = buildReport(
    analysis([
      { kind: "clock", fn: "a", use: "variable" },
      { kind: "ttl", fn: "a", storage: "instance", ledgers: 518_400 },
      { kind: "ttl", fn: "a", storage: "temporary", ledgers: 17_280 },
      { kind: "clock", fn: "a", use: "deadline", ledgers: 100 },
    ]),
  );
  assert.deepEqual(
    findings.map((f) => f.level),
    ["clock", "temporary", "storage", "check"],
  );
});

test("a normal token allowance is not a finding", () => {
  const { findings } = buildReport(analysis([{ kind: "clock", fn: "approve", use: "variable" }]));
  assert.deepEqual(findings, []);
});

test("the printed report shows the time at all three speeds", () => {
  const report = buildReport(analysis([{ kind: "clock", fn: "a", use: "elapsed", ledgers: 518_400 }]));
  const text = printReport(report, "x");
  assert.match(text, /30 days at 5 s {3}24 days at 4 s {3}15 days at 2\.5 s/);
});

test("storage never shows more than the network gives", () => {
  const { findings } = buildReport(analysis([{ kind: "ttl", fn: "a", storage: "persistent", ledgers: 6_307_200 }]));
  assert.equal(findings[0]!.ledgers, 3_110_400);
  assert.match(findings[0]!.what, /asks for 6,307,200/);
  assert.match(findings[0]!.fix, /max_ttl/);
});

test("a use that speed does not change is shown last, without a fix", () => {
  const report = buildReport(
    analysis([
      { kind: "clock", fn: "a", use: "same" },
      { kind: "hint", fn: "b", ledgers: 345_600 },
    ]),
  );
  assert.deepEqual(
    report.findings.map((f) => f.level),
    ["check", "fine"],
  );
  const text = printReport(report, "x");
  assert.match(text, /345,600, which is 20 days/);
  assert.doesNotMatch(text, /Nothing to do/);
});

test("every kind of advice is printed", () => {
  const text = printReport(
    buildReport(
      analysis([
        { kind: "clock", fn: "a", use: "deadline", ledgers: 17_280 },
        { kind: "clock", fn: "b", use: "elapsed", ledgers: 720 },
        { kind: "clock", fn: "c", use: "spread", ledgers: 518_400 },
      ]),
    ),
    "x",
  );
  assert.equal(text.match(/Store a timestamp/g)?.length, 1);
  assert.equal(text.match(/seconds that passed/g)?.length, 1);
});

test("temporary data above the network maximum is not shown as a length", () => {
  const { findings } = buildReport(analysis([{ kind: "ttl", fn: "a", storage: "temporary", ledgers: 13_743_898 }]));
  assert.equal(findings[0]!.ledgers, undefined);
});
