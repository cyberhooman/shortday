/** The words and the scale of the picture. No page in here, so it can be tested. */
import { SPEED, duration } from "../src/time.ts";
import history from "../data/history.json" with { type: "json" };

export interface Step {
  /** Milliseconds per ledger. */
  ms: number;
  label: string;
  note: string;
  /** One sentence for this speed. */
  text: string;
}

export const STEPS: Step[] = [
  {
    ms: history.msBefore,
    label: "5.6 s",
    note: "until 16 Sept",
    text: "This is how slow ledgers were until 16 September. Every rule lasted a little longer.",
  },
  {
    ms: SPEED.assumed,
    label: "5 s",
    note: "today",
    text: "Today a ledger takes 5 seconds. Most authors had that in mind, so nothing is broken.",
  },
  {
    ms: SPEED.oneVote,
    label: "4 s",
    note: "by vote",
    text: "Validators can vote for 4 seconds today, without a new version of Stellar. The contract stays the same.",
  },
  {
    ms: SPEED.roadmap,
    label: "2.5 s",
    note: "roadmap",
    text: "Stellar's 2025 roadmap names 2.5 seconds, without a date yet. A 30 day lock would then open on day 15.",
  },
];

/** "41.7 minutes" is "42" in a headline, but 15.5 days stays 15.5. */
function short(n: number): string {
  const whole = Math.round(n);
  return Math.abs(whole - n) / n <= 0.02 ? String(whole) : String(Math.round(n * 10) / 10);
}

function parts(ledgers: number, ms: number): { n: string; unit: string } {
  const [n = "", unit = ""] = duration(ledgers, ms).split(" ");
  const text = short(Number(n.replaceAll(",", "")));
  return { n: text, unit: text === "1" ? unit.replace(/s$/, "") : unit };
}

/** The headline: what the code means, and what it is at this speed. */
export function headline(ledgers: number, ms: number): [string, string] {
  const meant = parts(ledgers, SPEED.assumed);
  const real = parts(ledgers, ms);
  const value = real.unit === meant.unit ? real.n : `${real.n} ${real.unit}`;
  const second = ms > SPEED.assumed ? `was ${value} in August` : ms === SPEED.assumed ? `is ${value} today` : `becomes ${value}`;
  return [`${meant.n} ${meant.unit}`, second];
}

export interface Scale {
  /** One unit in ledgers of 5 seconds. */
  ledgers: number;
  /** "minutes" */
  unit: string;
  /** Units between two numbers on the tape. */
  major: number;
  /** Units between two marks. */
  minor: number;
}

const UNITS: [unit: string, seconds: number][] = [
  ["days", 86_400],
  ["hours", 3_600],
  ["minutes", 60],
  ["seconds", 1],
];
const MAJOR: [major: number, minor: number][] = [
  [1, 0.25],
  [2, 0.5],
  [5, 1],
  [10, 1],
  [20, 5],
  [30, 5],
  [50, 10],
  [100, 20],
];

/** The scale for the longest tape, with room for `most` numbers on it. */
export function scaleFor(ledgers: number, most = 8.5): Scale {
  const seconds = (ledgers * SPEED.assumed) / 1000;
  const [unit, size] = UNITS.find(([, s]) => seconds >= 2 * s) ?? UNITS.at(-1)!;
  const length = seconds / size;
  const [major, minor] = MAJOR.find(([m]) => length / m <= most) ?? MAJOR.at(-1)!;
  return { unit, ledgers: (size * 1000) / SPEED.assumed, major, minor };
}
