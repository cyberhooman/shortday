/** Turning ledgers into words people use. */

/** What contracts assume today, and the two speeds worth planning for. */
export const SPEED = {
  /** The usual assumption: 17,280 ledgers in a day. */
  assumed: 5000,
  /** The fastest the validators can vote for without a protocol upgrade. */
  oneVote: 4000,
  /** What SDF has on its roadmap. */
  roadmap: 2500,
} as const;

/**
 * The most ledgers the network keeps an entry alive for, 180 days at 5 seconds.
 * It is the network setting `max_entry_ttl`, read from mainnet on 25 Dec 2026.
 * A vote can change it.
 */
export const MAX_STORAGE_LIFE = 3_110_400;

const UNITS: [name: string, seconds: number][] = [
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
  ["second", 1],
];

/** "30 days", "12 hours", "16.7 minutes". */
export function duration(ledgers: number, msPerLedger: number): string {
  const seconds = (ledgers * msPerLedger) / 1000;
  // Under two days, hours are easier to compare than "1.2 days".
  const [name, size] =
    UNITS.find(([, s], i) => seconds >= s * (i === 0 ? 2 : 1)) ?? UNITS.at(-1)!;
  const n = Math.round((seconds / size) * 10) / 10;
  const text = n >= 100 ? Math.round(n).toLocaleString("en-US") : String(n);
  return `${text} ${name}${n === 1 ? "" : "s"}`;
}

export const count = (n: number): string => n.toLocaleString("en-US");
