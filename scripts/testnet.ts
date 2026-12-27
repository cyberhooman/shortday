/**
 * Deploys both contracts to the public testnet with a new throwaway account,
 * uses them, then scans them back from the network. One command, no wallet:
 *
 *   npm run testnet              deploy, use and check
 *   npm run testnet -- tick      add a checkpoint to the clock already deployed,
 *                                once a day at most
 *
 * The secret key stays in .keys/ (ignored by git) and only ever holds test XLM.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import {
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  Address,
  StrKey,
  TransactionBuilder,
  hash,
  nativeToScVal,
  rpc,
  scValToNative,
  type xdr,
} from "@stellar/stellar-sdk";
import { NODES, Network, analyzeWasm, buildReport, count } from "../src/index.ts";

const ROOT = new URL("../", import.meta.url);
const KEY_FILE = new URL(".keys/testnet.json", ROOT);
const RESULT_FILE = new URL("data/testnet.json", ROOT);
const EXPLORER = "https://stellar.expert/explorer/testnet";
const DAY = 86_400;

/**
 * Least seconds between two checkpoints, and how many to keep. With one day the
 * window is a week long, so nobody can shrink it by ticking a lot.
 */
const CLOCK_GAP = Number(process.env.CLOCK_GAP ?? DAY);
const CLOCK_SLOTS = Number(process.env.CLOCK_SLOTS ?? 8);

interface Step {
  what: string;
  tx: string;
  ledger: number;
}

interface Result {
  account: string;
  clock: string;
  locks: string;
  steps: Step[];
  reads: Record<string, unknown>;
}

const server = new rpc.Server(NODES.testnet[0]!);
const steps: Step[] = [];

async function account(): Promise<Keypair> {
  try {
    const saved = JSON.parse(await readFile(KEY_FILE, "utf8")) as { secret: string };
    return Keypair.fromSecret(saved.secret);
  } catch {
    const key = Keypair.random();
    await mkdir(new URL(".", KEY_FILE), { recursive: true });
    await writeFile(KEY_FILE, JSON.stringify({ secret: key.secret() }), { mode: 0o600 });
    return key;
  }
}

async function fund(key: Keypair): Promise<void> {
  const res = await fetch(`https://friendbot.stellar.org?addr=${key.publicKey()}`);
  if (!res.ok) {
    // Friendbot says no when the account already exists, which is fine.
    await server.getAccount(key.publicKey()).catch(() => {
      throw new Error(`Friendbot could not fund the test account (HTTP ${res.status}). Try again in a minute.`);
    });
  }
}

/** Sign, send and wait for one operation. */
async function send(key: Keypair, what: string, op: xdr.Operation): Promise<xdr.ScVal | undefined> {
  const source = await server.getAccount(key.publicKey());
  const draft = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const tx = await server.prepareTransaction(draft);
  tx.sign(key);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`${what}: the network refused the transaction`);
  const done = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`${what}: ${done.status} ${sent.hash}`);
  steps.push({ what, tx: sent.hash, ledger: done.ledger });
  console.log(`  ${what.padEnd(34)} ${EXPLORER}/tx/${sent.hash}`);
  return done.returnValue;
}

/** Call a function without sending anything. */
async function read(key: Keypair, id: string, fn: string, ...args: xdr.ScVal[]): Promise<unknown> {
  const source = await server.getAccount(key.publicKey());
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(id).call(fn, ...args))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error(`${fn} failed: ${JSON.stringify(sim)}`);
  return scValToNative(sim.result.retval);
}

async function deploy(key: Keypair, name: string, args: xdr.ScVal[]): Promise<string> {
  const wasm = await readFile(new URL(`wasm/${name}.wasm`, ROOT));
  await send(key, `upload ${name}`, Operation.uploadContractWasm({ wasm }));
  const created = await send(
    key,
    `create ${name}`,
    Operation.createCustomContract({
      address: Address.fromString(key.publicKey()),
      wasmHash: hash(wasm),
      constructorArgs: args,
      salt: Keypair.random().rawPublicKey(),
    }),
  );
  if (!created) throw new Error(`create ${name}: no contract address came back`);
  const id = scValToNative(created) as string;
  if (!StrKey.isValidContract(id)) throw new Error(`create ${name}: ${id} is not a contract`);
  return id;
}

const u64 = (n: number): xdr.ScVal => nativeToScVal(n, { type: "u64" });
const u32 = (n: number): xdr.ScVal => nativeToScVal(n, { type: "u32" });

async function readAll(key: Keypair, clock: string, locks: string): Promise<Record<string, unknown>> {
  return {
    "clock.millis_per_ledger()": await read(key, clock, "millis_per_ledger"),
    "clock.ledgers_for(1 day)": await read(key, clock, "ledgers_for", u64(DAY)),
    "clock.ledgers_for(30 days)": await read(key, clock, "ledgers_for", u64(30 * DAY)),
    "locks.open_by_ledger()": await read(key, locks, "open_by_ledger"),
    "locks.open_by_time()": await read(key, locks, "open_by_time"),
  };
}

async function save(result: Result): Promise<void> {
  const text = JSON.stringify(result, (_, v: unknown) => (typeof v === "bigint" ? Number(v) : v), 2);
  await writeFile(RESULT_FILE, `${text}\n`);
}

function show(reads: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(reads)) {
    console.log(`  ${name.padEnd(34)} ${typeof value === "number" ? count(value) : String(value)}`);
  }
}

async function run(): Promise<void> {
  const key = await account();
  console.log(`Throwaway testnet account ${key.publicKey()}`);
  await fund(key);

  console.log("\nTransactions");
  const clock = await deploy(key, "ledger_clock", [u64(CLOCK_GAP), u32(CLOCK_SLOTS)]);
  const locks = await deploy(key, "example_locks", []);
  await send(key, "start both 30 day locks", new Contract(locks).call("start"));
  // The deploy is the first checkpoint, so the clock can measure without a tick.
  if (CLOCK_GAP <= 60) {
    await new Promise((done) => setTimeout(done, (CLOCK_GAP + 6) * 1000));
    await send(key, "tick the clock", new Contract(clock).call("tick"));
  }

  console.log("\nWhat the contracts answer");
  const reads = await readAll(key, clock, locks);
  show(reads);

  console.log("\nScanning both contracts back from testnet");
  const network = new Network("testnet");
  for (const [name, id] of [["ledger_clock", clock], ["example_locks", locks]] as const) {
    const live = await network.contract(id);
    if (live.type !== "wasm") throw new Error(`${name} is not on the network`);
    const rules = buildReport(analyzeWasm(live.code)).findings.filter((f) => f.level === "clock");
    console.log(`  ${name.padEnd(14)} ${id}  ${rules.length} time rule${rules.length === 1 ? "" : "s"} in ledgers`);
  }
  await save({ account: key.publicKey(), clock, locks, steps, reads });
  console.log("\nSaved to data/testnet.json");
}

async function tick(): Promise<void> {
  const key = await account();
  const result = JSON.parse(await readFile(RESULT_FILE, "utf8")) as Result;
  await send(key, "tick the clock", new Contract(result.clock).call("tick"));
  const reads = await readAll(key, result.clock, result.locks);
  show(reads);
  await save({ ...result, steps: [...result.steps, ...steps], reads });
}

await (process.argv[2] === "tick" ? tick() : run());
