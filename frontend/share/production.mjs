import { readFile } from "node:fs/promises";
import { offerPreview } from "./preview.mjs";

// Vercel can expose either the original pathname or the rewritten function URL.
export function shareResponse(request, config, sharp) {
  const url = new URL(request.url);
  const path = /^\/o\/([a-f0-9]{32})(\/card\.jpg)?\/?$/.exec(url.pathname);
  const card = path ? Boolean(path[2]) : url.searchParams.has("card");
  const id = path?.[1] ?? url.searchParams.get(card ? "card" : "share");
  if (!id && !url.pathname.startsWith("/o/")) return;
  return offerPreview(request, id, card, {
    ...config, sharp, template: () => readFile("frontend/dist/index.html", "utf8"),
  });
}
