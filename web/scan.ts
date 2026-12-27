/** Reads a contract from the network and follows its code. The Stellar SDK is big, so it only loads when it is needed. */
import type { Fetched, NetworkName, Report, Speed } from "../src/index.ts";

const network = () => import("../src/network.ts");

let worker: Worker | undefined;

/** The scan itself. A new one stops the one before it. */
export function analyse(code: Uint8Array): Promise<Report> {
  worker?.terminate();
  const own = new Worker("worker.js", { type: "module" });
  worker = own;
  return new Promise((resolve, reject) => {
    own.onmessage = ({ data }: MessageEvent<Report | string>) => {
      if (typeof data === "string") reject(new Error(data));
      else resolve(data);
    };
    own.onerror = () => reject(new Error("the scanner did not start"));
    own.postMessage(code);
  });
}

export async function isContractId(id: string): Promise<boolean> {
  return (await network()).isContractId(id);
}

export async function read(id: string, name: NetworkName): Promise<Fetched> {
  const { Network } = await network();
  return new Network(name).contract(id);
}

export async function mainnetSpeed(): Promise<Speed> {
  const { Network } = await network();
  return new Network("mainnet").speed();
}
