import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { advanceWindow, buildThread, decodePayload, messageText, ping, queryMessageDelta } from "@bubbles/shared";

const connection = { serverUrl: "https://example.invalid", password: randomUUID() };
const row = (n) => ({ guid: String(n), originalROWID: n, dateCreated: n });

test("both cursor modes drain a 501-message backlog before advancing", async (t) => {
  const rows = Array.from({ length: 501 }, (_, i) => row(502 - i));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_, { body, signal }) => {
    const { offset, limit, after, where } = JSON.parse(body);
    assert.ok(signal);
    calls.push([where?.[0].args.startRowId ?? after, offset]);
    return Response.json({ data: rows.slice(offset, offset + limit) });
  });
  for (const cursor of [{ kind: "rowId", startRowId: 1 }, { kind: "timestamp", after: 1 }]) {
    const messages = await queryMessageDelta(connection, cursor);
    assert.equal(messages.length, 501);
    assert.equal(messages.at(-1).originalROWID, 2);
    assert.deepEqual(advanceWindow(cursor, messages), { kind: "rowId", startRowId: 502 });
  }
  assert.deepEqual(calls, [[1, 0], [1, 500], [1, 0], [1, 500]]);
});

test("an incomplete catch-up rejects without committing the first page", async (t) => {
  const cursor = { kind: "rowId", startRowId: 1 };
  t.mock.method(globalThis, "fetch", async (_, { body }) => {
    if (JSON.parse(body).offset) throw new Error("disconnected");
    return Response.json({ data: Array.from({ length: 500 }, (_, i) => row(501 - i)) });
  });
  await assert.rejects(queryMessageDelta(connection, cursor));
  assert.deepEqual(cursor, { kind: "rowId", startRowId: 1 });
});

test("ping requires the expected BlueBubbles response", async (t) => {
  let data = "OK";
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }));
  assert.equal(await ping(connection), false);
  data = { message: "pong" };
  assert.equal(await ping(connection), true);
});

test("invalid socket envelopes are ignored without breaking legacy messages", () => {
  for (const raw of ["null", "true", '"text"', 3, "bad JSON"]) {
    assert.equal(decodePayload(raw, connection.password), null);
  }
  assert.deepEqual(decodePayload(row(1), connection.password), row(1));
  assert.deepEqual(decodePayload({ data: JSON.stringify(row(1)) }, connection.password), row(1));
});

test("removing one participant's reaction leaves other participants and parts intact", () => {
  const reaction = (n, handleId, type, part = 0) => ({
    ...row(n), handleId, associatedMessageGuid: "p:" + part + "/1", associatedMessageType: type,
  });
  const items = buildThread([
    row(1), reaction(2, 1, "love"), reaction(3, 2, "love"),
    reaction(4, 1, "like", 1), reaction(5, 1, "-love"),
  ]);
  assert.deepEqual(items.find(i => i.kind === "message").reactions.map(m => m.guid), ["3", "4"]);
});

test("unsent messages cannot reappear in text previews", () => {
  const message = { ...row(1), text: "old", attributedBody: { string: "old" },
    dateEdited: 2, messageSummaryInfo: [{ rp: [0] }] };
  assert.equal(messageText(message), "Message deleted");
});
