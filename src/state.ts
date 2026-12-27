/** What a function has in its hands at one point: stack, locals and memory. */
import { FULL, UNKNOWN, join, open, sameVal, type Val } from "./values.ts";

export interface Slot {
  v: Val;
  size: number;
}
/** Memory in pieces of 128 bytes, so that a copy can share what did not change. */
export type Memory = Map<number, Page>;
export type Page = Map<number, Slot>;
export const NO_PAGE: Page = new Map();
export const pageOf = (address: number): number => Math.floor(address / 128);
export const GONE: Slot = { v: UNKNOWN, size: 0 };

export const MIXED = open(0, FULL, FULL);

export const sameSlot = (a: Slot | undefined, b: Slot | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.size === b.size && sameVal(a.v, b.v));

export interface State {
  stack: Val[];
  locals: Val[];
  memory: Memory;
}

export const padTo = (values: Val[], n: number): Val[] => [...Array(Math.max(0, n - values.length)).fill(UNKNOWN), ...values];

/** Returns the same list when nothing changed. */
export function joinList(x: Val[], y: Val[]): Val[] {
  let out = x;
  x.forEach((v, i) => {
    const joined = y[i] ? join(v, y[i]!) : v;
    if (joined === v) return;
    if (out === x) out = [...x];
    out[i] = joined;
  });
  return out;
}

/** Nothing at an address means that nobody knows what is there. */
export const joinSlots = (a: Slot | undefined, b: Slot | undefined): Slot | undefined => (a && b ? joinSlot(a, b) : undefined);

export function joinSlot(a: Slot, b: Slot): Slot {
  if (sameSlot(a, b)) return a;
  if (a.size === b.size) return { v: join(a.v, b.v), size: a.size };
  // One of them is left over from something else that used this place before.
  return a.size > b.size && sameVal(a.v, MIXED) ? a : { v: MIXED, size: Math.max(a.size, b.size) };
}

export function sameState(a: State, b: State): boolean {
  if (!a.locals.every((v, i) => sameVal(v, b.locals[i]!)) || !a.stack.every((v, i) => sameVal(v, b.stack[i]!))) return false;
  if (a.memory === b.memory) return true;
  if (a.memory.size !== b.memory.size) return false;
  for (const [key, page] of a.memory) {
    const other = b.memory.get(key);
    if (page === other) continue;
    if (page.size !== other?.size) return false;
    for (const [address, slot] of page) if (!sameSlot(slot, other.get(address))) return false;
  }
  return true;
}
