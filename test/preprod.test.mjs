import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import relay from "../api/preprod.mjs";

const base = "https://example.org";
const prefix = "/api/cardano/preprod/";
const same = { "sec-fetch-site": "same-origin" };
const history = "addresses/addr_test1wzty6ajwa5xk5jdpr84y2x6ljpqjsp5gv76g96jac75pa0qyq4nex/transactions";
const run = (path, headers = same, method = "GET") =>
  relay.fetch(new Request(base + path, { headers, method }));

test("the deployed Preprod relay only serves the application's reads", async t => {
  const previous = process.env.DEMETER_API_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.DEMETER_API_KEY;
    else process.env.DEMETER_API_KEY = previous;
  });
  const calls = [];
  const key = randomUUID();
  let provider = () => Response.json({ network_magic: 1 });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push([url, options]);
    return provider();
  });
  delete process.env.DEMETER_API_KEY;
  assert.equal((await run(prefix + "genesis")).status, 503);
  process.env.DEMETER_API_KEY = key;
  assert.equal((await run(prefix + "genesis", {})).status, 403);
  assert.equal((await run(prefix + "genesis", { ...same, origin: "https://other.example" })).status, 403);
  assert.equal((await run(prefix + "tx/submit", same, "POST")).status, 405);
  for (const path of [
    prefix + "tx/submit", prefix + "utils/txs/evaluate", prefix + "addresses/addr_test1other/transactions",
    "/api/preprod?resource=https%3A%2F%2Fother.example", "/api/preprod?resource=..%2Fsecrets",
    "/api/preprod?resource=genesis&resource=blocks/latest", prefix + "genesis?page=2",
    prefix + history + "?count=101", prefix + history + "?page=0", prefix + history + "?page=1&page=2",
    prefix + history + "?url=https://other.example",
  ]) {
    assert.ok([400, 404].includes((await run(path)).status), path);
  }
  assert.equal(calls.length, 0);

  const root = "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0/";
  for (const path of [
    "genesis", "blocks/latest", "epochs/latest/parameters", "txs/" + "ab".repeat(32) + "/utxos",
    history + "?page=1&order=asc&count=100", "addresses/addr_test1" + "a".repeat(54) + "/utxos",
  ]) {
    const [resource, params] = path.split("?");
    const rewritten = "/api/preprod?resource=" + encodeURIComponent(resource) + (params ? "&" + params : "");
    for (const route of [prefix + path, rewritten]) {
      const result = await run(route, { ...same, authorization: "discard", cookie: "discard" });
      assert.equal(result.status, 200);
      assert.equal(result.headers.get("cache-control"), "no-store");
      assert.deepEqual(await result.json(), { network_magic: 1 });
      const [url, options] = calls.at(-1);
      assert.equal(url, root + path);
      assert.deepEqual(options.headers, { project_id: key, accept: "application/json" });
      assert.equal(options.redirect, "error");
    }
  }

  for (const [status, expected] of [[200, 502], [401, 503], [404, 404], [429, 503], [500, 503]]) {
    provider = () => Response.json({ key }, { status });
    const result = await run(prefix + "blocks/latest");
    assert.equal(result.status, expected);
    assert.ok(!(await result.text()).includes(key));
  }
  provider = () => { throw new Error(key); };
  const result = await run(prefix + "blocks/latest");
  assert.equal(result.status, 503);
  assert.ok(!(await result.text()).includes(key));
});

