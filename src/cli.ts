#!/usr/bin/env node
/**
 * shortday scan <contract id or .wasm file>   find time rules counted in ledgers
 * shortday speed                              how fast ledgers close right now
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { analyzeWasm } from "./analyze.ts";
import { NODES, Network, isContractId } from "./network.ts";
import { buildReport, printReport, type Level } from "./report.ts";
import { SPEED } from "./time.ts";

const HELP = `Finds the time rules in a Soroban contract that break when ledgers get faster.

  shortday scan <C... or file.wasm>   read a live contract or a local build
  shortday speed                      how fast ledgers close right now

Options
  --network <name or url>   mainnet (default), testnet, or an RPC address
  --json                    print JSON
  --fail-on <level>         exit 1 if found: clock, temporary or storage.
                            Each level includes the ones before it. For CI.
`;

const FAIL_ORDER: Level[] = ["clock", "temporary", "storage"];

class UsageError extends Error {}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      network: { type: "string", default: "mainnet" },
      json: { type: "boolean", default: false },
      "fail-on": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, target] = positionals;
  if (values.help || !command) {
    console.log(HELP);
    return values.help ? 0 : 2;
  }
  if (!(values.network in NODES) && !/^https?:\/\//.test(values.network)) {
    throw new UsageError(`Unknown network: ${values.network}. Use mainnet, testnet or an address that starts with https://`);
  }
  if (command === "speed") return speed(new Network(values.network), values.json);
  if (command !== "scan") throw new UsageError(`Unknown command: ${command}`);
  if (!target) throw new UsageError("Give a contract ID or a .wasm file.");

  const failOn = values["fail-on"];
  if (failOn !== undefined && !FAIL_ORDER.includes(failOn as Level)) {
    throw new UsageError(`--fail-on must be one of ${FAIL_ORDER.join(", ")}`);
  }

  const { code, hash } = await load(target, values.network);
  const report = buildReport(analyzeWasm(code));
  if (report.functions === 0) throw new UsageError("This file has no public functions, so it is not a contract.");
  if (values.json) {
    console.log(JSON.stringify({ target, hash, ...report }, null, 2));
  } else {
    console.log(printReport(report, `${target}\n${report.functions} public functions, ${code.length.toLocaleString("en-US")} bytes`));
  }
  if (failOn === undefined) return 0;
  const bad = FAIL_ORDER.slice(0, FAIL_ORDER.indexOf(failOn as Level) + 1);
  if (report.findings.some((f) => bad.includes(f.level))) return 1;
  // A pass is not a proof, so say what the scanner was not sure about.
  const doubts = report.findings.filter((f) => f.level === "check").length;
  if (doubts > 0) console.error(`No ${failOn} rule found, but ${doubts} thing${doubts === 1 ? " is" : "s are"} worth a look.`);
  if (report.partial) console.error("Part of this code could not be followed.");
  return 0;
}

async function load(target: string, network: string): Promise<{ code: Uint8Array; hash?: string }> {
  if (!isContractId(target)) {
    if (/^C[A-Z2-7]{55}$/.test(target)) throw new UsageError("That contract ID has a typo in it.");
    if (/^[GMTSW][A-Z2-7]{55,}$/.test(target)) throw new UsageError("That is not a contract ID. A contract ID starts with C.");
    try {
      return { code: await readFile(target) };
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "EISDIR") throw new UsageError(`"${target}" is a folder. Give the .wasm file in it.`);
      if (code !== "ENOENT") throw error;
      throw new UsageError(`"${target}" is not a contract ID, and there is no file with that name.`);
    }
  }
  const found = await new Network(network).contract(target);
  switch (found.type) {
    case "wasm":
      return found;
    case "asset":
      throw new UsageError("That is a Stellar asset contract. It is built into the network and has no code of its own.");
    case "shared":
      throw new UsageError("That contract runs shared code owned by another contract. Scan the owner instead.");
    case "missing":
      throw new UsageError(`No live contract with that ID on ${network}.`);
  }
}

async function speed(network: Network, json: boolean): Promise<number> {
  const s = await network.speed();
  if (json) {
    console.log(JSON.stringify(s, null, 2));
    return 0;
  }
  const day = Math.round(86_400_000 / s.measuredMs);
  console.log(
    [
      `Target set by validators   ${(s.targetMs / 1000).toFixed(1)} s per ledger`,
      `Measured                   ${(s.measuredMs / 1000).toFixed(3)} s over the last ${s.ledgers.toLocaleString("en-US")} ledgers`,
      `A day right now            ${day.toLocaleString("en-US")} ledgers`,
      `A day at 4 s               ${(86_400_000 / SPEED.oneVote).toLocaleString("en-US")} ledgers (validators can vote for this today)`,
      `A day at 2.5 s             ${(86_400_000 / SPEED.roadmap).toLocaleString("en-US")} ledgers (on the SDF roadmap)`,
    ].join("\n"),
  );
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    if (error instanceof UsageError) console.error("\nRun with --help to see the options.");
    process.exitCode = 2;
  },
);
