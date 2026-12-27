/**
 * Builds the command into one JavaScript file, so other projects can install it.
 * Node runs TypeScript here, but not inside another project's node_modules.
 */
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const path = (p: string): string => fileURLToPath(new URL(`../${p}`, import.meta.url));

await build({
  entryPoints: [path("src/cli.ts")],
  outfile: path("bin/shortday.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  logLevel: "warning",
  // Some packages inside still use require().
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
});
