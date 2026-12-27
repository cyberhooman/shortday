/** The first screen: a headline as wide as the time it talks about, the tapes under it and the scale of real time. */
import type { Finding } from "../src/report.ts";
import { SPEED, count, duration } from "../src/time.ts";
import { $, Line, Spring, el } from "./dom.ts";
import { HOOK, MAX_TAPES, Tapes, type Print, type Tape } from "./tapes.ts";
import { STEPS, headline, scaleFor, type Scale } from "./words.ts";

export type Rule = Finding & { ledgers: number };

/** The slowest and the fastest a tape can be pulled to, as a share of 5 seconds. */
const SLOWEST = STEPS[0]!.ms / SPEED.assumed;
const FASTEST = SPEED.roadmap / SPEED.assumed;

interface Row {
  rule: Rule;
  row: HTMLElement;
  bar: HTMLElement;
  label: HTMLElement;
  value: HTMLElement;
  was: HTMLElement;
}

export class Stage {
  /** Somebody pulls a tape by hand. Gets milliseconds per ledger. */
  onpull: (ms: number) => void = () => {};

  private readonly root = $("stage");
  private readonly bench = $("bench");
  private readonly ruler = $("ruler");
  private readonly lines = [new Line($("line1")), new Line($("line2"))] as const;
  private readonly tapes = Tapes.on($<HTMLCanvasElement>("tapes"));

  private rows: Row[] = [];
  /** The numbers on the scale of real time, and how far along they stand at 5 seconds. */
  private marks: { mark: HTMLElement; share: number }[] = [];
  private scale: Scale = scaleFor(1);
  private ms: number = SPEED.assumed;
  /** Seconds per ledger as a share of 5. */
  private readonly speed = new Spring(1);
  /** How far the tapes are pulled out, 0 to 1. */
  private readonly out = new Spring(1, 90, 17);
  private readonly light = new Spring(0, 30, 11);
  /** A tape swings a little when the mouse brushes it. */
  private readonly touch = new Spring(0, 260, 6);
  private last = 0;
  private frame = 0;
  /** Late frames in a row. After three the picture gets coarser until it stands still. */
  private late = 0;

  constructor() {
    if (this.tapes) this.root.classList.add("drawn");
    new ResizeObserver(() => this.layout()).observe(this.root);
    void document.fonts.ready.then(() => this.layout());
    this.root.addEventListener("pointermove", (e) => {
      this.light.goal = (e.clientX / innerWidth) * 2 - 1;
      this.wake();
    });
    this.bench.addEventListener("pointermove", (e) => (this.touch.speed += Math.max(-1, Math.min(1, e.movementY / 20))));
    this.bench.addEventListener("pointerdown", (e) => this.pull(e));
  }

  /** Puts the rules of a contract on the bench. `pull` lets the tapes come out from the left. */
  show(rules: Rule[], pull: boolean): void {
    this.rows = rules.slice(0, MAX_TAPES).map((rule) => {
      const [name = "", ...more] = rule.functions;
      const bar = el("div", "bar");
      const value = el("b");
      const label = el("p", "label", value, el("span", "", more.length > 0 ? `${name} and ${more.length} more` : name));
      const was = el("span", "was", `${duration(rule.ledgers, SPEED.assumed)} at 5 s`);
      const row = el("div", "row", label, bar, was);
      row.title = `${rule.functions.join(", ")}: ${rule.what}, ${count(rule.ledgers)} ledgers`;
      return { rule, row, bar, label, value, was };
    });
    $("rows").replaceChildren(...this.rows.map((r) => r.row));
    if (pull) this.out.jump(0.05);
    this.out.goal = 1;
    this.write();
    this.layout();
  }

  /** A new speed of the network. */
  go(ms: number, now = false): void {
    this.ms = ms;
    this.speed.goal = ms / SPEED.assumed;
    if (now) this.speed.jump(this.speed.goal);
    this.write();
    this.wake();
  }

  private write(): void {
    const rule = this.rows[0]?.rule;
    const words = rule ? headline(rule.ledgers, this.ms) : (["No fixed time", "found here"] as const);
    this.lines.forEach((line, i) => line.set(words[i]!));
    for (const { rule, value } of this.rows) value.textContent = duration(rule.ledgers, this.ms);
  }

  /** The length of the longest rule at 5 seconds, in pixels. The scale gets smaller when a tape needs more room. */
  private get full(): number {
    return this.ruler.clientWidth / Math.max(1, this.speed.now);
  }

  private share(rule: Rule): number {
    return rule.ledgers / this.rows[0]!.rule.ledgers;
  }

  /** Sizes changed: measure the letters, print the tapes and the scale again. */
  private layout(): void {
    this.lines.forEach((line) => line.measure());
    const longest = this.rows[0]?.rule.ledgers;
    // At half length the numbers still need room next to each other.
    const scale = (this.scale = scaleFor(longest ?? 1, Math.min(8.5, this.ruler.clientWidth / 110)));
    this.marks = [];
    if (longest) {
      const units = longest / scale.ledgers;
      for (let n = 0; n <= units * SLOWEST; n += scale.major) this.marks.push({ mark: el("i", "", String(n)), share: n / units });
      const lengths = this.rows.map((r) => this.ruler.clientWidth * this.share(r.rule));
      this.tapes?.print(lengths, this.rows[0]!.bar.offsetHeight, this.print);
    }
    this.ruler.replaceChildren(...this.marks.map((m) => m.mark), el("span", "", longest ? `real ${scale.unit}` : ""));
    this.wake();
  }

  /** Marks and numbers, as the contract counts them. */
  private readonly print: Print = (pen, index, width, height) => {
    const { rule } = this.rows[index]!;
    const { scale } = this;
    const step = (width * scale.ledgers) / rule.ledgers;
    const units = rule.ledgers / scale.ledgers;
    const size = Math.min(height * 0.5, step * scale.major * 0.32);
    // At half length the hook covers twice as much of the print.
    const clear = units * step - 2 * height * HOOK - 6;
    pen.font = `900 ${size}px Anybody, sans-serif`;
    pen.textAlign = "right";
    for (let i = 0; i * scale.minor <= units + 1e-6; i++) {
      const n = i * scale.minor;
      const major = n % scale.major === 0;
      const tall = major ? 0.56 : (n * 2) % scale.major === 0 ? 0.36 : 0.22;
      const wide = major ? 4 : 2;
      pen.fillRect(n * step - (i > 0 ? wide / 2 : 0), 0, wide, height * tall);
      if (major && n > 0) pen.fillText(String(n), Math.min(clear, n * step - size * 0.16), height * 0.9);
    }
  };

  private wake(): void {
    if (this.frame) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame((now) => this.step(now));
  }

  private step(now: number): void {
    const took = Math.max(0, now - this.last);
    const seconds = Math.min(0.04, took / 1000);
    this.last = now;
    if (this.late < 3) this.late = took > 45 ? this.late + 1 : 0;
    const moving = [this.speed, this.out, this.light, this.touch].map((s) => s.step(seconds)).includes(true);
    if (!moving) this.late = 0;
    this.draw();
    this.frame = moving ? requestAnimationFrame((next) => this.step(next)) : 0;
  }

  private draw(): void {
    const { full, rows } = this;
    this.lines[0].fit(full);
    this.lines[1].fit(rows.length > 0 ? full * this.speed.now : full * 0.72);
    for (const { mark, share } of this.marks) {
      mark.style.left = `${full * share}px`;
      mark.hidden = full * share > this.ruler.clientWidth + 1;
    }
    const zero = this.ruler.getBoundingClientRect().left;
    const top = this.root.getBoundingClientRect().top;
    const swing = (this.speed.speed + this.out.speed * 0.6) * 0.22 + this.touch.now;
    const tapes = rows.map(({ rule, bar, row, label, was }): Tape => {
      const meant = full * this.share(rule);
      const now = meant * this.speed.now * this.out.now;
      row.style.setProperty("--end", `${now}px`);
      row.style.setProperty("--meant", `${meant}px`);
      row.classList.toggle("tight", meant - now < label.offsetWidth + was.offsetWidth + 60);
      const box = bar.getBoundingClientRect();
      return { zero, y: box.top - top + box.height / 2, end: zero + now, meant: zero + meant, swing };
    });
    this.tapes?.draw(tapes, rows[0]?.bar.offsetHeight ?? 1, this.light.now, this.late < 3 ? 1 : 0.5);
  }

  private pull(down: PointerEvent): void {
    if (this.rows.length === 0 || down.button !== 0) return;
    const move = (e: PointerEvent): void => {
      const share = (e.clientX - this.ruler.getBoundingClientRect().left) / this.ruler.clientWidth;
      this.onpull(Math.round(Math.min(SLOWEST, Math.max(FASTEST, share)) * 50) * 100);
    };
    const up = (): void => {
      this.bench.removeEventListener("pointermove", move);
      this.bench.removeEventListener("pointerup", up);
      this.bench.removeEventListener("pointercancel", up);
    };
    this.bench.setPointerCapture(down.pointerId);
    this.bench.addEventListener("pointermove", move);
    this.bench.addEventListener("pointerup", up);
    this.bench.addEventListener("pointercancel", up);
    move(down);
  }
}
