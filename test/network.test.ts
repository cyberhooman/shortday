import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";
import { Network } from "../src/index.ts";

/** A node that is busy the first two times, like the public one can be. */
let busy = 2;
let server: Server;
let url = "";

before(async () => {
  server = createServer((_, res) => {
    if (busy-- > 0) res.writeHead(429).end("too many requests");
    else res.writeHead(200, { "content-type": "application/json" }).end('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}');
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => server.close());

test("asks again when a node is busy", async () => {
  assert.deepEqual(await new Network(url).call("getHealth"), { ok: true });
});

test("says what to do when no node answers", async () => {
  busy = Infinity;
  await assert.rejects(new Network(url).call("getHealth"), /No Stellar node answered \(status 429\).*--network/);
});
