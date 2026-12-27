/** The parts of the page that do not depend on the contract that was scanned. */
import type { PageData } from "../scripts/page-data.ts";
import { SPEED, duration } from "../src/time.ts";
import history from "../data/history.json" with { type: "json" };
import { $, Line, el, link } from "./dom.ts";
import { STEPS } from "./words.ts";

/** What people write when they mean 30 days. */
const MONTH = 518_400;
const EXPLORER = "https://stellar.expert/explorer/testnet";

const DAYS: (string | Node)[][] = [
  ["until 16 September, with 5.6 seconds per ledger"],
  ["today, with 5 seconds"],
  ["with 4 seconds. ", link("Validators can already vote for it", "https://github.com/stellar/stellar-core/blob/master/src/ledger/NetworkConfig.h")],
  ["with 2.5 seconds, on ", link("Stellar's 2025 roadmap", "https://stellar.org/foundation/roadmap"), ". There is no date yet"],
];

/** 30 days at every speed. Each line is as wide as the time it names. */
export function showDays(): void {
  const lines = STEPS.map((s, i) => {
    const text = el("span");
    const row = el("div", "day", el("p", "line", text), el("small", "", ...DAYS[i]!));
    return { row, line: new Line(text), text: duration(MONTH, s.ms), share: s.ms / STEPS[0]!.ms };
  });
  const box = $("days");
  box.replaceChildren(...lines.map((l) => l.row));
  const fit = (): void => {
    const width = box.clientWidth;
    for (const { line, text, share } of lines) {
      line.set(text);
      line.fit(width * share);
    }
  };
  new ResizeObserver(fit).observe(box);
  void document.fonts.ready.then(fit);
}

/** The contracts on mainnet that use the ledger number as a clock. */
export function showMainnet({ programs, clock, storage, old, held, rows }: PageData["census"], scan: (id: string, name?: string) => void): void {
  $("clocks").textContent = `${clock} of ${programs} use ledgers as a clock`;
  $("sampled").textContent = `I took ${programs} programs that were active on mainnet in one week of December. At least ${storage} of them keep data alive for a fixed number of ledgers. At least ${old} were there before 16 September.`;
  if (held > 0) $("held").textContent = `${held} of the ${clock} ${held === 1 ? "is" : "are"} counted but not shown. I wrote to the teams first and want to give them time. Click any other one to scan it live. The names come from the programs themselves.`;
  $("table").replaceChildren(
    ...rows.map((r) => {
      const button = el("button", r.name ? "" : "short", r.name ?? `${r.id.slice(0, 6)}...${r.id.slice(-4)}`);
      button.type = "button";
      button.title = r.id;
      button.onclick = () => scan(r.id, r.name);
      return el(
        "tr",
        "",
        el("td", "", button),
        el("td", "", r.more > 0 ? `${r.fn} and ${r.more} more` : r.fn),
        el("td", r.old ? "" : "none", r.old ? duration(r.ledgers, history.msBefore) : "newer code"),
        el("td", "", duration(r.ledgers, SPEED.assumed)),
        el("td", "", duration(r.ledgers, SPEED.roadmap)),
      );
    }),
  );
}

export function showExam({ contracts, rules, second }: PageData["exam"]): void {
  $("score1").textContent = `${rules} of ${rules}`;
  $("exam1").textContent = `I gave the scanner an exam. For ${contracts} contracts an AI agent wrote down the answers from the public source before the scanner saw them. It found all ${rules} rules that have their number in the code. It also reported 2 that were not there, and I fixed that afterwards.`;
  $("score2").textContent = `${second.found} of ${second.rules}`;
  $("exam2").textContent = `Then a second agent checked ${second.contracts} more live contracts against their source. The scanner hinted at ${second.hint} rules, missed ${second.missed} and made up none.`;
}

export function showTestnet({ clock, locks, deployed, tick }: PageData["testnet"]): void {
  const item = (what: string, text: string, path: string): HTMLElement => el("li", "", what, link(text, `${EXPLORER}/${path}`));
  const short = (s: string): string => `${s.slice(0, 8)}...${s.slice(-5)}`;
  $("testnet-links").replaceChildren(
    item("The clock contract", short(clock), `contract/${clock}`),
    item("Two locks to compare", short(locks), `contract/${locks}`),
    tick ? item("Latest tick of the clock", short(tick), `tx/${tick}`) : item("Clock deployed", short(deployed), `tx/${deployed}`),
  );
}
