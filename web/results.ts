/** The full result of a scan: every rule, how long it lasts at each speed, and the fix. */
import { LEVELS, hasLength, isOpenEnded, type Finding, type Level, type Report } from "../src/report.ts";
import { SPEED, count, duration } from "../src/time.ts";
import { $, el } from "./dom.ts";
import type { Rule } from "./stage.ts";
import { STEPS } from "./words.ts";

const GROUP: Record<Level, string> = {
  clock: "Rules that change for users",
  temporary: "Temporary data, deleted for good when time runs out",
  storage: "Storage, archived when time runs out",
  check: "Worth a look",
  fine: "Speed does not change it",
};

export interface Result {
  name: string;
  id: string;
  report: Report;
  /** Where the code came from. */
  source: string;
  /** This code was already live when ledgers got faster in September 2026. */
  old: boolean;
}

const some = (names: string[], most: number): string =>
  names.length > most + 1 ? `${names.slice(0, most).join(", ")} and ${names.length - most} more` : names.join(", ");

function ruleRow(rule: Rule, speeds: typeof STEPS): HTMLElement {
  const what = el("div", "what", el("b", "", some(rule.functions, 2)), el("span", "", `${count(rule.ledgers)} ledgers. ${rule.what[0]!.toUpperCase()}${rule.what.slice(1)}.`));
  what.title = rule.functions.join(", ");
  const times = speeds.map((s) => el("div", "at", el("small", "", s.label), duration(rule.ledgers, s.ms)));
  return el("div", "rule", what, ...times);
}

function notes({ findings, functions, usesTime, partial }: Report): string[] {
  const look = (f: Finding, end: string): string => `${some(f.functions, 4)}. This code ${f.what}${end}`;
  const fine = new Set(findings.filter((f) => f.level === "fine").flatMap((f) => f.functions));
  return [
    ...findings.filter(isOpenEnded).map((f) => look(f, ", and the scanner could not follow the length.")),
    ...findings.filter((f) => f.level === "check").map((f) => `${look(f, ".")} ${f.fix}`),
    ...(fine.size > 0 ? [`${fine.size} more ${fine.size === 1 ? "function reads" : "functions read"} the ledger number in a way that speed does not change.`] : []),
    ...(usesTime.length > 0 ? [`${usesTime.length} of ${functions} functions already read real time.`] : []),
    ...(partial ? ["Part of this code could not be followed, so there may be more."] : []),
  ];
}

export function showResults({ name, id, report, source, old }: Result): void {
  const rules = report.findings.filter(hasLength);
  $("found").textContent = rules.length === 0 ? `No fixed time in ${name}` : `${rules.length} ${rules.length === 1 ? "rule" : "rules"} in ${name}`;
  $("meta").textContent = `${id}, ${report.functions} functions, ${source}`;

  const speeds = STEPS.filter((s) => s.ms <= SPEED.assumed || old);
  const out: HTMLElement[] = [];
  for (const level of LEVELS) {
    const group = rules.filter((f) => f.level === level);
    if (group.length === 0) continue;
    out.push(el("h3", "", GROUP[level]));
    group.forEach((rule, i) => {
      out.push(ruleRow(rule, speeds));
      // One line for all of them when the next one has the same answer.
      if (group[i + 1]?.fix !== rule.fix) out.push(el("p", "todo", el("b", "", "Fix"), rule.fix));
    });
  }
  if (rules.length === 0) out.push(el("p", "", "No time rule with a fixed number of ledgers was found here."));
  const more = notes(report);
  if (more.length > 0) out.push(el("h3", "", GROUP.check), el("ul", "notes", ...more.map((text) => el("li", "", text))));
  $("rules").style.setProperty("--speeds", String(speeds.length));
  $("rules").replaceChildren(...out);
}
