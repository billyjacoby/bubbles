#!/usr/bin/env node
import { createRequire as __bubblesCreateRequire } from "node:module"; const require = __bubblesCreateRequire(import.meta.url);
import {
  buildContactIndex,
  chatTitle,
  configFile,
  connectSocket,
  deltaWindow,
  deriveConversations,
  getContacts,
  isReaction,
  loadCache,
  loadConnection,
  lookupContact,
  messageText,
  queryMessagesSinceRowId,
  queryRecentMessages
} from "./chunk-5RZJSYGZ.mjs";
import "./chunk-R6QD3UPJ.mjs";
import "./chunk-NWJBQBX3.mjs";

// ../tui/src/notifier.ts
import { spawn } from "node:child_process";
import { watchFile } from "node:fs";
var POLL_INTERVAL = 1e4;
function mergeFeed(current, incoming) {
  const byGuid = new Map(current.map((message) => [message.guid, message]));
  for (const message of incoming) {
    byGuid.set(message.guid, { ...byGuid.get(message.guid), ...message });
  }
  return [...byGuid.values()].sort((a, b) => (b.dateCreated ?? 0) - (a.dateCreated ?? 0)).slice(0, 750);
}
function notificationBody(message) {
  const text = messageText(message).replace(/\s+/g, " ").trim();
  if (text) return text;
  if (message.hasAttachments) return "Attachment";
  return "New message";
}
function launchNotification(title, body) {
  const customCommand = process.env.BUBBLES_NOTIFICATION_COMMAND?.trim();
  let command;
  let args;
  if (customCommand) {
    command = customCommand;
    args = [title, body];
  } else if (process.platform === "linux") {
    command = "notify-send";
    args = ["--app-name", "Bubbles", "--", title, body];
  } else if (process.platform === "darwin") {
    command = "osascript";
    args = [
      "-e",
      "on run argv",
      "-e",
      "display notification (item 2 of argv) with title (item 1 of argv)",
      "-e",
      "end run",
      title,
      body
    ];
  } else {
    process.stdout.write(`${title}: ${body}
`);
    return;
  }
  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.on("error", (error) => {
    process.stderr.write(`Notification failed: ${error.message}
`);
  });
  child.unref();
}
async function listenerConnection() {
  if (!process.argv.includes("--watch-config")) return loadConnection();
  const path = configFile();
  let active;
  return new Promise((resolve) => {
    const check = async () => {
      const next = await loadConnection(path);
      if (!active) {
        if (next) {
          active = next;
          resolve(next);
        } else {
          process.stdout.write("Setup required\n");
        }
      } else if (active.serverUrl !== next?.serverUrl || active.password !== next?.password) {
        process.exit(0);
      }
    };
    watchFile(path, { interval: 2e3 }, check);
    void check();
  });
}
var connection = await listenerConnection();
if (!connection) {
  process.stderr.write("Bubbles is not configured. Run bubbles-tui --setup first.\n");
  process.exit(1);
}
var cache = await loadCache(connection);
var contacts = buildContactIndex(cache?.contacts ?? []);
var syncedFeed = await queryRecentMessages(connection, { limit: 750 }).catch(() => {
  process.stderr.write("Could not sync messages. Check your connection and server settings.\n");
  process.exit(1);
});
var feed = syncedFeed;
var seen = new Set(syncedFeed.map((message) => message.guid));
if ((cache?.contacts.length ?? 0) === 0) {
  void getContacts(connection).then((items) => {
    contacts = buildContactIndex(items);
  }).catch(() => void 0);
}
var accept = (message, notify) => {
  const isNew = !seen.has(message.guid);
  seen.add(message.guid);
  feed = mergeFeed(feed, [message]);
  if (!notify || !isNew || message.isFromMe || isReaction(message)) return;
  const resolveName = (address) => lookupContact(contacts, address)?.name;
  const chat = message.chats?.[0];
  const sender = message.handle ? resolveName(message.handle.address) ?? message.handle.formattedAddress ?? message.handle.address : "New message";
  const hydratedChat = chat?.guid ? deriveConversations(feed).find((conversation) => conversation.chat.guid === chat.guid)?.chat ?? chat : chat;
  const title = hydratedChat ? chatTitle(hydratedChat, resolveName) : sender;
  launchNotification(title, notificationBody(message));
};
var polling = false;
var poll = async () => {
  if (polling) return;
  polling = true;
  try {
    const window = deltaWindow(syncedFeed);
    const incoming = window.kind === "rowId" ? await queryMessagesSinceRowId(connection, window.startRowId, { limit: 500 }) : await queryRecentMessages(connection, {
      after: window.kind === "timestamp" ? window.after : void 0,
      limit: 750
    });
    syncedFeed = mergeFeed(syncedFeed, incoming);
    for (const message of [...incoming].reverse()) accept(message, true);
  } catch {
    process.stderr.write("Message sync failed. Retrying.\n");
  } finally {
    polling = false;
  }
};
var socket = connectSocket(connection, {
  onConnectionChange: (connected) => {
    process.stdout.write(connected ? "Connected\n" : "Disconnected\n");
    if (connected) void poll();
  },
  onNewMessage: (message) => accept(message, true),
  onUpdatedMessage: (message) => accept(message, false)
});
var timer = setInterval(() => void poll(), POLL_INTERVAL);
var stop = () => {
  clearInterval(timer);
  socket.disconnect();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
