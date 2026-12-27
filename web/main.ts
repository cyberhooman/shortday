import type { PageData } from "../scripts/page-data.ts";
import samples from "../data/samples.json" with { type: "json" };
import history from "../data/history.json" with { type: "json" };
import type { NetworkName } from "../src/network.ts";
import { LEVELS, hasLength, type Report } from "../src/report.ts";
import { SPEED, count } from "../src/time.ts";
import { $, el, link } from "./dom.ts";
import { showResults, type Result } from "./results.ts";
import { analyse, isContractId, mainnetSpeed, read } from "./scan.ts";
import { showDays, showExam, showMainnet, showTestnet } from "./sections.ts";
import { Stage, type Rule } from "./stage.ts";
import { STEPS } from "./words.ts";

/** From this size on a scan can take long enough to say so. */
const BIG = 60_000;
/** How long the picture stands at today's speed before it shows the next step. */
const LOOK = 900;

const data = JSON.parse($("data").textContent) as PageData;
const stage = new Stage();
let shown: Result;
let speed: number = SPEED.assumed;
/** The page changes the speed by itself until somebody does it. */
let touched = false;
let timer = 0;
/** Only the newest scan may write to the page. */
let latest = 0;

/** The picture shows one kind of rule on one scale. Those that people feel come first. */
function forPicture({ findings }: Report): Rule[] {
  const rules = findings.filter(hasLength);
  const level = LEVELS.find((l) => rules.some((f) => f.level === l));
  return rules.filter((f) => f.level === level);
}

function setSpeed(ms: number): void {
  speed = ms;
  // Code that came after September was never slower than it is now.
  const steps = STEPS.filter((s) => s.ms <= SPEED.assumed || shown.old);
  const focused = [...$("speeds").children].indexOf(document.activeElement!);
  $("speeds").replaceChildren(
    ...steps.map((s, i) => {
      const button = el("button", "", s.label, el("small", "", s.note));
      const on = s.ms === ms;
      button.type = "button";
      button.setAttribute("role", "radio");
      button.setAttribute("aria-checked", String(on));
      button.tabIndex = on || (i === 0 && !steps.some((x) => x.ms === ms)) ? 0 : -1;
      button.onclick = () => choose(s.ms);
      return button;
    }),
  );
  if (focused >= 0) $("speeds").querySelector<HTMLElement>("[tabindex='0']")?.focus();
  const seconds = (ms / 1000).toFixed(1).replace(".0", "");
  const rules = shown.report.findings.filter(hasLength).length;
  $("where").replaceChildren(
    el("b", "", shown.name),
    rules > 0
      ? `, ${ms === SPEED.assumed ? "today, with 5 seconds per ledger" : `with ${seconds} seconds per ledger instead of 5`}. `
      : ". The scanner found no fixed number of ledgers in this code. It can miss rules. ",
    link(rules > 1 ? `All ${rules} rules` : "Full result", "#results"),
  );
  $("note").textContent = STEPS.find((s) => s.ms === ms)?.text ?? "Pull the tape to any speed between 5.6 and 2.5 seconds.";
  stage.go(ms);
}

/** Somebody picked a speed, so the page stops doing it. */
function choose(ms: number): void {
  touched = true;
  setSpeed(shown.old ? ms : Math.min(ms, SPEED.assumed));
}

/** One line about what is going on. The last good picture stays. */
function say(text: string, busy = false): void {
  $("message").textContent = text;
  $("scan").textContent = busy ? "Reading" : "Scan";
}

function put(result: Result, pull = true): void {
  shown = result;
  clearTimeout(timer);
  if (!touched || (!result.old && speed > SPEED.assumed)) speed = SPEED.assumed;
  stage.show(forPicture(result.report), pull);
  setSpeed(speed);
  showResults(result);
  // First what the rule is today, then what comes next.
  if (!touched) timer = window.setTimeout(() => touched || setSpeed(SPEED.roadmap), LOOK);
}

async function follow(run: number, result: Omit<Result, "report">, code: Uint8Array): Promise<void> {
  const size = `Following ${count(Math.ceil(code.length / 1000))} KB of code.`;
  say(code.length > BIG ? `${size} A program this big can take half a minute.` : size, true);
  try {
    const report = await analyse(code);
    if (run !== latest) return;
    say("");
    put({ ...result, report });
  } catch (error) {
    if (run === latest) say(`This code could not be read: ${(error as Error).message}.`);
  }
}

/** Puts the contract in the address bar, so the result can be sent to somebody. */
function remember(id: string, network: NetworkName): void {
  window.history.replaceState(null, "", `?id=${id}${network === "testnet" ? "&network=testnet" : ""}`);
}

function fill(id: string, network: NetworkName): void {
  $<HTMLInputElement>("id").value = id;
  $<HTMLInputElement>("testnet").checked = network === "testnet";
  document.querySelectorAll("#samples button").forEach((b, i) => b.setAttribute("aria-pressed", String(samples.list[i]!.id === id)));
}

const nameOf = (id: string): string =>
  samples.list.find((s) => s.id === id)?.name ?? data.census.rows.find((r) => r.id === id)?.name ?? `${id.slice(0, 6)}...${id.slice(-4)}`;

async function scan(id: string, network: NetworkName, name = nameOf(id)): Promise<void> {
  const run = ++latest;
  fill(id, network);
  say(`Reading the code from ${network}.`, true);
  try {
    if (!(await isContractId(id))) {
      if (run === latest) say("That does not look right. A contract ID starts with C and has 56 letters and digits.");
      return;
    }
    if (run === latest) remember(id, network);
    const found = await read(id, network);
    if (run !== latest) return;
    if (found.type === "wasm") {
      const old = network === "mainnet" && found.since < history.firstLedgerOfProtocol28;
      await follow(run, { name, id, source: `read live from ${network}`, old }, found.code);
    } else if (found.type === "asset") say(`${name} is a Stellar asset contract. It is part of the network and has no code of its own.`);
    else if (found.type === "shared") say(`${name} runs shared code owned by another contract. Scan the owner instead.`);
    else say(`There is no live contract with this ID on ${network}.`);
  } catch {
    if (run === latest) say("The public Stellar node did not answer. The first and the last sample work without it.");
  }
}

/** Most samples run on a saved copy of the live code, so they work offline too. */
async function sample(s: (typeof samples.list)[number]): Promise<void> {
  const network = s.network as NetworkName;
  if (!s.saved) return scan(s.id, network, s.name);
  const run = ++latest;
  fill(s.id, network);
  try {
    const code = new Uint8Array(await (await fetch(`samples/${s.id}.wasm`)).arrayBuffer());
    if (run === latest) await follow(run, { ...s, source: `${network} code saved ${samples.savedOn}, press Scan to read it live` }, code);
  } catch {
    if (run === latest) say("The saved sample did not load. Check your connection.");
  }
}

$("samples").replaceChildren(
  ...samples.list.map((s) => {
    const button = el("button", "", s.name);
    button.type = "button";
    button.onclick = () => {
      window.history.replaceState(null, "", window.location.pathname);
      void sample(s);
    };
    return button;
  }),
);
$<HTMLFormElement>("form").onsubmit = (event) => {
  event.preventDefault();
  void scan($<HTMLInputElement>("id").value.trim(), $<HTMLInputElement>("testnet").checked ? "testnet" : "mainnet");
};
$("speeds").onkeydown = (event) => {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
  const buttons = [...$("speeds").querySelectorAll("button")];
  if (!step) return;
  event.preventDefault();
  buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement) + step + buttons.length) % buttons.length]?.click();
};
stage.onpull = choose;

const first = samples.list[0]!;
fill(first.id, "mainnet");
put({ ...first, report: data.first, source: `mainnet code saved ${samples.savedOn}, press Scan to read it live` }, false);

/** A link like ?id=C... opens the scan of that contract. */
const asked = new URLSearchParams(window.location.search);
const askedId = asked.get("id");
if (askedId) void scan(askedId, asked.get("network") === "testnet" ? "testnet" : "mainnet");

showDays();
showMainnet(data.census, (id, name) => {
  $("stage").scrollIntoView();
  void scan(id, "mainnet", name);
});
showExam(data.exam);
showTestnet(data.testnet);
mainnetSpeed().then(
  (s) => ($("speed").textContent = `Mainnet now: ${(s.measuredMs / 1000).toFixed(3)} s per ledger`),
  () => ($("speed").textContent = "Mainnet aims for 5 s per ledger"),
);
