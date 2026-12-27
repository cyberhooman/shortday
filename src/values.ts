/**
 * What the scanner knows about one number in a contract: which constants it can
 * be, and whether the ledger number or the time is in it. Only plain functions,
 * nothing in here knows about WebAssembly.
 */

// What a value was made from.
export const SEQ = 1; // the current ledger number, or that plus something
export const ELAPSED = 2; // the difference between a ledger number and another value
export const TIME = 4;
export const MAX_TTL = 8;
export const DIVIDED = 16; // the ledger number divided by a constant
export const AMOUNT = 32; // elapsed ledgers multiplied by something
export const CONVERTED = 64; // real time divided by 5 seconds, so a number of ledgers
export const MEASURED = 128; // worked out from how fast ledgers really close
export const LEDGERS = SEQ | ELAPSED;

/** The calculations of WASM, in the order in which it numbers them. */
export const MATH = {
  add: 0,
  sub: 1,
  mul: 2,
  divS: 3,
  divU: 4,
  remS: 5,
  remU: 6,
  and: 7,
  or: 8,
  xor: 9,
  shl: 10,
  shrS: 11,
  shrU: 12,
} as const;

export interface Val {
  /** Constants this can be, at most eight. Empty means it was too many. */
  k?: bigint[];
  /** It can also be something unknown. Always the case when `k` is missing. */
  open?: boolean;
  /** Came out of memory, where a write we could not follow may have changed it. */
  loaded?: boolean;
  src: number;
  /**
   * What was added to the unknown part, like the 3 days in `stored + 3 days`.
   * Missing means nothing, empty means too many different things.
   */
  off?: bigint[];
  /** The deadline rules and time spans this value came from, to follow their use. */
  from?: readonly string[];
}

export const UNKNOWN: Val = { src: 0 };
/** A new object each time, so that two unknown values can be told apart. */
export const unknown = (src = 0): Val => ({ src });
export const MAX_CONSTS = 8;
export const U32 = 0xffffffffn;
/** What `saturating_add` and friends fall back to. */
export const LIMITS = new Set([U32, 0x7fffffffn, 0x80000000n, 2n ** 64n - 1n, 2n ** 63n - 1n, 2n ** 63n]);

export const constant = (n: bigint, bits = 64): Val => ({ k: [BigInt.asUintN(bits, n)], src: 0 });
/** The constants of a value that cannot be anything else. */
export const closed = (v: Val): bigint[] | undefined => (v.open ? undefined : v.k);
export const only = (v: Val | undefined): bigint | undefined => (v && !v.open && v.k?.length === 1 ? v.k[0] : undefined);
/** The same, but only when it is certain enough to say which way the code goes. */
export const certain = (v: Val): bigint | undefined => (v.loaded ? undefined : only(v));
export const offsets = (v: Val): bigint[] => v.off ?? [0n];

/** An unknown value with what was added to it. Leaves out what says nothing. */
export function open(src: number, off?: bigint[], k?: bigint[]): Val {
  const out: Val = { src };
  if (off) {
    const list = [...new Set(off)];
    if (list.length > MAX_CONSTS) out.off = [];
    else if (list.length !== 1 || list[0] !== 0n) out.off = list;
  }
  if (k) {
    out.k = k.length > MAX_CONSTS ? [] : k;
    out.open = true;
  }
  return out;
}

/** Too many different numbers to remember. Joining anything to it changes nothing. */
export const FULL = Array.from({ length: MAX_CONSTS + 1 }, (_, i) => BigInt(i + 1));
export const constants = (k: bigint[], src: number, ...from: Val[]): Val =>
  from.some((v) => v.loaded) ? { k, src, loaded: true } : { k, src };

export const isFull = (list: bigint[] | undefined): boolean => list?.length === 0;

/** The same value, remembering which deadline rules went into it. */
export function withOrigin(v: Val, ...parts: Val[]): Val {
  if (parts.every((p) => !p.from)) return v;
  return { ...v, from: [...new Set([...(v.from ?? []), ...parts.flatMap((p) => p.from ?? [])])] };
}

/** Gives back one of the two when it already says it all, so that nothing looks new. */
export function join(a: Val, b: Val): Val {
  if (sameVal(a, b)) return a;
  if (differentClocks(a, b)) return sameVal(a, EITHER_CLOCK) ? a : EITHER_CLOCK;
  const out = withOrigin(joinValues(a, b), a, b);
  return sameVal(out, a) ? a : sameVal(out, b) ? b : out;
}

/** Which of the two clocks a value comes from, when it is only one of them. */
export function clockOf(v: Val): number {
  if (v.src & CONVERTED) return LEDGERS;
  const ledger = (v.src & (LEDGERS | AMOUNT)) !== 0;
  const time = (v.src & TIME) !== 0;
  return ledger === time ? 0 : ledger ? LEDGERS : TIME;
}

/**
 * A ledger number meets a real time. Nobody calculates with both, so these are
 * two variables that used the same place on the stack. Taking them together
 * would turn 7 days in seconds into 604,800 ledgers.
 */
export const differentClocks = (a: Val, b: Val): boolean => clockOf(a) + clockOf(b) === LEDGERS + TIME;

export function joinValues(a: Val, b: Val): Val {
  const src = a.src | b.src;
  const [ka, kb] = [closed(a), closed(b)];
  const all = [...new Set([...(a.k ?? []), ...(b.k ?? [])])];
  if (ka && kb) return all.length > MAX_CONSTS ? open(src, FULL, FULL) : constants(all, src, a, b);
  // "stored, or N when nothing is stored" keeps N. The fallbacks 0 and "the
  // largest number there is" are not lengths, so they are left out.
  const kept = isFull(a.k) || isFull(b.k) ? [] : all.filter((k) => k !== 0n && !LIMITS.has(k));
  const off = isFull(a.off) || isFull(b.off) ? [] : [...new Set([...(ka ? [] : offsets(a)), ...(kb ? [] : offsets(b))])];
  return open(src, off, kept.length > 0 || isFull(a.k) || isFull(b.k) ? kept : undefined);
}

export const sameList = <T>(a: readonly T[] | undefined, b: readonly T[] | undefined): boolean =>
  a === b || (a?.length === b?.length && (a ?? []).every((x, i) => x === b![i]));

export const sameVal = (a: Val, b: Val): boolean =>
  a === b ||
  (a.src === b.src && a.open === b.open && a.loaded === b.loaded && sameList(a.k, b.k) && sameList(a.off, b.off) && sameList(a.from, b.from));

/** What is left when a ledger number met a real time. */
export const EITHER_CLOCK = open(TIME, FULL, FULL);

/** Ledger numbers are often kept in the high half of a 64 bit value. */
export function asLedgers(k: bigint, bits: 32 | 64): number {
  let n = BigInt.asIntN(bits, k);
  if (bits === 64 && (n & U32) === 0n && n !== 0n) n >>= 32n;
  // A negative 32 bit number inside a 64 bit one.
  if (n >= 1n << 31n && n <= U32) n -= 1n << 32n;
  return Number(n);
}

/** One or two ledgers is "the next ledger", and huge values are overflow checks. */
export const isDuration = (n: number): boolean => Math.abs(n) >= 3 && Math.abs(n) < 2 ** 31;

/**
 * The lengths in `span + offset < n`. The compiler turns "at least 1 day and at
 * most 14" into one comparison, `span - 1 day < 13 days`, so a negative offset
 * is the lower end of a range.
 */
export function limits(offs: number[], n: number): number[] {
  const out = new Set<number>();
  for (const off of offs) {
    if (off < 0) out.add(-off);
    out.add(n - off);
  }
  return [...out].filter((x) => x > 0 && isDuration(x));
}

/**
 * `x >= 17280` can be compiled as `x > 17279`, and `x > 200` as `x >= 201`. Show
 * the number the author most likely wrote.
 */
export function roundNumber(n: number): number {
  const nice = (x: number): boolean => x % 10 === 0 || x % 12 === 0;
  if (nice(n)) return n;
  return nice(n + 1) ? n + 1 : nice(n - 1) ? n - 1 : n;
}

export const truth = (yes: boolean): Val => constant(yes ? 1n : 0n);

/** The ten comparisons in the order WASM has them: eq, ne, then lt, gt, le, ge in pairs of signed and unsigned. */
export function compareNumbers(kind: number, a: bigint, b: bigint, bits: 32 | 64): boolean {
  if (kind === 0) return a === b;
  if (kind === 1) return a !== b;
  const signed = kind % 2 === 0;
  const [x, y] = signed ? [BigInt.asIntN(bits, a), BigInt.asIntN(bits, b)] : [a, b];
  return [x < y, x > y, x <= y, x >= y][(kind - 2) >> 1]!;
}

export function combine(kind: number, a: bigint[], b: bigint[], bits: 32 | 64): bigint[] | undefined {
  if (a.length * b.length > MAX_CONSTS) return undefined;
  const out = new Set<bigint>();
  for (const x of a) {
    for (const y of b) {
      const z = compute(kind, x, y, bits);
      if (z === undefined) return undefined;
      out.add(BigInt.asUintN(bits, z));
    }
  }
  return [...out];
}

export function compute(kind: number, x: bigint, y: bigint, bits: 32 | 64): bigint | undefined {
  const s = (v: bigint): bigint => BigInt.asIntN(bits, v);
  const shift = y & BigInt(bits - 1);
  switch (kind) {
    case MATH.add:
      return x + y;
    case MATH.sub:
      return x - y;
    case MATH.mul:
      return x * y;
    case MATH.divS:
      return y === 0n ? undefined : s(x) / s(y);
    case MATH.divU:
      return y === 0n ? undefined : x / y;
    case MATH.remS:
      return y === 0n ? undefined : s(x) % s(y);
    case MATH.remU:
      return y === 0n ? undefined : x % y;
    case MATH.and:
      return x & y;
    case MATH.or:
      return x | y;
    case MATH.xor:
      return x ^ y;
    case MATH.shl:
      return x << shift;
    case MATH.shrS:
      return s(x) >> shift;
    case MATH.shrU:
      return x >> shift;
    default:
      return undefined;
  }
}

/** What was added to an unknown value after one more calculation. */
export function moveOffsets(kind: number, a: Val, b: Val, bits: 32 | 64): bigint[] | undefined {
  const signed = (n: bigint): bigint => BigInt.asIntN(bits, n);
  const [ka, kb] = [closed(a), closed(b)];
  if (kind === MATH.add || (kind === MATH.sub && !ka)) {
    const [x, y] = [ka ?? offsets(a), kb ?? offsets(b)];
    if (x.length * y.length > MAX_CONSTS) return undefined;
    return x.flatMap((p) => y.map((q) => signed(kind === MATH.add ? p + q : p - q)));
  }
  const fixed = ka ?? kb;
  const off = (ka ? b : a).off;
  if (!off || fixed?.length !== 1) return undefined;
  // Packing: a mask for one half, a small type tag, or a shift by 32.
  if (kind === MATH.and && (fixed[0] === U32 || fixed[0] === U32 << 32n)) return off;
  if (kind === MATH.or && fixed[0]! <= 0xffn) return off;
  if (only(b) !== 32n) return undefined;
  if (kind === MATH.shl) return off.map((n) => signed(n << 32n));
  return kind === MATH.shrS || kind === MATH.shrU ? off.map((n) => n >> 32n) : undefined;
}

/** A smaller piece of a stored value. */
export function partOf(v: Val, at: number, size: number): Val {
  const k = closed(v);
  const out = k
    ? { k: k.map((n) => BigInt.asUintN(size * 8, n >> BigInt(at * 8))), src: v.src, loaded: true }
    : unknown(v.src);
  return withOrigin(out, v);
}

export const mapConst = (v: Val, f: (x: bigint) => bigint): Val => (v.k ? { ...v, k: v.k.map(f) } : v);

export const printVal = (v: Val): string =>
  `${v.k?.join("/") ?? ""}${v.open || !v.k ? "?" : ""}${v.loaded ? "m" : ""}:${v.src}:${v.off?.join("/") ?? ""}:${v.from?.join("/") ?? ""}`;

/** A name of up to nine letters is packed into one number, six bits a letter. */
export function smallSymbol(name: string): bigint {
  const letters = "_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  const body = [...name].reduce((n, c) => (n << 6n) | BigInt(letters.indexOf(c) + 1), 0n);
  return (body << 8n) | 14n;
}
