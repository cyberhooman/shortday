/**
 * A small WebAssembly reader. It decodes only what the analyser needs: imports,
 * functions, globals, exports, constant data and the instructions themselves.
 */

export interface FuncType {
  params: number;
  results: number;
}

export interface Instr {
  op: number;
  /** First immediate: index, depth, offset or constant. */
  a: bigint;
  /** Labels of a `br_table`. */
  targets?: number[];
  /** Position of the matching `end` for block, loop and if. */
  end?: number;
  /** Position of the matching `else` for if. */
  else?: number;
  /** Values the block takes and leaves on the stack. */
  params?: number;
  results?: number;
}

export interface Func {
  type: FuncType;
  locals: number;
  code: Instr[];
}

export interface WasmModule {
  imports: { module: string; name: string; type: FuncType }[];
  funcs: Func[];
  /** Functions that can be called through the table. */
  table: number[];
  globals: (bigint | undefined)[];
  exports: Map<string, number>;
  data: { offset: number; bytes: Uint8Array }[];
  custom: Map<string, Uint8Array>;
}

export const OP = {
  unreachable: 0x00,
  block: 0x02,
  loop: 0x03,
  if: 0x04,
  else: 0x05,
  end: 0x0b,
  br: 0x0c,
  brIf: 0x0d,
  brTable: 0x0e,
  return: 0x0f,
  call: 0x10,
  callIndirect: 0x11,
  drop: 0x1a,
  select: 0x1b,
  selectT: 0x1c,
  localGet: 0x20,
  localSet: 0x21,
  localTee: 0x22,
  globalGet: 0x23,
  globalSet: 0x24,
  i32Const: 0x41,
  i64Const: 0x42,
} as const;

class Reader {
  pos = 0;
  readonly bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }
  get done(): boolean {
    return this.pos >= this.bytes.length;
  }
  u8(): number {
    if (this.done) throw new Error("unexpected end of WASM");
    return this.bytes[this.pos++]!;
  }
  /** Unsigned LEB128. */
  u32(): number {
    let result = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const byte = this.u8();
      result += (byte & 0x7f) * 2 ** shift;
      if (!(byte & 0x80)) return result;
    }
    throw new Error("bad LEB128 number");
  }
  /** Signed LEB128. */
  signed(): bigint {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      const byte = this.u8();
      result |= BigInt(byte & 0x7f) << shift;
      shift += 7n;
      if (!(byte & 0x80)) return byte & 0x40 ? result - (1n << shift) : result;
      if (shift > 70n) throw new Error("bad LEB128 number");
    }
  }
  take(n: number): Uint8Array {
    if (this.pos + n > this.bytes.length) throw new Error("unexpected end of WASM");
    const out = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  name(): string {
    return new TextDecoder().decode(this.take(this.u32()));
  }
  list<T>(read: () => T): T[] {
    const n = this.u32();
    const out: T[] = [];
    for (let i = 0; i < n; i++) out.push(read());
    return out;
  }
}

export function parseWasm(bytes: Uint8Array): WasmModule {
  const r = new Reader(bytes);
  if (new DataView(bytes.buffer, bytes.byteOffset).getUint32(0) !== 0x0061736d) {
    throw new Error("not a WASM file");
  }
  r.take(8);

  const types: FuncType[] = [];
  const typeOf: number[] = [];
  const bodies: { locals: number; code: Uint8Array }[] = [];
  const mod: WasmModule = {
    imports: [],
    funcs: [],
    table: [],
    globals: [],
    exports: new Map(),
    data: [],
    custom: new Map(),
  };

  while (!r.done) {
    const id = r.u8();
    const s = new Reader(r.take(r.u32()));
    switch (id) {
      case 0: {
        const name = s.name();
        // Rust may write the same custom section more than once.
        const rest = s.bytes.subarray(s.pos);
        const before = mod.custom.get(name);
        mod.custom.set(name, before ? concat(before, rest) : rest);
        break;
      }
      case 1:
        s.list(() => {
          s.u8(); // 0x60
          const params = s.list(() => s.u8()).length;
          const results = s.list(() => s.u8()).length;
          types.push({ params, results });
        });
        break;
      case 2:
        s.list(() => {
          const module = s.name();
          const name = s.name();
          const kind = s.u8();
          if (kind === 0) mod.imports.push({ module, name, type: types[s.u32()]! });
          else if (kind === 1) (s.u8(), limits(s));
          else if (kind === 2) limits(s);
          else (s.u8(), s.u8(), mod.globals.push(undefined));
        });
        break;
      case 3:
        typeOf.push(...s.list(() => s.u32()));
        break;
      case 6:
        s.list(() => {
          s.u8();
          s.u8();
          mod.globals.push(constExpr(s));
        });
        break;
      case 7:
        s.list(() => {
          const name = s.name();
          const kind = s.u8();
          const index = s.u32();
          if (kind === 0) mod.exports.set(name, index);
        });
        break;
      case 9:
        s.list(() => mod.table.push(...elements(s)));
        break;
      case 10:
        s.list(() => {
          const body = new Reader(s.take(s.u32()));
          let locals = 0;
          body.list(() => {
            locals += body.u32();
            body.u8();
          });
          if (locals > 50_000) throw new Error("too many locals");
          bodies.push({ locals, code: body.bytes.subarray(body.pos) });
        });
        break;
      case 11:
        s.list(() => {
          const kind = s.u32();
          if (kind === 2) s.u32();
          const offset = kind === 1 ? undefined : constExpr(s);
          const chunk = s.take(s.u32());
          if (offset !== undefined) mod.data.push({ offset: Number(offset), bytes: chunk });
        });
        break;
      default:
        break; // tables, memories, start, data count
    }
  }

  mod.funcs = bodies.map((b, i) => {
    const type = types[typeOf[i]!]!;
    return { type, locals: b.locals, code: decode(b.code, types) };
  });
  return mod;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** One list of functions for the table, in any of its eight forms. */
function elements(r: Reader): number[] {
  const flags = r.u32();
  const active = (flags & 1) === 0;
  if (active && flags & 2) r.u32(); // table number
  if (active) constExpr(r);
  if (flags & 3) r.u8(); // kind of element
  if ((flags & 4) === 0) return r.list(() => r.u32());
  return r.list(() => functionRef(r)).filter((f) => f !== undefined);
}

function functionRef(r: Reader): number | undefined {
  let found: number | undefined;
  for (;;) {
    const op = r.u8();
    if (op === OP.end) return found;
    if (op === 0xd2) found = r.u32();
    else r.u32(); // ref.null, global.get
  }
}

function limits(r: Reader): void {
  const flags = r.u8();
  r.u32();
  if (flags & 1) r.u32();
}

function constExpr(r: Reader): bigint | undefined {
  let value: bigint | undefined;
  for (;;) {
    const op = r.u8();
    if (op === OP.end) return value;
    if (op === OP.i32Const || op === OP.i64Const) value = r.signed();
    else if (op === OP.globalGet) (r.u32(), (value = undefined));
    else throw new Error(`unsupported constant expression 0x${op.toString(16)}`);
  }
}

function decode(bytes: Uint8Array, types: FuncType[]): Instr[] {
  const r = new Reader(bytes);
  const out: Instr[] = [];
  const open: number[] = [];
  while (!r.done) {
    const op = r.u8();
    const ins: Instr = { op, a: 0n };
    if (op === OP.block || op === OP.loop || op === OP.if) {
      const type = r.signed();
      if (type >= 0n) {
        ins.params = types[Number(type)]!.params;
        ins.results = types[Number(type)]!.results;
      } else {
        ins.params = 0;
        ins.results = type === -64n ? 0 : 1;
      }
      open.push(out.length);
    } else if (op === OP.else) {
      out[open.at(-1)!]!.else = out.length;
    } else if (op === OP.end) {
      const start = open.pop();
      if (start !== undefined) out[start]!.end = out.length;
    } else if (op === OP.brTable) {
      ins.targets = r.list(() => r.u32());
      ins.targets.push(r.u32());
    } else if (op === OP.callIndirect) {
      const type = types[r.u32()]!;
      ins.params = type.params;
      ins.results = type.results;
      r.u32();
    } else if (op === OP.selectT) {
      r.list(() => r.u8());
    } else if (
      op === OP.br ||
      op === OP.brIf ||
      op === OP.call ||
      (op >= OP.localGet && op <= 0x26)
    ) {
      ins.a = BigInt(r.u32());
    } else if (op >= 0x28 && op <= 0x3e) {
      r.u32(); // alignment
      ins.a = BigInt(r.u32());
    } else if (op === 0x3f || op === 0x40) {
      r.u8();
    } else if (op === OP.i32Const || op === OP.i64Const) {
      ins.a = r.signed();
    } else if (op === 0x43) {
      r.take(4);
    } else if (op === 0x44) {
      r.take(8);
    } else if (op === 0xfc) {
      const sub = r.u32();
      ins.a = BigInt(sub);
      if (sub === 8) (r.u32(), r.u8());
      else if (sub === 9 || sub === 13 || sub >= 15) r.u32();
      else if (sub === 10) (r.u8(), r.u8());
      else if (sub === 11) r.u8();
      else if (sub === 12 || sub === 14) (r.u32(), r.u32());
    } else if (op === 0xd0) {
      r.u8();
    } else if (op === 0xd2) {
      r.u32();
    }
    out.push(ins);
  }
  return out;
}

/**
 * What the authors wrote into the program about itself, such as `source_repo`.
 * Nobody checks it, so it is a claim and not a proof.
 */
export function metadata(mod: WasmModule): Map<string, string> {
  const bytes = mod.custom.get("contractmetav0") ?? new Uint8Array();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map<string, string>();
  let at = 0;
  const text = (): string => {
    const length = view.getUint32(at);
    const start = at + 4;
    at = start + Math.ceil(length / 4) * 4; // XDR pads to four bytes
    return new TextDecoder().decode(bytes.subarray(start, start + length));
  };
  try {
    while (at < bytes.length) {
      at += 4; // the kind of entry, always 0 so far
      const key = text();
      out.set(key, text());
    }
  } catch {
    // Cut off or a newer format. Keep what was read.
  }
  return out;
}
