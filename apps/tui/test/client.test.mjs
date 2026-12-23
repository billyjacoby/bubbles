import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { resolveConnection } from "../src/cli.ts";
import { changeDraft, cycleFailed, restoreFailed } from "../src/drafts.ts";

test("server overrides only inherit saved credentials on the same origin", () => {
  const saved = { serverUrl: "https://a.example", password: randomUUID() };
  assert.ok(resolveConnection({ server: "a.example/" }, saved));
  assert.equal(resolveConnection({ server: "b.example" }, saved), undefined);
  assert.equal(resolveConnection({ server: "http://a.example" }, saved), undefined);
  assert.ok(resolveConnection({ server: "b.example", password: randomUUID() }, saved));
});

test("a late failed send preserves new work in both chats", () => {
  let drafts = changeDraft(new Map(), "B", () => ({ text: "B text", failed: [] }));
  drafts = changeDraft(drafts, "A", () => ({ text: "new A", failed: [] }));
  drafts = changeDraft(drafts, "A", old => restoreFailed(old, "failed A"));
  assert.equal(drafts.get("A").text, "new A");
  drafts = changeDraft(drafts, "A", cycleFailed);
  assert.equal(drafts.get("A").text, "failed A");
  assert.equal(drafts.get("B").text, "B text");
  assert.equal(cycleFailed(drafts.get("A")).text, "new A");
});

test("a restart recovers the REST position separately from the last live event", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { emptyCache, loadCache, saveCache } = await import("../src/cache.ts");
  const home = await mkdtemp(join(tmpdir(), "bubbles-cache-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = join(home, "cache.json");
  const connection = { serverUrl: "https://example.invalid", password: randomUUID() };
  const cursor = { kind: "rowId", startRowId: 15 };
  const feed = [{ guid: "latest", originalROWID: 17 }];
  await saveCache(connection, { ...emptyCache(), cursor, feed }, file);
  const restored = await loadCache(connection, file);
  assert.deepEqual(restored.cursor, cursor);
  assert.deepEqual(restored.feed, feed);
  assert.equal(await loadCache({ ...connection, password: randomUUID() }, file), undefined);
});
