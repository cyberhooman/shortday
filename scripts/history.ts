/**
 * Ledgers got faster once already: Protocol 28, in September 2026. This finds the
 * first ledger of that protocol and measures the million ledgers on each side.
 *
 *   npm run history        about ten seconds, reads the public Horizon server
 */
import { writeFile } from "node:fs/promises";
import { duration } from "../src/index.ts";

const OUT = new URL("../data/history.json", import.meta.url);
const SPAN = 1_000_000;
const DAYS_30 = 518_400; // 30 times 17,280

interface Ledger {
  sequence: number;
  closed_at: string;
  protocol_version: number;
}

async function ledger(sequence: number): Promise<Ledger> {
  const res = await fetch(`https://horizon.stellar.org/ledgers/${sequence}`);
  if (!res.ok) throw new Error(`Horizon answered ${res.status} for ledger ${sequence}`);
  return (await res.json()) as Ledger;
}

const newest = (await (await fetch("https://horizon.stellar.org/ledgers?order=desc&limit=1")).json()) as {
  _embedded: { records: Ledger[] };
};
let high = newest._embedded.records[0]!.sequence;
let low = high - 3 * SPAN;
if ((await ledger(low)).protocol_version >= 28) throw new Error("Protocol 28 is too long ago for this search");
while (high - low > 1) {
  const middle = Math.floor((low + high) / 2);
  if ((await ledger(middle)).protocol_version >= 28) high = middle;
  else low = middle;
}

const [before, upgrade, after] = await Promise.all([ledger(high - SPAN), ledger(high), ledger(high + SPAN)]);
const msPerLedger = (a: Ledger, b: Ledger): number =>
  (Date.parse(b.closed_at) - Date.parse(a.closed_at)) / (b.sequence - a.sequence);
const history = {
  firstLedgerOfProtocol28: upgrade.sequence,
  closedAt: upgrade.closed_at,
  ledgersOnEachSide: SPAN,
  msBefore: Math.round(msPerLedger(before, upgrade)),
  msAfter: Math.round(msPerLedger(upgrade, after)),
};
await writeFile(OUT, `${JSON.stringify(history, null, 2)}\n`);
console.log(history);
console.log(`518,400 ledgers: ${duration(DAYS_30, history.msBefore)} before, ${duration(DAYS_30, history.msAfter)} after`);
