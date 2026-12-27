/** Small helpers for the page. */

export const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

/** A new element. Text is always set as text, because names come from strangers' contracts. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", ...content: (string | Node)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...content);
  return node;
}

export function link(text: string, href: string): HTMLAnchorElement {
  const a = el("a", "", text);
  a.href = href;
  return a;
}

/** People who turned motion off get the end of every movement at once. */
export const still = matchMedia("(prefers-reduced-motion: reduce)");

/** A number that follows its goal like a weight on a spring. */
export class Spring {
  speed = 0;
  now: number;
  goal: number;
  private readonly pull: number;
  private readonly brake: number;

  constructor(start: number, pull = 130, brake = 15) {
    this.now = this.goal = start;
    this.pull = pull;
    this.brake = brake;
  }

  /** Moves on by `seconds`. Says if it is still moving. */
  step(seconds: number): boolean {
    if (still.matches) this.jump(this.goal);
    for (let i = 0; i < 4; i++) {
      this.speed += (((this.goal - this.now) * this.pull - this.speed * this.brake) * seconds) / 4;
      this.now += (this.speed * seconds) / 4;
    }
    if (Math.abs(this.goal - this.now) + Math.abs(this.speed) / 10 > 1e-4) return true;
    this.jump(this.goal);
    return false;
  }

  jump(value: number): void {
    this.goal = this.now = value;
    this.speed = 0;
  }
}

/** A line of big type, set to an exact width: first with the width axis of the font, then by scaling. */
export class Line {
  private widths: [narrow: number, normal: number, wide: number] = [1, 1, 1];
  private readonly node: HTMLElement;

  constructor(node: HTMLElement) {
    this.node = node;
  }

  set(text: string): void {
    this.node.textContent = text;
    this.measure();
  }

  /** The width at three cuts of the font. In between it is a straight line. */
  measure(): void {
    this.node.style.transform = "none";
    this.widths = [50, 100, 150].map((cut) => {
      this.node.style.fontStretch = `${cut}%`;
      return this.node.offsetWidth || 1;
    }) as Line["widths"];
  }

  fit(width: number): void {
    const [narrow, normal, wide] = this.widths;
    const wanted = width < normal ? 100 - (50 * (normal - width)) / (normal - narrow) : 100 + (50 * (width - normal)) / (wide - normal);
    const cut = Math.min(150, Math.max(50, wanted));
    const real = cut < 100 ? normal - ((normal - narrow) * (100 - cut)) / 50 : normal + ((wide - normal) * (cut - 100)) / 50;
    this.node.style.fontStretch = `${cut.toFixed(1)}%`;
    this.node.style.transform = `scaleX(${(width / real).toFixed(4)})`;
  }
}
