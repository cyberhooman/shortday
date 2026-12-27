/** Reads contracts and ledger speed from a public Stellar RPC node. Read only. */
import { Contract, StrKey, rpc, xdr } from "@stellar/stellar-sdk";

export type NetworkName = "mainnet" | "testnet";

/** Public nodes, free and without a key. When one is busy the next one is asked. */
export const NODES: Record<NetworkName, string[]> = {
  mainnet: [
    "https://mainnet.sorobanrpc.com",
    "https://rpc.lightsail.network",
    "https://soroban-rpc.mainnet.stellar.gateway.fm",
  ],
  testnet: ["https://soroban-testnet.stellar.org"],
};

export interface Speed {
  /** Close time the validators have voted for, read from the ledger itself. */
  targetMs: number;
  /** Average over every ledger this RPC node still has, usually seven days. */
  measuredMs: number;
  ledgers: number;
  latestLedger: number;
}

export interface Program {
  code: Uint8Array;
  /** The ledger in which this code was uploaded, or restored from the archive. */
  since: number;
}

export type Fetched =
  | ({ type: "wasm"; hash: string } & Program)
  | { type: "asset" }
  | { type: "shared" }
  | { type: "missing" };

export class Network {
  private readonly nodes: string[];

  constructor(nameOrUrl: string = "mainnet") {
    this.nodes = NODES[nameOrUrl as NetworkName] ?? [nameOrUrl];
  }

  /** Asks one node after the other until one answers. */
  private async ask<T>(request: (url: string) => Promise<T>): Promise<T> {
    let reason = "";
    for (let round = 1; round <= 3; round++) {
      for (const url of this.nodes) {
        try {
          return await request(url);
        } catch (error) {
          reason = (error as Error).message;
        }
      }
      if (round < 3) await new Promise((done) => setTimeout(done, round * 700));
    }
    throw new Error(`No Stellar node answered (${reason}). Try again in a minute, or use another node with --network <address>.`);
  }

  private entries(keys: xdr.LedgerKey[]): Promise<rpc.Api.GetLedgerEntriesResponse> {
    return this.ask((url) => new rpc.Server(url, { allowHttp: url.startsWith("http://") }).getLedgerEntries(...keys));
  }

  /** The close time setting (CAP-70) next to what the network really does. */
  async speed(): Promise<Speed> {
    const key = xdr.LedgerKey.configSetting(
      new xdr.LedgerKeyConfigSetting({ configSettingId: xdr.ConfigSettingId.configSettingScpTiming }),
    );
    const [settings, health] = await Promise.all([this.entries([key]), this.health()]);
    const entry = settings.entries[0]?.val;
    if (entry?.type !== "configSetting" || entry.configSetting.type !== "configSettingScpTiming") {
      throw new Error("the RPC node did not return the ledger timing setting");
    }
    const ledgers = health.latestLedger - health.oldestLedger;
    const seconds = Number(health.latestLedgerCloseTime) - Number(health.oldestLedgerCloseTime);
    return {
      targetMs: entry.configSetting.contractScpTiming.ledgerTargetCloseTimeMilliseconds,
      measuredMs: ledgers > 0 ? (seconds * 1000) / ledgers : Number.NaN,
      ledgers,
      latestLedger: health.latestLedger,
    };
  }

  private async health(): Promise<{
    latestLedger: number;
    oldestLedger: number;
    latestLedgerCloseTime: string;
    oldestLedgerCloseTime: string;
  }> {
    return this.call("getHealth");
  }

  /** The code behind one contract. */
  async contract(id: string): Promise<Fetched> {
    const hashes = await this.wasmHashes([id]);
    const found = hashes.get(id);
    if (!found) return { type: "missing" };
    if (found.type !== "wasm") return found;
    const program = (await this.programs([found.hash])).get(found.hash);
    return program ? { type: "wasm", hash: found.hash, ...program } : { type: "missing" };
  }

  /** What each contract runs. Contracts that do not exist are left out. */
  async wasmHashes(
    ids: string[],
  ): Promise<Map<string, { type: "wasm"; hash: string } | { type: "asset" } | { type: "shared" }>> {
    const out: Awaited<ReturnType<Network["wasmHashes"]>> = new Map();
    for (const part of chunk(ids, 150)) {
      const { entries } = await this.entries(part.map((id) => new Contract(id).getFootprint()));
      for (const { key, val } of entries) {
        if (key.type !== "contractData" || val.type !== "contractData") continue;
        if (val.contractData.val.type !== "scvContractInstance") continue;
        const id = contractIdOf(key.contractData.contract);
        if (!id) continue;
        const { executable } = val.contractData.val.instance;
        if (executable.type === "contractExecutableWasm") {
          out.set(id, { type: "wasm", hash: toHex(executable.wasmHash.value) });
        } else {
          out.set(id, { type: executable.type === "contractExecutableStellarAsset" ? "asset" : "shared" });
        }
      }
    }
    return out;
  }

  /** Compiled code by hash. */
  async programs(hashes: string[]): Promise<Map<string, Program>> {
    const out = new Map<string, Program>();
    // Code can be 128 KB each, so ask for a few at a time.
    for (const part of chunk(hashes, 20)) {
      const keys = part.map((h) =>
        xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: fromHex(h) })),
      );
      const { entries } = await this.entries(keys);
      for (const { val, lastModifiedLedgerSeq } of entries) {
        if (val.type !== "contractCode") continue;
        out.set(toHex(val.contractCode.hash.value), { code: val.contractCode.code, since: lastModifiedLedgerSeq ?? Infinity });
      }
    }
    return out;
  }

  /** Plain JSON-RPC, for the calls where the SDK drops fields we need. */
  async call<T>(method: string, params?: unknown): Promise<T> {
    return this.ask(async (url) => {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`status ${res.status}`);
      const body = (await res.json()) as { result?: T; error?: { message: string } };
      if (body.error) throw new Error(`${method}: ${body.error.message}`);
      return body.result as T;
    });
  }
}

export const isContractId = (s: string): boolean => StrKey.isValidContract(s);

function contractIdOf(address: xdr.ScAddress): string | undefined {
  return address.type === "scAddressTypeContract" ? StrKey.encodeContract(address.contractId.value) : undefined;
}

export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const fromHex = (hex: string): Uint8Array =>
  Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
