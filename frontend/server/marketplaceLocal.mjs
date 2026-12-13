import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { objectPath, validatePhoto } from "./marketplaceImages.mjs";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

// Only the loopback Vite adapter opens a local database. Vercel must use shared storage.
export function localStore(filename, namespace) {
  function use(action) {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    mkdirSync(dirname(filename), { recursive: true });
    const db = new DatabaseSync(filename);
    try {
      db.exec("PRAGMA busy_timeout = 3000");
      db.exec("CREATE TABLE IF NOT EXISTS market (name TEXT PRIMARY KEY, snapshot TEXT NOT NULL)");
      return action(db);
    } finally {
      db.close();
    }
  }
  return {
    read: () => use(db => db.prepare("SELECT snapshot FROM market WHERE name = ?").get(namespace)?.snapshot ?? null),
    commit: (before, after) => use(db => {
      const result = before === null
        ? db.prepare("INSERT OR IGNORE INTO market VALUES (?, ?)").run(namespace, after)
        : db.prepare("UPDATE market SET snapshot = ? WHERE name = ? AND snapshot = ?").run(after, namespace, before);
      return result.changes === 1;
    }),
  };
}

export function localImages(directory, dependencies = new URL("../../scripts/package.json", import.meta.url)) {
  const require = createRequire(dependencies);
  const path = key => join(directory, objectPath(key));
  return {
    validate: (bytes, mime, avatar) => validatePhoto(require("sharp"), bytes, mime, avatar),
    async put(key, bytes) {
      const filename = path(key);
      await mkdir(dirname(filename), { recursive: true });
      try { await writeFile(filename, bytes, { flag: "wx", mode: 0o600 }); }
      catch (error) {
        if (error.code !== "EEXIST" || !(await readFile(filename)).equals(bytes)) throw error;
      }
    },
    async get(key, limit) {
      const bytes = await readFile(path(key));
      if (bytes.length > limit) throw new Error("Stored image exceeds its size limit.");
      return bytes;
    },
  };
}
