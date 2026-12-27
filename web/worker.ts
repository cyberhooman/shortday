/** Reads a contract away from the page, because a big one can take half a minute. */
import { analyzeWasm } from "../src/analyze.ts";
import { buildReport } from "../src/report.ts";

onmessage = ({ data }: MessageEvent<Uint8Array>): void => {
  try {
    postMessage(buildReport(analyzeWasm(data)));
  } catch (error) {
    postMessage((error as Error).message);
  }
};
