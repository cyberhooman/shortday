/** Turns raw findings into something a contract team can act on. */
import type { Analysis, ClockRule, HintRule, TtlRule } from "./analyze.ts";
import { MAX_STORAGE_LIFE, SPEED, count, duration } from "./time.ts";

export type Level =
  /** A rule users feel, such as a lock, a limit or an auction. */
  | "clock"
  /** Temporary storage. When it runs out the data is gone for good. */
  | "temporary"
  /** Other storage. When it runs out it is archived and must be restored. */
  | "storage"
  /** Uses the ledger number, but the length is not in the code or not clear. */
  | "check"
  /** Uses the ledger number in a way that ledger speed does not change. */
  | "fine";

export interface Finding {
  level: Level;
  ledgers?: number;
  functions: string[];
  /** What the code does, in one short line that starts with a verb. */
  what: string;
  fix: string;
}

export interface Report {
  findings: Finding[];
  functions: number;
  /** Functions that already use real time. */
  usesTime: string[];
  partial: boolean;
}

export const LEVELS: Level[] = ["clock", "temporary", "storage", "check", "fine"];

const FIX = {
  clock: "Store a timestamp and compare it with env.ledger().timestamp(). Ledger speed then does not matter.",
  spread: "Work the amount out from the seconds that passed, not from the ledgers.",
  temporary: "Ask for enough ledgers at the fastest speed you plan for, or measure the speed with ledger-time.",
  storage: "Extend with room to spare, or measure the speed with ledger-time. Extending up to the network maximum also works.",
  tooLong: "Ask for the network maximum with max_ttl(). For anything longer, extend again before it runs out.",
  /** The token standard takes a ledger number here, so a timestamp cannot work. */
  approval: "Approve again before it ends, or work out the number of ledgers from the measured speed with ledger-time.",
  length: "Find out who sets this number. If it was worked out as days times 17,280, it has the same problem.",
  converted: "Measure how long a ledger really takes with ledger-time instead of using 5.",
  absolute: "Work out the date you meant. With faster ledgers this one comes earlier.",
  look: "Read these functions. If a number in there counts ledgers, it gets shorter too.",
  none: "Nothing to do.",
};

/** SEP-41 says an allowance ends at a ledger number that the caller picks. */
const SEP41 = new Set(["approve", "allowance", "transfer_from", "burn_from"]);

export function buildReport(analysis: Analysis): Report {
  const groups = new Map<string, Finding>();
  for (const rule of analysis.rules) {
    // Every token does this in the same way, and the caller picks the ledger.
    if (rule.kind === "clock" && rule.ledgers === undefined && SEP41.has(rule.fn) && rule.use !== "unread") continue;
    const described = rule.kind === "ttl" ? describeTtl(rule) : rule.kind === "hint" ? describeHint(rule) : describeClock(rule);
    const { level, what, fix, ledgers } = { ledgers: rule.ledgers, ...described };
    const key = `${level}|${what}|${ledgers}`;
    const known = groups.get(key);
    if (known) {
      if (!known.functions.includes(rule.fn)) known.functions.push(rule.fn);
      continue;
    }
    groups.set(key, { level, what, functions: [rule.fn], fix, ...(ledgers === undefined ? {} : { ledgers }) });
  }
  const findings = [...groups.values()].sort(
    (a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || (b.ledgers ?? 0) - (a.ledgers ?? 0),
  );
  return {
    findings,
    functions: analysis.functions.length,
    usesTime: analysis.readsTime,
    partial: analysis.partial,
  };
}

interface Described {
  level: Level;
  what: string;
  fix: string;
  /** Only when it differs from the number in the code. Undefined when that says nothing. */
  ledgers?: number | undefined;
}

function describeTtl(rule: TtlRule): Described {
  if (rule.storage === "temporary") {
    const known = { level: "temporary", what: "keeps temporary data", fix: FIX.temporary } as const;
    // The network refuses more than its maximum for temporary data, so a larger
    // number is only the upper end of a calculation.
    return (rule.ledgers ?? 0) > MAX_STORAGE_LIFE ? { ...known, ledgers: undefined } : known;
  }
  const what =
    rule.storage === "instance"
      ? "keeps the contract itself alive"
      : rule.storage === "code"
        ? "keeps the contract code alive"
        : "keeps saved data alive";
  const asked = rule.ledgers ?? 0;
  if (asked <= MAX_STORAGE_LIFE) return { level: "storage", what, fix: FIX.storage };
  return {
    level: "storage",
    what: `${what}. The code asks for ${count(asked)}, but this is the most the network gives`,
    fix: FIX.tooLong,
    ledgers: MAX_STORAGE_LIFE,
  };
}

const describeHint = (rule: HintRule): Described => ({
  level: "check",
  what: `holds the number ${count(rule.ledgers)}, which is ${duration(rule.ledgers, SPEED.assumed)} of 5 second ledgers, and the scanner could not see what it is for`,
  fix: FIX.look,
});

function describeClock(rule: ClockRule): Described {
  const n = count(rule.ledgers ?? 0);
  switch (rule.use) {
    case "deadline":
      return { level: "clock", what: "sets a deadline or a limit this far from now", fix: FIX.clock };
    case "elapsed":
      return { level: "clock", what: "checks a waiting time of this many ledgers", fix: FIX.clock };
    case "epoch":
      return { level: "clock", what: "counts periods of this length", fix: FIX.clock };
    case "spread":
      return { level: "clock", what: "pays out or builds up an amount over this many ledgers", fix: FIX.spread };
    case "approval":
      return {
        level: "check",
        what: `ends a token approval ${n} ledgers from now, and the token standard only takes a ledger number there`,
        fix: FIX.approval,
      };
    case "rounded":
      return {
        level: "check",
        what: `rounds a ledger number up to a multiple of ${n}, usual for token approvals`,
        fix: FIX.approval,
      };
    case "rate":
      return {
        level: "check",
        what: rule.ledgers === undefined ? "changes an amount with every ledger that closes" : `moves by ${n} units for every ledger that closes`,
        fix: FIX.spread,
      };
    case "absolute":
      return { level: "check", what: `compares with one fixed ledger, number ${n}`, fix: FIX.absolute };
    case "converted":
      return { level: "check", what: "turns real time into ledgers at a fixed 5 seconds each", fix: FIX.converted };
    case "seconds":
      return { level: "check", what: "turns ledgers into real time at a fixed 5 seconds each", fix: FIX.converted };
    case "variable":
      return { level: "check", what: "compares the ledger number with a number that the scanner could not follow, usually one from storage or the caller", fix: FIX.length };
    case "unread":
      return { level: "check", what: "reads the ledger number, and the scanner could not see what for", fix: FIX.look };
    case "saved":
      return { level: "fine", what: "writes the ledger number down or sends it on", fix: FIX.none };
    case "same":
      return { level: "fine", what: "checks if it is still the same ledger", fix: FIX.none };
    case "storage":
      return { level: "fine", what: "uses the ledger number to work out how long to keep storage", fix: FIX.none };
    case "speed":
      return { level: "fine", what: "measures how fast ledgers really close", fix: FIX.none };
  }
}

/** Data that is kept for a number of ledgers, but the scanner could not follow the number. */
export const isOpenEnded = (f: Finding): boolean =>
  (f.level === "temporary" || f.level === "storage") && f.ledgers === undefined;

/** True for findings whose number is a length of time. */
export const hasLength = (f: Finding): f is Finding & { ledgers: number } =>
  f.level !== "check" && f.ledgers !== undefined;

const HEADING: Record<Level, string> = {
  clock: "RULES THAT CHANGE FOR YOUR USERS",
  temporary: "TEMPORARY DATA THAT IS DELETED SOONER",
  storage: "STORAGE THAT RUNS OUT SOONER",
  check: "WORTH A LOOK",
  fine: "READS THE LEDGER NUMBER, BUT SPEED DOES NOT CHANGE IT",
};

export function printReport(report: Report, title: string): string {
  const out: string[] = [title, ""];
  if (!report.findings.some(hasLength)) {
    out.push("No time rule with a fixed number of ledgers was found.", "");
  }
  for (const level of LEVELS) {
    const found = report.findings.filter((f) => f.level === level);
    if (found.length === 0) continue;
    out.push(HEADING[level]);
    found.forEach((f, i) => {
      if (hasLength(f)) {
        const at = (ms: number): string => duration(f.ledgers, ms);
        out.push(
          `  ${count(f.ledgers)} ledgers  ${f.what}`,
          `    ${at(SPEED.assumed)} at 5 s   ${at(SPEED.oneVote)} at 4 s   ${at(SPEED.roadmap)} at 2.5 s`,
        );
      } else {
        out.push(`  ${f.what}`);
      }
      out.push(`    in ${list(f.functions)}`);
      // One line for all of them when the next one has the same answer.
      if (level !== "fine" && found[i + 1]?.fix !== f.fix) out.push(`  Fix: ${f.fix}`);
    });
    out.push("");
  }
  if (report.partial) {
    out.push("Part of this code could not be followed, so there may be more.", "");
  }
  return out.join("\n");
}

function list(names: string[]): string {
  return names.length <= 6 ? names.join(", ") : `${names.slice(0, 5).join(", ")} and ${names.length - 5} more`;
}
