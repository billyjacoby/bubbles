"use client";

import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { advanceWindow, deltaWindow, type DeltaWindow, type Message } from "@bubbles/shared";
import { queryKeys } from "@/lib/query-keys";

export interface MessagePage {
  messages: Message[];
  hasMore: boolean;
  cursor: DeltaWindow;
}

export type MessagePages = InfiniteData<MessagePage, number>;

export function messagePage(messages: Message[], limit: number): MessagePage {
  return { messages, hasMore: messages.length === limit, cursor: deltaWindow(messages) };
}

// Page boundaries move when new messages arrive. Count distinct server rows
// and tolerate overlap if the server changes during the request.
function uniqueMessages(pages: MessagePage[]): Map<string, Message> {
  const byGuid = new Map<string, Message>();
  for (const { messages } of pages) {
    for (const message of messages) {
      if (!byGuid.has(message.guid)) byGuid.set(message.guid, message);
    }
  }
  return byGuid;
}

export function nextOffset(last: MessagePage, pages: MessagePage[]): number | undefined {
  if (!last.hasMore) return undefined;
  let count = 0;
  for (const guid of uniqueMessages(pages).keys()) {
    if (!guid.startsWith("temp-")) count++;
  }
  return count;
}

// Merge one batch in one cache write. A socket echo can insert the real GUID
// before the HTTP response tells us which temporary bubble to remove.
function mergePages(
  existing: MessagePages | undefined,
  incoming: Message[],
  fromRest = false,
): MessagePages | undefined {
  if (!existing?.pages.length || !incoming.length) return existing;
  const records = uniqueMessages(existing.pages);
  const confirmed = new Set<string>();
  for (const message of records.values()) {
    if (message.tempGuid) confirmed.add(message.tempGuid);
  }
  for (const message of incoming) {
    if (confirmed.has(message.guid)) continue;
    const previous = records.get(message.guid);
    const temp = message.tempGuid ? records.get(message.tempGuid) : undefined;
    if (message.tempGuid && message.tempGuid !== message.guid) {
      records.delete(message.tempGuid);
      confirmed.add(message.tempGuid);
    }
    records.set(message.guid, {
      ...temp,
      ...(temp ? { error: 0 } : {}),
      ...previous,
      ...message,
    });
  }

  const ordered = [...records.values()].sort((a, b) => (b.dateCreated ?? 0) - (a.dateCreated ?? 0));
  // Keep older page sizes stable. Live inserts grow the first page.
  let end = ordered.length;
  const pages = existing.pages.slice();
  for (let i = pages.length - 1; i >= 0; i--) {
    const page = pages[i];
    const start = i === 0 ? 0 : Math.max(0, end - page.messages.length);
    pages[i] = {
      ...page,
      messages: ordered.slice(start, end),
      cursor: i === 0 && fromRest ? advanceWindow(page.cursor, incoming) : page.cursor,
    };
    end = start;
  }
  return { ...existing, pages };
}

export function upsertMessage(client: QueryClient, chatGuid: string, message: Message): void {
  client.setQueryData<MessagePages>(queryKeys.messages(chatGuid), (data) =>
    mergePages(data, [message]),
  );
}

export function upsertFeedMessage(client: QueryClient, message: Message): void {
  client.setQueryData<MessagePages>(queryKeys.conversations, (data) =>
    mergePages(data, [message]),
  );
}

export function applyDelta(client: QueryClient, messages: Message[]): void {
  if (!messages.length) return;
  const byChat = new Map<string, Message[]>();
  for (const message of messages) {
    for (const chat of message.chats ?? []) {
      const batch = byChat.get(chat.guid) ?? [];
      batch.push(message);
      byChat.set(chat.guid, batch);
    }
  }
  for (const [guid, batch] of byChat) {
    client.setQueryData<MessagePages>(queryKeys.messages(guid), (data) => mergePages(data, batch));
  }
  // Commit the cursor last so a persisted snapshot never leads the threads.
  client.setQueryData<MessagePages>(queryKeys.conversations, (data) =>
    mergePages(data, messages, true),
  );
}

export function flattenMessages(data: MessagePages | undefined): Message[] {
  return flattenFeed(data).reverse();
}

export function flattenFeed(data: MessagePages | undefined): Message[] {
  return data ? [...uniqueMessages(data.pages).values()] : [];
}
