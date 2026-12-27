/**
 * Finds the places where a compiled Soroban contract measures time in ledgers.
 *
 * It runs every exported function with unknown inputs and follows two things
 * through the code: constant numbers, and the current ledger number. When one
 * meets the other, or a constant reaches an `extend_ttl` host call, that is a
 * rule written in ledgers. Nothing is executed and no source code is needed.
 *
 * It is a best effort reading, so it also says where it is not sure. A function
 * that can reach the ledger number always gets at least one rule, even if that
 * rule is only "unread": it uses the ledger number and we could not see how.
 */
import { GONE, joinList, joinSlot, joinSlots, NO_PAGE, padTo, pageOf, sameSlot, sameState, type Memory, type Page, type Slot, type State } from "./state.ts";
import {
  AMOUNT,
  asLedgers,
  certain,
  closed,
  combine,
  compareNumbers,
  constant,
  constants,
  CONVERTED,
  differentClocks,
  DIVIDED,
  EITHER_CLOCK,
  ELAPSED,
  isDuration,
  join,
  LEDGERS,
  limits,
  mapConst,
  MATH,
  MAX_TTL,
  MEASURED,
  moveOffsets,
  offsets,
  only,
  open,
  partOf,
  printVal,
  roundNumber,
  SEQ,
  smallSymbol,
  TIME,
  truth,
  U32,
  UNKNOWN,
  unknown,
  withOrigin,
  type Val,
} from "./values.ts";
import { MAX_STORAGE_LIFE } from "./time.ts";
import { OP, parseWasm, type Func, type Instr, type WasmModule } from "./wasm.ts";

export type StorageKind = "temporary" | "persistent" | "instance" | "code" | "unknown";

/** Storage kept alive for a number of ledgers. */
export interface TtlRule {
  kind: "ttl";
  fn: string;
  storage: StorageKind;
  /** Extend only when fewer ledgers than this are left. */
  threshold?: number;
  /** Undefined when the length is not in the code. */
  ledgers?: number;
}

/** How the ledger number is used. */
export type ClockUse =
  // A length of time in ledgers that is written in the code.
  | "deadline" // now + N ledgers
  | "elapsed" // ledgers since or until something, compared with N
  | "epoch" // ledgers divided by N, so periods of N ledgers
  | "spread" // an amount that is paid out or built up over N ledgers
  // Something to look at. The length is missing, or it is not a plain rule.
  | "approval" // now + N ledgers, and only used as the end of a token approval
  | "rounded" // ledger number rounded to a multiple of N, usual for approvals
  | "rate" // something changes with every ledger that passes
  | "absolute" // compared with one fixed ledger number
  | "converted" // real time divided by 5 seconds to get ledgers
  | "seconds" // ledgers multiplied by 5 seconds to get real time
  | "variable" // compared with a number from storage, the caller or a calculation
  | "unread" // reaches the ledger number, and we could not see what for
  // Ledger speed does not change what these mean.
  | "saved" // written down or sent on, to be compared later or somewhere else
  | "same" // only checks whether it is still the same ledger
  | "storage" // only decides how long storage lives, up to a real deadline
  | "speed"; // ledgers divided by real time, a measured speed

export interface ClockRule {
  kind: "clock";
  fn: string;
  use: ClockUse;
  ledgers?: number;
}

/** A number that looks like days of 5 second ledgers, in a contract that uses the ledger number. */
export interface HintRule {
  kind: "hint";
  fn: string;
  ledgers: number;
}

export type Rule = TtlRule | ClockRule | HintRule;

export interface Analysis {
  rules: Rule[];
  /** Exported functions that can reach the ledger number. */
  readsLedger: string[];
  /** Exported functions that read real time. */
  readsTime: string[];
  /** All exported functions. */
  functions: string[];
  /** True when some code could not be followed to the end. */
  partial: boolean;
}

/** The host functions that matter here. A contract imports them under these short names. */
const HOST = {
  get_ledger_sequence: "x.3",
  get_ledger_timestamp: "x.4",
  get_max_live_until_ledger: "x.8",
  contract_event: "x.1",
  put_contract_data: "l._",
  extend_contract_data_ttl: "l.7",
  extend_contract_data_ttl_v2: "l.f",
  extend_current_contract_instance_and_code_ttl: "l.8",
  extend_contract_instance_and_code_ttl: "l.9",
  extend_contract_instance_and_code_ttl_v2: "l.g",
  extend_contract_instance_ttl: "l.c",
  extend_contract_code_ttl: "l.d",
  call: "d._",
  try_call: "d.0",
  vec_new_from_linear_memory: "v.g",
  map_new_from_linear_memory: "m.9",
  sparse_map_new_from_linear_memory: "m.b",
  map_unpack_to_linear_memory: "m.a",
  sparse_map_unpack_to_linear_memory: "m.c",
  vec_unpack_to_linear_memory: "v.h",
  bytes_copy_to_linear_memory: "b.1",
  string_copy_to_linear_memory: "b.g",
  symbol_copy_to_linear_memory: "b.h",
} as const;

type Helper = "copy" | "fill" | "multiply" | "divide" | "none";

const MAX_STEPS = 600_000;
/** For each function that is left when the steps above are used up. */
const EXTRA_STEPS = 50_000;
const MAX_DEPTH = 40;
const MAX_TURNS = 64;
const MAX_SUMMARIES = 6;
/** Smaller numbers compared with the ledger number are not real ledgers. */
const FIRST_SOROBAN_LEDGER = 50_000_000;
const DAY = 17_280;
/** Dividing a time by one of these turns it into ledgers of 5 seconds. */
const FIVE_SECONDS = new Set([5n, 5_000n]);
/** Multiples of 86,400 that people write when they mean seconds. */
const DAYS_IN_SECONDS = new Set([
  1, 2, 3, 4, 5, 7, 10, 14, 15, 20, 21, 28, 30, 35, 40, 45, 50, 56, 60, 70, 75, 80, 84, 90, 100, 120, 150, 180, 182, 200,
  250, 270, 300, 360, 364, 365, 366, 400, 500, 720, 730,
]);

/** Marks a value that has the current ledger number in it. */
const NOW = "now";

/** The symbol `approve`, the way a contract passes it to a call. */
const APPROVE = smallSymbol("approve");

interface Frame {
  start: number;
  end: number;
  loop: boolean;
  /** Stack height below the block, and how many values a branch carries. */
  height: number;
  arity: number;
  /** State joined from every branch to this label. */
  incoming: State | undefined;
  /** For a loop its start, for an `if` the state the other side begins with. */
  entry: State | undefined;
  passes: number;
  /**
   * False once a turn of this loop depended on something unknown. As long as it
   * is true the loop is followed turn by turn, like one that copies four values.
   */
  certain: boolean;
  turns: number;
  /** State joined from the turns that ended below the loop. */
  out: State | undefined;
}

/** What one call did, so that the same call does not have to be read again. */
interface Summary {
  /** What it found in memory. The summary only holds while that is the same. */
  reads: [address: number, slot: Slot | undefined][];
  writes: [address: number, slot: Slot][];
  globals: Val[];
  out: Val[];
}

export function analyzeWasm(bytes: Uint8Array): Analysis {
  return new Analyzer(parseWasm(bytes)).run();
}

class Analyzer {
  private readonly mod: WasmModule;
  private readonly rules = new Map<string, Rule>();
  private readonly readsTime = new Set<string>();
  /** Harmless uses per function, reported when it has no other finding. */
  private readonly harmless = new Map<string, Set<ClockUse>>();
  private partial = false;
  /** Where the constant data lives. Numbers in there are addresses. */
  private readonly dataEnd: number;
  private readonly helpers = new Map<number, Helper>();

  // Reset for every exported function.
  private root = "";
  private steps = 0;
  private globals: Val[] = [];
  /** What the function that is being read has written so far. */
  private memory: Memory = new Map();
  /** The same for every function that is waiting for it, outermost first. */
  private outer: Memory[] = [];
  /** False when a saved state still uses the same map. */
  private memoryIsOurs = true;
  /** The pages in it that no saved state uses. */
  private ownPages = new Set<number>();
  private summaries = new Map<string, Summary[]>();
  private active = new Set<number>();
  /** Functions that were read to the end at least once. */
  private finished = new Set<number>();
  /** What the function that is being read found in memory from before. */
  private found = new Map<number, Slot | undefined>();
  /** Values of unknown length that the ledger number was compared with. */
  private variable = new Set<Val>();
  /** What a ledger number was subtracted from, or the other way round. */
  private subtracted = new Set<Val>();
  /** Large constants in the code, and the ones that a rule already explains. */
  private numbers = new Set<number>();
  private explained = new Set<number>();

  /** Which instruction is being read, as function:position. */
  private at = "";
  /** What the calculation that is being read now made: deadlines and spans. */
  private made: string[] = [];
  /** Where deadlines went: a token approval, storage life, or somewhere else. */
  private readonly approved = new Set<string>();
  private readonly storageLife = new Set<string>();
  private readonly usedElsewhere = new Set<string>();
  /** For every "elapsed" rule, the spans it was compared with. */
  private readonly spansOf = new Map<string, Set<string>>();

  constructor(mod: WasmModule) {
    this.mod = mod;
    this.dataEnd = Math.max(0, ...mod.data.map((d) => d.offset + d.bytes.length));
  }

  run(): Analysis {
    const names: string[] = [];
    const readsLedger: string[] = [];
    const canRead = this.functionsThatReach("x", "3");
    // A setup function saves or limits a length that another function uses.
    const usesLedger = [...this.mod.exports.values()].some((index) => canRead.has(index));
    const canSave = this.functionsThatReach("l", "_");
    for (const [name, index] of this.mod.exports) {
      const func = this.mod.funcs[index - this.mod.imports.length];
      if (!func || name === "_") continue;
      names.push(name);
      if (canRead.has(index)) readsLedger.push(name);
      this.root = name;
      this.steps = 0;
      this.globals = this.mod.globals.map((g) => (g === undefined ? UNKNOWN : constant(g, 32)));
      this.forgetMemory();
      this.summaries.clear();
      this.active.clear();
      this.finished.clear();
      this.variable.clear();
      this.subtracted.clear();
      this.numbers.clear();
      this.explained.clear();
      this.call(index, unknowns(func));
      if (this.steps > MAX_STEPS) this.readTheRest(index);
      this.addVariable();
      if (canRead.has(index) || (usesLedger && canSave.has(index))) this.addHints();
    }
    this.sortOutUses();
    const explained = new Set([...this.rules.values()].filter((r) => r.kind === "clock").map((r) => r.fn));
    for (const fn of readsLedger) {
      if (explained.has(fn)) continue;
      for (const use of this.harmless.get(fn) ?? ["unread" as const]) this.clock(use, undefined, fn);
    }
    return {
      rules: [...this.rules.values()],
      readsLedger,
      readsTime: [...this.readsTime],
      functions: names,
      partial: this.partial,
    };
  }

  private forgetMemory(): void {
    this.memory = new Map();
    this.memoryIsOurs = true;
    this.ownPages = new Set();
    this.outer = [];
    this.found = new Map();
  }

  /**
   * The function was too big to follow from start to end. Read every function
   * it can call on its own then, which still finds the numbers written there.
   */
  private readTheRest(start: number): void {
    const { imports, funcs } = this.mod;
    const all = new Set([start]);
    for (const index of all) {
      for (const ins of funcs[index - imports.length]?.code ?? []) if (ins.op === OP.call) all.add(Number(ins.a));
    }
    for (const index of all) {
      const func = funcs[index - imports.length];
      if (!func || this.finished.has(index)) continue;
      this.steps = MAX_STEPS - EXTRA_STEPS;
      this.globals = this.mod.globals.map((g) => (g === undefined ? UNKNOWN : constant(g, 32)));
      this.forgetMemory();
      this.call(index, unknowns(func));
    }
  }

  private helperKind(index: number): Helper | undefined {
    let kind = this.helpers.get(index);
    if (kind === undefined) {
      kind = kindOfHelper(this.mod.funcs[index - this.mod.imports.length]!);
      this.helpers.set(index, kind);
    }
    return kind === "none" ? undefined : kind;
  }

  /** Every function from which a call to this host function can be reached. */
  private functionsThatReach(module: string, name: string): Set<number> {
    const { imports, funcs, table } = this.mod;
    const callers = new Map<number, number[]>();
    const add = (callee: number, caller: number): void => {
      const list = callers.get(callee);
      if (list) list.push(caller);
      else callers.set(callee, [caller]);
    };
    funcs.forEach((f, i) => {
      for (const ins of f.code) {
        if (ins.op === OP.call) add(Number(ins.a), i + imports.length);
        // A call through the table can go to any function in it.
        else if (ins.op === OP.callIndirect) for (const t of table) add(t, i + imports.length);
      }
    });
    const found = new Set(imports.flatMap((f, i) => (f.module === module && f.name === name ? [i] : [])));
    for (const f of found) for (const caller of callers.get(f) ?? []) found.add(caller);
    return found;
  }

  /** Now that every use is known, decide what the deadlines and spans are. */
  private sortOutUses(): void {
    for (const [key, rule] of this.rules) {
      if (rule.kind !== "clock") continue;
      if (rule.use === "deadline" && !this.usedElsewhere.has(key)) {
        if (this.approved.has(key)) this.rules.set(key, { ...rule, use: "approval" });
        // `extend_ttl(key, low, now + N)` asks for far more than the network
        // gives, so the data simply lives as long as the network allows.
        else if (this.storageLife.has(key)) this.onlyStorage(key, rule);
      }
      // "If more than N ledgers are left, keep the storage that long." The real
      // deadline sets the storage life here, so N is not a rule for anybody.
      const spans = this.spansOf.get(key);
      if (spans && [...spans].every((s) => this.storageLife.has(s))) this.onlyStorage(key, rule);
    }
    // The same length found twice in one function is one rule.
    for (const [key, rule] of this.rules) {
      if (rule.kind !== "clock" || rule.use !== "elapsed") continue;
      const twin = this.rules.get(`clock|${rule.fn}|deadline|${rule.ledgers}`);
      if (twin?.kind === "clock" && twin.use === "deadline") this.rules.delete(key);
    }
  }

  private onlyStorage(key: string, rule: ClockRule): void {
    this.rules.delete(key);
    this.note("storage", rule.fn);
  }

  private note(use: ClockUse, fn = this.root): void {
    const known = this.harmless.get(fn);
    if (known) known.add(use);
    else this.harmless.set(fn, new Set([use]));
  }

  /**
   * A comparison before `a - b` is usually only there so that the subtraction
   * cannot go below zero. Count it when nothing else explains the function.
   */
  private addVariable(): void {
    if ([...this.variable].some((v) => !this.subtracted.has(v))) this.clock("variable");
    else if (
      this.variable.size > 0 &&
      ![...this.rules.values()].some((r) => r.kind === "clock" && r.fn === this.root)
    ) {
      this.clock("variable");
    }
  }

  /** Numbers that look like days of ledgers, where no rule explains them. */
  private addHints(): void {
    const extendsStorage = [...this.rules.values()].some((r) => r.kind === "ttl" && r.fn === this.root);
    for (const n of this.numbers) {
      if (n === MAX_STORAGE_LIFE && extendsStorage) continue;
      // `days * 17280` is explained by the length that came out of it.
      if ([...this.explained].some((x) => x === n || (n === DAY && x % n === 0))) continue;
      this.rules.set(`hint|${this.root}|${n}`, { kind: "hint", fn: this.root, ledgers: n });
    }
  }

  private clock(use: ClockUse, ledgers?: number, fn = this.root): string {
    const key = `clock|${fn}|${use}|${ledgers}`;
    if (use === "deadline" || use === "rate") this.made.push(key);
    if (ledgers !== undefined) this.explained.add(ledgers);
    if (!this.rules.has(key)) {
      this.rules.set(key, { kind: "clock", fn, use, ...(ledgers === undefined ? {} : { ledgers }) });
    }
    return key;
  }

  private ttl(storage: StorageKind, threshold: Val | undefined, extendTo: Val): void {
    if (extendTo.src & CONVERTED) this.clock("converted");
    // Temporary data is gone at the end of its life, so there it is a deadline.
    this.follow(extendTo, this.storageLife, storage === "temporary" ? "span|" : "");
    // Zero shows up as the fallback of a subtraction. It is not a length.
    const lengths = (v: Val | undefined): number[] => (v?.k ?? []).map((k) => Number(k >> 32n)).filter(isDuration);
    const low = lengths(threshold);
    const high = lengths(extendTo);
    for (const n of [...low, ...high]) this.explained.add(n);
    for (const ledgers of high) {
      const rule: TtlRule = { kind: "ttl", fn: this.root, storage, ledgers };
      if (low.length === 1) rule.threshold = low[0]!;
      this.rules.set(`ttl|${this.root}|${storage}|${rule.threshold}|${ledgers}`, rule);
    }
    if (extendTo.src & LEDGERS) this.note("storage");
    else if ((!extendTo.k || extendTo.open) && !(extendTo.src & (MAX_TTL | CONVERTED | MEASURED))) {
      this.rules.set(`ttl|${this.root}|${storage}|?`, { kind: "ttl", fn: this.root, storage });
    }
  }

  private call(index: number, args: Val[]): Val[] {
    const host = this.mod.imports[index];
    if (host) return this.hostCall(host.module, host.name, args, host.type.results);
    const func = this.mod.funcs[index - this.mod.imports.length];
    if (!func) return [];
    if (this.active.has(index)) return Array(func.type.results).fill(UNKNOWN);
    if (this.active.size >= MAX_DEPTH || this.steps > MAX_STEPS) {
      this.partial = true;
      return Array(func.type.results).fill(UNKNOWN);
    }
    const helper = this.helperKind(index);
    if (helper) return this.runHelper(helper, args);
    const key = `${index}|${[...args, ...this.globals].map(printVal).join(",")}`;
    const known = this.summaries.get(key) ?? [];
    const wide = known[MAX_SUMMARIES];
    const again =
      known.find((s) => s.reads.every(([a, slot]) => sameSlot(this.peek(a), slot))) ??
      (wide?.reads.every(([a, slot]) => sameSlot(slot, joinSlots(slot, this.peek(a)))) ? wide : undefined);
    if (again) {
      for (const [a] of again.reads) this.slotAt(a);
      for (const [a, slot] of again.writes) this.write(a, slot);
      this.globals = [...again.globals];
      return again.out;
    }

    const [memory, ours, pages, foundBefore] = [this.memory, this.memoryIsOurs, this.ownPages, this.found];
    const reads = new Map<number, Slot | undefined>();
    // A function that is called over and over with other memory is read once
    // more with everything it has seen, and then not again for each of them.
    if (known.length >= MAX_SUMMARIES) {
      for (const s of known) for (const [a, slot] of s.reads) reads.set(a, joinSlots(reads.has(a) ? reads.get(a) : this.peek(a), slot));
    }
    const given = new Map([...reads].flatMap(([a, slot]) => (slot ? [[a, slot] as const] : [])));
    this.outer.push(memory);
    this.memory = new Map();
    this.memoryIsOurs = true;
    this.ownPages = new Set();
    for (const [a, slot] of given) this.write(a, slot);
    this.found = reads;
    this.active.add(index);
    const out = this.execute(func, args, index);
    this.active.delete(index);
    if (this.steps <= MAX_STEPS) this.finished.add(index);

    // Memory below the stack pointer belonged to the call and is dead now.
    const stackPointer = Number(only(this.globals[0]) ?? 0n);
    const writes = [...this.memory.values()].flatMap((page) => [...page]).filter(([a, slot]) => a >= stackPointer && given.get(a) !== slot);
    this.outer.pop();
    this.memory = memory;
    this.memoryIsOurs = ours;
    this.ownPages = pages;
    this.found = foundBefore;
    for (const a of reads.keys()) this.slotAt(a);
    for (const [a, slot] of writes) this.write(a, slot);
    known[Math.min(known.length, MAX_SUMMARIES)] = { reads: [...reads], writes, globals: [...this.globals], out };
    this.summaries.set(key, known);
    return out;
  }

  private peek(address: number): Slot | undefined {
    return this.memory.get(pageOf(address))?.get(address) ?? this.before(address);
  }

  /** What was in memory at an address when the current function was called. */
  private before(address: number): Slot | undefined {
    const page = pageOf(address);
    for (let i = this.outer.length - 1; i >= 0; i--) {
      const slot = this.outer[i]!.get(page)?.get(address);
      if (slot) return slot;
    }
    return undefined;
  }

  /** What is in memory at an address. Remembers what came from before the call. */
  private slotAt(address: number): Slot | undefined {
    const slot = this.memory.get(pageOf(address))?.get(address);
    if (slot) return slot;
    const older = this.before(address);
    this.found.set(address, older);
    return older;
  }

  private write(address: number, slot: Slot): void {
    if (!this.memoryIsOurs) {
      this.memory = new Map(this.memory);
      this.memoryIsOurs = true;
      this.ownPages = new Set();
    }
    const key = pageOf(address);
    let page = this.memory.get(key);
    if (!page || !this.ownPages.has(key)) {
      page = new Map(page);
      this.memory.set(key, page);
      this.ownPages.add(key);
    }
    page.set(address, slot);
  }

  /** The compiler's own helpers, which every contract brings along. */
  private runHelper(kind: Helper, args: Val[]): Val[] {
    const to = only(args[0]);
    if (kind === "copy" || kind === "fill") {
      if (to !== undefined) this.copyMemory(Number(to), kind === "copy" ? only(args[1]) : undefined, only(args.at(-1)));
      return [args[0]!];
    }
    // (result, a low, a high, b low, b high), sometimes without a high part.
    const b = args[3]!;
    const parts = kind === "multiply" ? args.slice(1).filter((v) => only(v) !== 0n) : [args[1]!, b];
    const zero = constant(0n);
    const ledger = parts.find((v) => v.src & (LEDGERS | AMOUNT)) ?? parts[0] ?? zero;
    const other = parts.find((v) => v !== ledger) ?? zero;
    const out = kind === "multiply" ? this.math(2, 64, ledger, other) : this.math(4, 64, args[1]!, b);
    if (to === undefined) return [];
    const small = kind === "multiply" && (closed(out)?.every((k) => k < 2n ** 53n) ?? false);
    const low = small || !closed(out) ? out : unknown(out.src);
    this.write(Number(to), { v: low, size: 8 });
    this.write(Number(to) + 8, { v: small ? zero : withOrigin(unknown(out.src), out), size: 8 });
    return [];
  }

  private spreadOver(amount: Val, divisor: Val): void {
    for (const k of divisor.k ?? []) {
      const n = Number(k);
      if (!looksLikeLedgers(n)) continue;
      this.forgetRates(amount);
      this.clock("spread", n);
    }
  }

  /** The division that follows says more than "it moves with every ledger". */
  private forgetRates(...parts: Val[]): void {
    for (const v of parts) for (const key of v.from ?? []) if (key.includes("|rate|")) this.rules.delete(key);
  }

  private hostCall(module: string, name: string, args: Val[], results: number): Val[] {
    const id = `${module}.${name}`;
    const storageOf = (v: Val): StorageKind => {
      const n = only(v);
      return n === 0n ? "temporary" : n === 1n ? "persistent" : n === 2n ? "instance" : "unknown";
    };
    switch (id) {
      case HOST.get_ledger_sequence:
        return [{ src: SEQ, from: [NOW] }];
      case HOST.get_ledger_timestamp:
        this.readsTime.add(this.root);
        return [{ src: TIME }];
      case HOST.get_max_live_until_ledger:
        return [{ src: MAX_TTL }];
      case HOST.extend_contract_data_ttl:
        this.ttl(storageOf(args[1]!), args[2], args[3]!);
        break;
      case HOST.extend_contract_data_ttl_v2:
        this.ttl(storageOf(args[1]!), undefined, args[2]!);
        break;
      case HOST.extend_current_contract_instance_and_code_ttl:
        this.ttl("instance", args[0], args[1]!);
        break;
      case HOST.extend_contract_instance_and_code_ttl:
      case HOST.extend_contract_instance_ttl:
        this.ttl("instance", args[1], args[2]!);
        break;
      case HOST.extend_contract_code_ttl:
        this.ttl("code", args[1], args[2]!);
        break;
      case HOST.extend_contract_instance_and_code_ttl_v2:
        this.ttl("instance", undefined, args[2]!);
        break;
      case HOST.call:
      case HOST.try_call:
        this.follow(args[2], only(args[1]) === APPROVE ? this.approved : this.usedElsewhere);
        break;
      case HOST.put_contract_data:
        this.follow(args[1], this.usedElsewhere);
        this.savedOrSent(args[1]);
        break;
      case HOST.contract_event:
        this.follow(args[1], this.usedElsewhere);
        this.savedOrSent(args[1]);
        break;
      default:
        this.forgetOverwritten(id, args);
    }
    const packed = "ivm".includes(module) ? [...args, ...this.packedValues(id, args)] : [];
    let src = 0;
    if (module === "i") {
      // Number conversions keep what the value was made from.
      src = args.reduce((s, v) => s | v.src, 0);
      if (WIDE_MATH.test(name) && src & (LEDGERS | AMOUNT)) {
        if (src & LEDGERS) this.clock("rate");
        src = AMOUNT;
      }
    }
    return Array.from({ length: results }, () => withOrigin(unknown(src), ...packed));
  }

  /** Values packed into a list or a struct only leave their mark in `from`. */
  private savedOrSent(value: Val | undefined): void {
    if (value && (value.src & SEQ || value.from?.includes(NOW))) this.note("saved");
  }

  private follow(value: Val | undefined, to: Set<string>, kind = ""): void {
    for (const key of value?.from ?? []) if (key.startsWith(kind)) to.add(key);
  }

  /** The values in memory that a host call packs into a new vector or map. */
  private packedValues(id: string, args: Val[]): Val[] {
    const at: Record<string, [pos: number, len: number]> = {
      [HOST.vec_new_from_linear_memory]: [0, 1],
      [HOST.map_new_from_linear_memory]: [1, 2],
      [HOST.sparse_map_new_from_linear_memory]: [1, 2],
    };
    const spec = at[id];
    const pos = spec && only(args[spec[0]]);
    const len = spec && only(args[spec[1]]);
    if (pos === undefined || len === undefined) return [];
    const from = Number(pos >> 32n);
    const count = Math.min(Number(len >> 32n), 256);
    return Array.from({ length: count }, (_, i) => this.slotAt(from + i * 8)?.v ?? UNKNOWN);
  }

  /** Some host calls write their answer into memory. What was there is gone. */
  private forgetOverwritten(id: string, args: Val[]): void {
    const at: Record<string, [pos: number, len: number, width: number]> = {
      [HOST.map_unpack_to_linear_memory]: [2, 3, 8],
      [HOST.sparse_map_unpack_to_linear_memory]: [2, 3, 8],
      [HOST.vec_unpack_to_linear_memory]: [1, 2, 8],
      [HOST.bytes_copy_to_linear_memory]: [2, 3, 1],
      [HOST.string_copy_to_linear_memory]: [2, 3, 1],
      [HOST.symbol_copy_to_linear_memory]: [2, 3, 1],
    };
    const spec = at[id];
    const pos = spec && only(args[spec[0]]);
    const len = spec && only(args[spec[1]]);
    if (!spec || pos === undefined) return;
    const from = Number(pos >> 32n);
    this.forget(from, len === undefined ? undefined : Number(len >> 32n) * spec[2]);
  }

  /** Something unknown was written here. Without a length it can be a lot. */
  private forget(from: number, length = 65_536): void {
    const known = new Set<number>();
    for (const memory of [...this.outer, this.memory]) {
      for (const [key, page] of memory) {
        if (key < pageOf(from) || key > pageOf(from + length)) continue;
        for (const a of page.keys()) if (a >= from && a < from + length) known.add(a);
      }
    }
    for (const a of known) this.write(a, GONE);
  }

  private joinState(a: State, b: State): State {
    const stack = joinList(a.stack, b.stack);
    const locals = joinList(a.locals, b.locals);
    const memory = this.joinMemory(a.memory, b.memory);
    return stack === a.stack && locals === a.locals && memory === a.memory ? a : { stack, locals, memory };
  }

  /** An address that only one side wrote to still has its older value on the other. */
  private joinMemory(a: Memory, b: Memory): Memory {
    if (a === b) return a;
    // Most joins change little, so copy only when there is something to change.
    let out = a;
    const joinOne = (key: number, mine: Page | undefined, other: Page | undefined): void => {
      if (mine === other) return;
      const joined = this.joinPage(mine, other);
      if (joined === mine) return;
      if (out === a) out = new Map(a);
      out.set(key, joined);
    };
    for (const [key, page] of b) joinOne(key, a.get(key), page);
    for (const [key, page] of a) if (!b.has(key)) joinOne(key, page, undefined);
    return out;
  }

  private joinPage(a: Page = NO_PAGE, b: Page = NO_PAGE): Page {
    if (a === b) return a;
    let out = a;
    const set = (address: number, slot: Slot): void => {
      if (out === a) out = new Map(a);
      out.set(address, slot);
    };
    for (const [address, slot] of b) {
      const mine = a.get(address);
      if (mine === slot) continue;
      const other = mine ?? this.before(address);
      const joined = other ? joinSlot(other, slot) : slot;
      if (joined !== mine) set(address, joined);
    }
    for (const [address, slot] of a) {
      if (b.has(address)) continue;
      const other = this.before(address);
      const joined = other ? joinSlot(slot, other) : slot;
      if (joined !== slot) set(address, joined);
    }
    return out;
  }

  private execute(func: Func, args: Val[], index: number): Val[] {
    const code = func.code;
    const resultCount = func.type.results;
    const zero = constant(0n);
    let locals: Val[] = [...args, ...Array(func.locals).fill(zero)];
    let stack: Val[] = [];
    const frames: Frame[] = [
      newFrame(-1, code.length - 1, false, 0, resultCount),
    ];
    const pop = (): Val => stack.pop() ?? UNKNOWN;
    const popN = (n: number): Val[] => (n === 0 ? [] : stack.splice(Math.max(0, stack.length - n), n));
    const save = (carried = stack): State => {
      this.memoryIsOurs = false;
      return { stack: [...carried], locals: [...locals], memory: this.memory };
    };
    const restore = (s: State): void => {
      stack = [...s.stack];
      locals = [...s.locals];
      this.memory = s.memory;
      this.memoryIsOurs = false;
    };

    const branch = (depth: number): void => {
      const frame = frames[frames.length - 1 - depth];
      if (!frame) return;
      const carried = frame.arity === 0 ? [] : stack.slice(-frame.arity);
      const next = save([...stack.slice(0, frame.height), ...carried]);
      frame.incoming = frame.incoming ? this.joinState(frame.incoming, next) : next;
    };

    /** What a condition is, when it is made of numbers that are in the code. */
    const decided = (condition: Val): boolean | undefined => {
      const n = certain(condition);
      if (n !== undefined) return n !== 0n;
      for (const f of frames) f.certain = false;
      return undefined;
    };

    let pc = 0;
    /** Code after a branch cannot run. Jump to the next place that can. */
    const skipToLiveCode = (): void => {
      const frame = frames.at(-1)!;
      const start = frame.start >= 0 ? code[frame.start]! : undefined;
      if (start?.op === OP.if && start.else !== undefined && pc <= start.else && frame.entry) {
        // Dead end of the `then` side. Continue with the `else` side.
        restore(frame.entry);
        frame.entry = undefined;
        pc = start.else + 1;
        return;
      }
      pc = frame.end;
      dead = true;
    };
    let dead = false;

    while (pc < code.length) {
      if (++this.steps > MAX_STEPS) {
        this.partial = true;
        break;
      }
      const ins = code[pc]!;
      const op = ins.op;
      this.at = `${index}:${pc}`;

      if (op === OP.end) {
        const frame = frames.pop()!;
        if (frame.loop && frame.incoming && frame.certain && frame.passes === 0 && frame.turns < MAX_TURNS) {
          const next = frame.incoming;
          const out = dead ? frame.out : frame.out ? this.joinState(frame.out, save()) : save();
          frames.push({ ...frame, incoming: undefined, entry: next, out, turns: frame.turns + 1 });
          restore(next);
          dead = false;
          pc = frame.start + 1;
          continue;
        }
        if (frame.loop && frame.incoming && frame.passes < 3 && frame.entry) {
          // Run the loop again with everything a previous turn could have changed.
          const merged = this.joinState(frame.entry, frame.incoming);
          if (!sameState(merged, frame.entry)) {
            frames.push({ ...frame, incoming: undefined, entry: merged, passes: frame.passes + 1 });
            restore(merged);
            dead = false;
            pc = frame.start + 1;
            continue;
          }
        }
        // Other ways to get here: a branch, or an `if` without `else` not taken.
        const opener = frame.start >= 0 ? code[frame.start]! : undefined;
        const skipped = opener?.op === OP.if && opener.else === undefined ? frame.entry : undefined;
        for (const other of [frame.loop ? frame.out : frame.incoming, skipped]) {
          if (!other) continue;
          restore(dead ? other : this.joinState(other, save()));
          dead = false;
        }
        if (frames.length === 0) break;
        if (dead) {
          skipToLiveCode();
          continue;
        }
        pc++;
        continue;
      }

      if (op === OP.else) {
        // End of the `then` side reached. Save it and start the `else` side.
        const frame = frames.at(-1)!;
        const done = save();
        frame.incoming = frame.incoming ? this.joinState(frame.incoming, done) : done;
        if (frame.entry) {
          restore(frame.entry);
          frame.entry = undefined;
          pc++;
        } else {
          pc = frame.end;
          dead = true;
        }
        continue;
      }

      switch (op) {
        case OP.unreachable:
          skipToLiveCode();
          continue;
        case OP.block:
        case OP.loop:
        case OP.if: {
          const condition = op === OP.if ? decided(pop()) : undefined;
          const params = ins.params ?? 0;
          const loop = op === OP.loop;
          frames.push(newFrame(pc, ins.end!, loop, stack.length - params, loop ? params : (ins.results ?? 0)));
          if (loop || (op === OP.if && condition === undefined)) frames.at(-1)!.entry = save();
          if (condition === false) {
            pc = ins.else === undefined ? ins.end! : ins.else + 1;
            continue;
          }
          break;
        }
        case OP.br:
          branch(Number(ins.a));
          skipToLiveCode();
          continue;
        case OP.brIf: {
          const condition = decided(pop());
          if (condition === false) break;
          branch(Number(ins.a));
          if (condition === undefined) break;
          skipToLiveCode();
          continue;
        }
        case OP.brTable: {
          const targets = ins.targets ?? [];
          const index = pop();
          const n = certain(index);
          decided(index);
          const taken = n === undefined ? targets : [targets[Number(n)] ?? targets.at(-1)!];
          for (const t of new Set(taken)) branch(t);
          skipToLiveCode();
          continue;
        }
        case OP.return:
          branch(frames.length - 1);
          skipToLiveCode();
          continue;
        case OP.call: {
          const callee = Number(ins.a);
          const type = this.mod.imports[callee]?.type ?? this.mod.funcs[callee - this.mod.imports.length]!.type;
          stack.push(...this.call(callee, popN(type.params)));
          break;
        }
        case OP.callIndirect:
          // Soroban contracts almost never use this. Skip the call itself.
          pop();
          popN(ins.params ?? 0);
          stack.push(...Array(ins.results ?? 0).fill(UNKNOWN));
          this.partial = true;
          break;
        case OP.drop:
          pop();
          break;
        case OP.select:
        case OP.selectT: {
          const condition = decided(pop());
          const b = pop();
          const a = pop();
          stack.push(condition === undefined ? join(a, b) : condition ? a : b);
          break;
        }
        case OP.localGet:
          stack.push(locals[Number(ins.a)] ?? UNKNOWN);
          break;
        case OP.localSet:
          locals[Number(ins.a)] = pop();
          break;
        case OP.localTee:
          locals[Number(ins.a)] = stack.at(-1) ?? UNKNOWN;
          break;
        case OP.globalGet:
          stack.push(this.globals[Number(ins.a)] ?? UNKNOWN);
          break;
        case OP.globalSet:
          this.globals[Number(ins.a)] = pop();
          break;
        case OP.i32Const:
          stack.push(constant(ins.a, 32));
          this.noteNumber(ins.a);
          break;
        case OP.i64Const:
          stack.push(constant(ins.a, 64));
          this.noteNumber(ins.a);
          break;
        default:
          this.simple(ins, stack, pop);
      }
      pc++;
    }
    return resultCount === 0 ? [] : padTo(stack.slice(-resultCount), resultCount);
  }

  /** Rust puts its constant data from 1 MiB on, so these numbers point into it. */
  private isAddress(n: number): boolean {
    return n >= 1_048_576 && n < this.dataEnd;
  }

  /** Remember a constant that looks like days of ledgers. */
  private noteNumber(a: bigint): void {
    // A 64 bit number can hold two of 32 bits: one for the host, which has its
    // type below it, or two lengths of a list.
    for (const n of [Number(a & U32), Number(a >> 32n)]) {
      if (n < DAY || n > 3_700 * DAY || this.isAddress(n)) continue;
      for (const x of [n, n + 1, n - 1]) {
        if (x % DAY === 0 && !(x % 86_400 === 0 && DAYS_IN_SECONDS.has(x / 86_400))) this.numbers.add(x);
      }
    }
  }

  private simple(ins: Instr, stack: Val[], pop: () => Val): void {
    const op = ins.op;
    if (op >= 0x28 && op <= 0x35) return void stack.push(this.load(pop(), ins)); // loads
    if (op >= 0x36 && op <= 0x3e) { // stores
      const value = pop();
      this.store(pop(), value, ins);
      return;
    }
    if (op === 0x3f) return void stack.push(UNKNOWN); // memory.size
    if (op === 0x40) return void (pop(), stack.push(UNKNOWN)); // memory.grow
    if (op === 0x43 || op === 0x44) return void stack.push(UNKNOWN); // float constants
    if (op === 0x45 || op === 0x50) { // is it zero, 32 and 64 bit
      const n = certain(pop());
      return void stack.push(n === undefined ? UNKNOWN : truth(n === 0n));
    }
    if (op >= 0x46 && op <= 0x4f) return void this.compare(op - 0x46, 32, stack, pop); // comparisons, 32 bit
    if (op >= 0x51 && op <= 0x5a) return void this.compare(op - 0x51, 64, stack, pop); // comparisons, 64 bit
    if (op >= 0x5b && op <= 0x66) return void (pop(), pop(), stack.push(UNKNOWN)); // comparisons of floats
    if (op >= 0x6a && op <= 0x78) return void this.arithmetic(op - 0x6a, 32, stack, pop); // calculations, 32 bit
    if (op >= 0x7c && op <= 0x8a) return void this.arithmetic(op - 0x7c, 64, stack, pop); // calculations, 64 bit
    if ((op >= 0x92 && op <= 0x98) || (op >= 0xa0 && op <= 0xa6)) return void (pop(), pop(), stack.push(UNKNOWN)); // calculations with floats
    if (op === 0xa7) return void stack.push(mapConst(pop(), (x) => x & U32)); // 64 to 32 bit
    if (op === 0xac) return void stack.push(mapConst(pop(), (x) => BigInt.asUintN(64, BigInt.asIntN(32, x)))); // 32 to 64 bit, signed
    if (op === 0xad) return void stack.push(pop()); // 32 to 64 bit, unsigned
    if (op >= 0xc0 && op <= 0xc4) return void stack.push(unknown(pop().src)); // sign extension
    if (op === 0xfc) { // bulk memory and rounding
      const sub = Number(ins.a);
      if (sub <= 7) return void (pop(), stack.push(UNKNOWN));
      // The five that take three numbers: init, copy and fill, for memory and tables.
      if (![8, 10, 11, 12, 14, 17].includes(sub)) return;
      const [len, from, to] = [only(pop()), only(pop()), only(pop())];
      if (sub > 11 || to === undefined) return;
      this.copyMemory(Number(to), sub === 10 ? from : undefined, len);
      return;
    }
    if (op === 0xd0 || op === 0xd2) return void stack.push(UNKNOWN); // references
    if (op >= 0x67 && op <= 0xbf) return void (pop(), stack.push(UNKNOWN)); // clz, floats, conversions
  }

  private arithmetic(kind: number, bits: 32 | 64, stack: Val[], pop: () => Val): void {
    const b = pop();
    stack.push(this.math(kind, bits, pop(), b));
  }

  private math(kind: number, bits: 32 | 64, a: Val, b: Val): Val {
    if ((kind === MATH.add || kind === MATH.sub) && differentClocks(a, b)) return EITHER_CLOCK;
    this.made = [];
    const out = this.calculate(kind, bits, a, b);
    const made = this.made.length > 0 ? { src: out.src, from: this.made } : UNKNOWN;
    return withOrigin(out, a, b, made);
  }

  private calculate(kind: number, bits: 32 | 64, a: Val, b: Val): Val {
    let src = a.src | b.src;
    // "The network maximum minus 7 days" is a margin, and what is added to the
    // real time is in seconds.
    if (src & (MAX_TTL | TIME)) this.notALength(a, b, bits);
    const divides = kind === MATH.divS || kind === MATH.divU;
    if (divides && ((a.src & (LEDGERS | AMOUNT) && isRealTime(b)) || (isRealTime(a) && b.src & (LEDGERS | AMOUNT)))) {
      this.forgetRates(a, b);
      this.note("speed");
      return { src: MEASURED };
    }
    if (divides && a.src & AMOUNT) this.spreadOver(a, b);
    if (divides && a.src === TIME && FIVE_SECONDS.has(only(b) ?? 0n)) return { src: TIME | CONVERTED };
    // Time multiplied or divided by something unknown is an amount, not a time.
    if ((kind === MATH.mul || divides) && !closed(a) && !closed(b)) src &= ~TIME;
    if (src & LEDGERS) {
      const derived = this.ledgerArithmetic(kind, a, b, bits);
      if (derived) return derived;
    }

    const [ka, kb] = [closed(a), closed(b)];
    if (ka && kb) {
      const out = combine(kind, ka, kb, bits);
      return out ? constants(out, src, a, b) : unknown(src);
    }
    const k = a.k && b.k ? combine(kind, a.k, b.k, bits) : undefined;
    return open(src, moveOffsets(kind, a, b, bits), k);
  }

  /**
   * Record what the code does with a ledger number. Returns the result when that
   * is not simply made from the two inputs.
   */
  private ledgerArithmetic(kind: number, a: Val, b: Val, bits: 32 | 64): Val | undefined {
    const src = a.src | b.src;
    const aIsLedger = (a.src & LEDGERS) !== 0;
    const bIsLedger = (b.src & LEDGERS) !== 0;
    const both = aIsLedger && bIsLedger;
    const ledger = aIsLedger ? a : b;
    const other = aIsLedger ? b : a;
    const inLedgers = (list: bigint[] | undefined): number[] =>
      (list ?? []).map((k) => asLedgers(k, bits)).filter((n) => isDuration(n) && !this.isAddress(n));
    // Something unknown with numbers next to it is real too, like a stored
    // delay with a lowest value.
    const lengths = inLedgers(other.k);
    const isOpen = !other.k || other.open;
    const raw = (src & (ELAPSED | DIVIDED)) === 0;

    switch (kind) {
      case MATH.add: // now + N, or now - N written as an addition
        if (other.src & CONVERTED) this.clock("converted");
        // "Now or minus 15" is a loop counter in the same local, not a ledger.
        else if (raw && !both && !ledger.k?.some((k) => asLedgers(k, bits) < 0)) {
          for (const n of [...lengths, ...inLedgers(other.off)]) this.clock(n > 0 ? "deadline" : "elapsed", Math.abs(n));
          if (isOpen) this.variable.add(other);
        }
        return undefined;
      case MATH.sub: {
        if (both || (src & ELAPSED && closed(b))) return undefined;
        if (raw && closed(b)) {
          for (const n of lengths) this.clock("elapsed", Math.abs(n));
          return undefined;
        }
        // The comparison before a subtraction was only an overflow check.
        this.subtracted.add(other);
        this.made.push(`span|${this.root}|${this.at}`);
        if (raw) {
          for (const n of inLedgers(other.off)) this.clock("elapsed", Math.abs(n));
          for (const n of lengths) if (n > FIRST_SOROBAN_LEDGER) this.clock("absolute", n);
        }
        const sign = aIsLedger ? 1n : -1n;
        return open((src & ~SEQ) | ELAPSED, offsets(ledger).map((n) => sign * n));
      }
      case MATH.mul:
        if (src & DIVIDED) {
          for (const n of lengths) this.roundedTo(n);
          return UNKNOWN;
        }
        if (!(src & ELAPSED)) return UNKNOWN;
        if (FIVE_SECONDS.has(only(other) ?? 0n)) {
          this.clock("seconds");
          return UNKNOWN;
        }
        this.clock("rate", isOpen || lengths.length !== 1 ? undefined : Math.abs(lengths[0]!));
        return { src: AMOUNT };
      case MATH.divS:
      case MATH.divU:
        if (!aIsLedger) return UNKNOWN;
        for (const n of lengths) this.clock("epoch", Math.abs(n));
        if (isOpen) this.variable.add(other);
        return raw && closed(b) ? { src: src | DIVIDED } : UNKNOWN;
      case MATH.remS:
      case MATH.remU:
        if (aIsLedger) for (const n of lengths) this.clock("epoch", Math.abs(n));
        if (aIsLedger && isOpen) this.variable.add(other);
        return UNKNOWN;
      case MATH.and: // Only masks that keep a whole 32 bit half
        return closed(other)?.every((k) => k === U32 || k === U32 << 32n) ? undefined : UNKNOWN;
      case MATH.or: // Adding the type tag to a packed number
        return closed(other)?.every((k) => k <= 0xffn) ? undefined : UNKNOWN;
      case MATH.shl:
      case MATH.shrS:
      case MATH.shrU: // Packing and unpacking a 32 bit number
        return aIsLedger && only(b) === 32n ? undefined : UNKNOWN;
      default:
        return UNKNOWN;
    }
  }

  /** (now / N + 1) * N is a deadline rounded to a multiple of N, not a period. */
  private roundedTo(n: number): void {
    if (this.rules.delete(`clock|${this.root}|epoch|${n}`)) this.clock("rounded", n);
  }

  /** Fixed numbers in here are not a number of ledgers, so they need no hint. */
  private notALength(a: Val, b: Val, bits: 32 | 64): void {
    for (const k of [...(closed(a) ?? []), ...(closed(b) ?? [])]) this.explained.add(Math.abs(asLedgers(k, bits)));
  }

  private compare(kind: number, bits: 32 | 64, stack: Val[], pop: () => Val): void {
    const b = pop();
    const a = pop();
    const [x, y] = [certain(a), certain(b)];
    stack.push(x === undefined || y === undefined ? UNKNOWN : truth(compareNumbers(kind, x, y, bits)));
    const src = a.src | b.src;
    if (src & TIME) this.notALength(a, b, bits);
    if (!(src & LEDGERS) || (a.src & LEDGERS && b.src & LEDGERS)) return;
    // Compared with the network maximum or with a real time, it is not a rule.
    if (src & (MAX_TTL | TIME)) return;
    const ledger = a.src & LEDGERS ? a : b;
    const other = ledger === a ? b : a;
    const same = kind <= 1; // "same ledger?" is not about time
    if (!closed(other)) {
      const added = offsets(other).map((n) => asLedgers(n, bits)).filter(isDuration);
      if (same && added.length === 0) return void this.note("same");
      this.follow(ledger, this.usedElsewhere);
      for (const n of added) this.clock("elapsed", roundNumber(Math.abs(n)));
      // `stored + N` is explained by N. Otherwise the length is missing.
      if (added.length === 0) this.variable.add(other);
    }
    for (const k of other.k ?? []) {
      const n = asLedgers(k, bits);
      if (src & ELAPSED) {
        const spans = (ledger.from ?? []).filter((f) => f.startsWith("span|"));
        for (const limit of limits(offsets(ledger).map((o) => asLedgers(o, bits)), n)) {
          this.explained.add(Math.abs(n));
          this.explained.add(roundNumber(Math.abs(n)));
          const key = this.clock("elapsed", roundNumber(limit));
          this.spansOf.set(key, new Set([...(this.spansOf.get(key) ?? []), ...(spans.length > 0 ? spans : ["?"])]));
        }
      } else if (n > FIRST_SOROBAN_LEDGER && n < 2 ** 31) this.clock("absolute", n);
    }
  }

  private load(base: Val, ins: Instr): Val {
    const at = only(base);
    if (at === undefined) {
      // A loop that copies a list: keep only which deadlines are in the list.
      const slots = (closed(base) ?? []).map((k) => this.slotAt(Number(k) + Number(ins.a))?.v ?? UNKNOWN);
      return withOrigin(unknown(), ...slots);
    }
    const size = LOAD_SIZE[ins.op - 0x28]!;
    const address = Number(at) + Number(ins.a);
    const slot = this.slotAt(address);
    if (slot && slot.size === size) return closed(slot.v) ? { ...slot.v, loaded: true } : slot.v;
    if (slot && slot.size > size) return partOf(slot.v, 0, size);
    if (!slot && size === 4 && address % 8 === 4) {
      const wide = this.slotAt(address - 4);
      if (wide?.size === 8) return partOf(wide.v, 4, size);
    }
    if (slot) return withOrigin(unknown(slot.v.src), slot.v);
    for (const d of this.mod.data) {
      if (address >= d.offset && address + size <= d.offset + d.bytes.length) {
        let n = 0n;
        for (let i = size - 1; i >= 0; i--) n = (n << 8n) | BigInt(d.bytes[address - d.offset + i]!);
        return constant(n);
      }
    }
    return unknown();
  }

  private store(base: Val, value: Val, ins: Instr): void {
    const size = STORE_SIZE[ins.op - 0x36]!;
    const at = only(base);
    if (at === undefined) {
      if (!value.from) return;
      for (const k of closed(base) ?? []) {
        const address = Number(k) + Number(ins.a);
        const slot = this.slotAt(address) ?? { v: unknown(), size };
        this.write(address, { v: withOrigin(slot.v, value), size: slot.size });
      }
      return;
    }
    const address = Number(at) + Number(ins.a);
    this.write(address, { v: value, size });
    // The second half of a wide store replaces what was there.
    if (size === 8 && this.peek(address + 4)) this.write(address + 4, GONE);
  }

  /** Without a source the new content is unknown. */
  private copyMemory(to: number, source: bigint | undefined, len: bigint | undefined): void {
    const from = Number(source);
    const length = len === undefined ? undefined : Number(len);
    const moved: [offset: number, slot: Slot][] = [];
    if (source !== undefined && length !== undefined && length <= 4096) {
      for (let i = 0; i < length; i += from % 4 === 0 ? 4 : 1) {
        const slot = this.slotAt(from + i);
        if (slot) moved.push([i, slot]);
      }
    }
    this.forget(to, length);
    for (const [i, slot] of moved) this.write(to + i, slot);
  }
}

/**
 * Recognises memcpy, memset and the 128 bit multiply and divide by their shape,
 * so by how often each instruction is in them. The Rust compiler adds them to
 * most contracts. They are called all the time and always mean the same. The
 * divide is a long function and the multiply a short one, hence the 300 and 80.
 */
function kindOfHelper(func: Func): Helper {
  const { params, results } = func.type;
  const counts = new Map<number, number>();
  for (const { op } of func.code) counts.set(op, (counts.get(op) ?? 0) + 1);
  const n = (...ops: number[]): number => ops.reduce((sum, op) => sum + (counts.get(op) ?? 0), 0);
  if (n(OP.call, OP.callIndirect, OP.i32Const, OP.i64Const) === 0 || n(OP.call, OP.callIndirect) > 0) return "none";
  const divisions = n(0x7f, 0x80, 0x81, 0x82);
  const products = n(0x7e);
  if (results === 1 && n(OP.i64Const, 0x29, 0x37) === 0 && n(OP.loop) >= 2 && n(0x3a) >= 2 && n(0x36) >= 1) {
    if (params === 3 && n(0x2d) >= 2 && n(0x28) >= 1) return "copy";
    if ((params === 2 || params === 3) && n(0x2d, 0x28) === 0) return "fill";
  }
  if (results === 0 && (params === 4 || params === 5) && n(0x37) >= 2) {
    if (divisions >= 5 && n(0x79) >= 2 && products >= 4 && func.code.length > 300) return params === 5 ? "divide" : "none";
    if (divisions === 0 && products >= 4 && func.code.length <= 80 && n(OP.if, OP.brIf, OP.loop) === 0) return "multiply";
  }
  return "none";
}

const unknowns = (func: Func): Val[] => Array.from({ length: func.type.params }, () => unknown());

const newFrame = (start: number, end: number, loop: boolean, height: number, arity: number): Frame => ({
  start,
  end,
  loop,
  height,
  arity,
  incoming: undefined,
  entry: undefined,
  passes: 0,
  certain: true,
  turns: 0,
  out: undefined,
});

const LOAD_SIZE = [4, 8, 4, 8, 1, 1, 2, 2, 1, 1, 2, 2, 4, 4];
const STORE_SIZE = [4, 8, 4, 8, 1, 2, 1, 2, 4];
/** Host functions that calculate with 256 bit numbers, not only convert them. */
const WIDE_MATH = /^[n-zA-CH-O]$/;

/** Whole hours of 5 second ledgers, up to ten years. Money is divided by powers of ten instead. */
const looksLikeLedgers = (n: number): boolean => n >= 720 && n <= 3_660 * DAY && n % 720 === 0;

const isRealTime = (v: Val): boolean => (v.src & (TIME | LEDGERS | AMOUNT | DIVIDED)) === TIME;

