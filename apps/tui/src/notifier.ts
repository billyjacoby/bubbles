#!/usr/bin/env node
import { spawn } from "node:child_process";
import { watchFile } from "node:fs";
import {
  advanceWindow,
  buildContactIndex,
  chatTitle,
  connectSocket,
  deltaWindow,
  deriveConversations,
  getContacts,
  isReaction,
  lookupContact,
  messageText,
  queryMessageDelta,
  queryRecentMessages,
  type Connection,
  type Message,
} from "@bubbles/shared";
import { loadCache } from "./cache.js";
import { configFile, loadConnection } from "./config.js";

const POLL_INTERVAL = 10_000;

function mergeFeed(current: Message[], incoming: Message[]): Message[] {
  const byGuid = new Map(current.map((message) => [message.guid, message]));
  for (const message of incoming) {
    byGuid.set(message.guid, { ...byGuid.get(message.guid), ...message });
  }
  return [...byGuid.values()]
    .sort((a, b) => (b.dateCreated ?? 0) - (a.dateCreated ?? 0))
    .slice(0, 750);
}

function notificationBody(message: Message): string {
  const text = messageText(message).replace(/\s+/g, " ").trim();
  if (text) return text;
  if (message.hasAttachments) return "Attachment";
  return "New message";
}

function launchNotification(title: string, body: string): void {
  const customCommand = process.env.BUBBLES_NOTIFICATION_COMMAND?.trim();
  let command: string;
  let args: string[];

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
      body,
    ];
  } else {
    process.stdout.write(`${title}: ${body}\n`);
    return;
  }

  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.on("error", (error) => {
    process.stderr.write(`Notification failed: ${error.message}\n`);
  });
  child.unref();
}

// A supervised listener can start before onboarding. Watch the path, including
// atomic replacements, and let the supervisor restart us when accounts change.
async function listenerConnection() {
  if (!process.argv.includes("--watch-config")) return loadConnection();
  const path = configFile();
  let active: Connection | undefined;
  return new Promise<Connection>((resolve) => {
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
    watchFile(path, { interval: 2000 }, check);
    void check();
  });
}

const connection = await listenerConnection();
if (!connection) {
  process.stderr.write("Bubbles is not configured. Run bubbles-tui --setup first.\n");
  process.exit(1);
}

const cache = await loadCache(connection);
let contacts = buildContactIndex(cache?.contacts ?? []);
let feed = await queryRecentMessages(connection, { limit: 750 }).catch(() => {
  process.stderr.write("Could not sync messages. Check your connection and server settings.\n");
  process.exit(1);
});
let cursor = deltaWindow(feed);
const seen = new Set(feed.map((message) => message.guid));

const refreshContacts = async () => {
  try {
    contacts = buildContactIndex(await getContacts(connection));
  } catch {
    // Keep the last known address book while the server is unavailable.
  }
};
const contactInterval = 6 * 60 * 60_000;
if (!cache?.contacts.length || Date.now() - cache.contactsUpdatedAt >= contactInterval) {
  void refreshContacts();
}
const contactTimer = setInterval(refreshContacts, contactInterval);

const notifyMessage = (message: Message) => {
  const resolveName = (address: string) => lookupContact(contacts, address)?.name;
  const chat = message.chats?.[0];
  const sender = message.handle
    ? resolveName(message.handle.address) ??
      message.handle.formattedAddress ??
      message.handle.address
    : "New message";
  const hydratedChat = chat?.guid
    ? deriveConversations(feed).find((conversation) => conversation.chat.guid === chat.guid)
        ?.chat ?? chat
    : chat;
  const title = hydratedChat ? chatTitle(hydratedChat, resolveName) : sender;
  launchNotification(title, notificationBody(message));
};

const accept = (messages: Message[], notify: boolean) => {
  if (!messages.length) return;
  feed = mergeFeed(feed, messages);
  const pending: Message[] = [];
  for (const message of messages) {
    if (notify && !seen.has(message.guid) && !message.isFromMe && !isReaction(message)) {
      pending.push(message);
    }
    seen.add(message.guid);
  }
  // Retain several feed windows for socket echoes without growing forever.
  while (seen.size > 3000) seen.delete(seen.values().next().value!);
  if (pending.length > 5) launchNotification("Bubbles", `${pending.length} new messages`);
  else pending.forEach(notifyMessage);
};

let polling = false;
const poll = async () => {
  if (polling) return;
  polling = true;
  try {
    const incoming = await queryMessageDelta(connection, cursor);
    accept(incoming.reverse(), true);
    cursor = advanceWindow(cursor, incoming);
  } catch {
    process.stderr.write("Message sync failed. Retrying.\n");
  } finally {
    polling = false;
  }
};

const socket = connectSocket(connection, {
  onConnectionChange: (connected) => {
    process.stdout.write(connected ? "Connected\n" : "Disconnected\n");
    if (connected) void poll();
  },
  onNewMessage: (message) => accept([message], true),
  onUpdatedMessage: (message) => accept([message], false),
});

const timer = setInterval(() => void poll(), POLL_INTERVAL);
const stop = () => {
  clearInterval(timer);
  clearInterval(contactTimer);
  socket.disconnect();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
