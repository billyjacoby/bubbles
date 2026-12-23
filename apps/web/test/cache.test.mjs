import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import "fake-indexeddb/auto";
import { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "../src/lib/query-keys.ts";
import { changeSession, createIdbPersister } from "../src/lib/persister.ts";
import {
  applyDelta, flattenFeed, flattenMessages, messagePage, nextOffset,
  upsertFeedMessage, upsertMessage,
} from "../src/lib/cache.ts";

const row = (id) => ({
  originalROWID: id, guid: String(id), dateCreated: id, chats: [{ guid: "chat" }],
});
const pages = (...rows) => ({ pages: [messagePage(rows, rows.length)], pageParams: [0] });
const feed = queryKeys.conversations;
const thread = queryKeys.messages("chat");

test("socket events cannot advance a saved REST cursor, even across a reload", () => {
  const client = new QueryClient();
  client.setQueryData(feed, pages(row(10)));
  client.setQueryData(thread, pages(row(10)));
  upsertFeedMessage(client, row(13));
  const saved = structuredClone(client.getQueryData(feed));
  assert.equal(saved.pages[0].cursor.startRowId, 10);
  let updates = 0;
  client.getQueryCache().subscribe((event) => { if (event.type === "updated") updates++; });
  applyDelta(client, [row(13), row(12), row(11)]);
  assert.equal(updates, 2);
  assert.equal(client.getQueryData(feed).pages[0].cursor.startRowId, 13);
  assert.deepEqual(flattenFeed(client.getQueryData(feed)).map(m => m.guid), ["13","12","11","10"]);
  assert.deepEqual(flattenMessages(client.getQueryData(thread)).map(m => m.guid), ["10","11","12","13"]);
});

test("a permanent socket echo before HTTP reconciliation leaves one confirmed message", () => {
  const client = new QueryClient();
  client.setQueryData(thread, pages(row(1)));
  const temp = { guid: "temp-2", text: "hello", dateCreated: 2 };
  for (const message of [temp, row(2), { ...row(2), tempGuid: temp.guid }, { ...temp, error: 1 }]) {
    upsertMessage(client, "chat", message);
  }
  const messages = flattenMessages(client.getQueryData(thread));
  assert.deepEqual(messages.map(m => m.guid), ["1", "2"]);
  assert.equal(messages[1].text, "hello");
  assert.equal(messages[1].error, 0);
});

test("history offsets count real inserts and tolerate page overlap", () => {
  const client = new QueryClient();
  client.setQueryData(thread, pages(row(3), row(2)));
  upsertMessage(client, "chat", row(4));
  upsertMessage(client, "chat", { guid: "temp-5", dateCreated: 5 });
  const data = client.getQueryData(thread);
  assert.equal(nextOffset(data.pages[0], data.pages), 3);
  const older = messagePage([row(2), row(1)], 2);
  const combined = { pages: [...data.pages, older] };
  assert.equal(nextOffset(older, combined.pages), 4);
  assert.deepEqual(flattenMessages(combined).map(m => m.guid), ["1","2","3","4","temp-5"]);
});

test("session changes isolate cached history and exclude stale tab writes", async () => {
  const first = createIdbPersister("a");
  const second = createIdbPersister("b");
  await changeSession("a");
  await first.persistClient({ clientState: "A" });
  assert.equal((await first.restoreClient()).clientState, "A");
  assert.equal(await second.restoreClient(), undefined);
  await changeSession("b");
  await second.persistClient({ clientState: "B" });
  await first.persistClient({ clientState: "old tab" });
  await first.removeClient();
  assert.equal((await second.restoreClient()).clientState, "B");
  await changeSession(null);
  await second.persistClient({ clientState: "late" });
  assert.equal(await second.restoreClient(), undefined);
});

test("service worker purges old shells and never caches authenticated HTML", async () => {
  const handlers = {};
  const origin = "https://app.example";
  const deleted = [];
  let offline = false;
  const worker = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
  runInNewContext(worker, {
    self: {
      location: { origin }, clients: { claim() {} },
      addEventListener(name, callback) { handlers[name] = callback; },
    },
    caches: {
      keys: async () => ["bubbles-shell-v1", "bubbles-assets-v1", "unrelated"],
      delete: async (name) => deleted.push(name),
      open: () => assert.fail("Navigation accessed Cache Storage"),
    },
    URL, Response,
    fetch: async () => {
      if (offline) throw new Error("offline");
      return new Response("private document");
    },
  });
  let result;
  handlers.activate({ waitUntil(task) { result = task; } });
  await result;
  assert.deepEqual(deleted, ["bubbles-shell-v1", "bubbles-assets-v1"]);
  const navigate = async () => {
    handlers.fetch({
      request: { method: "GET", url: origin + "/chats", mode: "navigate" },
      respondWith(task) { result = task; },
    });
    return result;
  };
  assert.equal(await (await navigate()).text(), "private document");
  offline = true;
  const response = await navigate();
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /private document/);
});
