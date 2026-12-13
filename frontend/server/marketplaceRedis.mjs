// A bounded snapshot keeps one username check, revision update and write atomic.
export function redisStore(url, token, namespace, upstream = fetch) {
  if (!url || !token || !/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.upstash\.io\/?$/i.test(url)) return;
  const name = "hold-and-sold:v2:" + namespace;
  async function command(args) {
    const response = await upstream(url, {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(args), redirect: "error", signal: AbortSignal.timeout(7_000), cache: "no-store",
    });
    if (!response.ok) throw new Error("Marketplace storage is unavailable.");
    const { result, error } = await response.json();
    if (error || result === undefined) throw new Error("Invalid storage response.");
    return result;
  }
  const update = [
    "local old = redis.call('GET', KEYS[1]) or ''",
    "if old ~= ARGV[1] then return 0 end",
    "redis.call('SET', KEYS[1], ARGV[2])",
    "return 1",
  ].join("\n");
  return {
    read: () => command(["GET", name]),
    commit: async (before, after) => (await command(["EVAL", update, 1, name, before ?? "", after])) === 1,
  };
}

export function productionCatalog(env, namespace) {
  if (env.VERCEL_ENV !== "production") return;
  const pairs = [
    [env.MARKETPLACE_REDIS_REST_URL, env.MARKETPLACE_REDIS_REST_TOKEN],
    [env.KV_REST_API_URL, env.KV_REST_API_TOKEN],
  ];
  for (const [url, token] of pairs) {
    if (url?.trim() && token?.trim()) return redisStore(url.trim(), token.trim(), namespace);
  }
}
