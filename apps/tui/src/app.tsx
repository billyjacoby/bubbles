import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Text, useApp, useInput } from "ink";
import {
  buildContactIndex,
  chatService,
  chatTitle,
  connectSocket,
  conversationChat,
  deriveConversations,
  advanceWindow,
  formatTime,
  getChatMessages,
  getContacts,
  getServerInfo,
  lookupContact,
  messageService,
  messageText,
  queryMessageDelta,
  queryRecentMessages,
  resolveSendMethod,
  sendText,
  type Connection,
  type ContactIndex,
  type Conversation,
  type Message,
} from "@bubbles/shared";
import { emptyCache, saveCache, type TuiCache } from "./cache.js";
import { blankDraft, changeDraft, cycleFailed, restoreFailed, type Drafts } from "./drafts.js";
import { isMouseInput, useMouse } from "./use-mouse.js";

const BLUE = "#5b8def";
const GREEN = "#34c759";
const MUTED = "#727a84";
const CONTACT_CACHE_TTL = 24 * 60 * 60 * 1000;
type FocusedPane = "conversations" | "messages" | "composer";
const PARTICIPANT_COLORS = [
  "#6fd3c8",
  "#f38ba8",
  "#f9c97c",
  "#c6a0f6",
  "#91d7e3",
  "#a6da95",
] as const;

function clip(value: string, width: number): string {
  if (width <= 0) return "";
  if (value.length <= width) return value;
  if (width === 1) return "…";
  return `${value.slice(0, width - 1)}…`;
}

function displayText(message: Message): string {
  const text = messageText(message);
  if (text) return text.replace(/\s+/g, " ");
  if (message.hasAttachments) return "[attachment]";
  return "[empty message]";
}

function colorForName(name: string): string {
  let hash = 0;
  for (const character of name) {
    hash = (hash * 31 + character.codePointAt(0)!) >>> 0;
  }
  return PARTICIPANT_COLORS[hash % PARTICIPANT_COLORS.length];
}

function mergeFeed(current: Message[], incoming: Message[]): Message[] {
  const byGuid = new Map(current.map((message) => [message.guid, message]));
  for (const message of incoming) {
    const previous = byGuid.get(message.guid);
    byGuid.set(message.guid, {
      ...previous,
      ...message,
      chats: message.chats?.length ? message.chats : previous?.chats,
    });
  }
  return [...byGuid.values()]
    .sort((a, b) => (b.dateCreated ?? 0) - (a.dateCreated ?? 0))
    .slice(0, 750);
}

function mergeThread(current: Message[], incoming: Message[]): Message[] {
  const byGuid = new Map(current.map((message) => [message.guid, message]));
  for (const message of incoming) {
    const previous = byGuid.get(message.guid);
    byGuid.set(message.guid, { ...previous, ...message });
  }
  return [...byGuid.values()].sort(
    (a, b) => (a.dateCreated ?? 0) - (b.dateCreated ?? 0),
  ).slice(-500);
}

export function App({
  connection,
  initialCache,
}: {
  connection: Connection;
  initialCache?: TuiCache;
}) {
  const { exit } = useApp();
  const initialCacheRef = useRef(initialCache ?? emptyCache());
  const startingCache = initialCacheRef.current;
  const cacheRef = useRef(startingCache);
  const feedRef = useRef(startingCache.feed);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const selectedGuidRef = useRef<string | undefined>(undefined);
  const refreshingRef = useRef(false);
  const refreshQueuedRef = useRef(false);
  const forceRefreshQueuedRef = useRef(false);
  const startingConversationsRef = useRef(
    deriveConversations(startingCache.feed),
  );
  const [conversations, setConversations] = useState<Conversation[]>(
    startingConversationsRef.current,
  );
  const [selectedGuid, setSelectedGuid] = useState<string | undefined>(
    startingConversationsRef.current[0]?.chat.guid,
  );
  const [threads, setThreads] = useState(startingCache.threads);
  const [contacts, setContacts] = useState<ContactIndex>(() =>
    buildContactIndex(startingCache.contacts),
  );
  const [privateApi, setPrivateApi] = useState(false);
  const [drafts, setDrafts] = useState<Drafts>(() => new Map());
  const [focusedPane, setFocusedPane] = useState<FocusedPane>("conversations");
  const [messageOffset, setMessageOffset] = useState(0);
  const [busy, setBusy] = useState(startingCache.feed.length === 0);
  const [connected, setConnected] = useState(false);
  const [status, setStatus] = useState(
    startingCache.feed.length > 0 ? "cached · syncing…" : "connecting…",
  );

  const resolveName = useCallback(
    (address: string) => lookupContact(contacts, address)?.name,
    [contacts],
  );

  const selected = Math.max(
    0,
    conversations.findIndex((conversation) => conversation.chat.guid === selectedGuid),
  );
  const selectedConversation = conversations.find(
    (conversation) => conversation.chat.guid === selectedGuid,
  );
  const selectedChat = selectedConversation
    ? conversationChat(selectedConversation)
    : undefined;
  selectedGuidRef.current = selectedChat?.guid;
  const messages = selectedChat ? threads[selectedChat.guid] ?? [] : [];
  const composer = selectedChat ? drafts.get(selectedChat.guid) ?? blankDraft : blankDraft;
  const draft = composer.text;
  const editDraft = (edit: (text: string) => string) => {
    if (!selectedChat) return;
    setDrafts((all) => changeDraft(all, selectedChat.guid, (old) => ({ ...old, text: edit(old.text) })));
  };

  const updateCache = useCallback(
    (update: (current: TuiCache) => TuiCache) => {
      const next = update(cacheRef.current);
      cacheRef.current = next;
      setThreads(next.threads);
      saveQueueRef.current = saveQueueRef.current
        .catch(() => undefined)
        .then(() => next === cacheRef.current ? saveCache(connection, next) : undefined)
        .catch(() => undefined);
    },
    [connection],
  );

  const acceptFeed = useCallback(
    (incoming: Message[], source: "live" | "refresh" | "delta" = "live") => {
      const replace = source === "refresh";
      if (!incoming.length && (!replace || !feedRef.current.length)) return;
      const next = replace
        ? [...incoming]
            .sort((a, b) => (b.dateCreated ?? 0) - (a.dateCreated ?? 0))
            .slice(0, 750)
        : mergeFeed(feedRef.current, incoming);
      feedRef.current = next;
      setConversations(deriveConversations(next));
      const activeGuid = selectedGuidRef.current;
      const byChat = new Map<string, Message[]>();
      for (const message of incoming) {
        for (const chat of message.chats ?? []) {
          const group = byChat.get(chat.guid) ?? [];
          group.push(message);
          byChat.set(chat.guid, group);
        }
      }

      updateCache((cache) => {
        const threads = { ...cache.threads };
        for (const [guid, chatMessages] of byChat) {
          if (threads[guid] || guid === activeGuid) {
            threads[guid] = mergeThread(threads[guid] ?? [], chatMessages);
          }
        }
        const cursor = source !== "live"
          ? advanceWindow(replace ? { kind: "none" } : cache.cursor, incoming)
          : cache.cursor;
        return { ...cache, cursor, feed: next, threads };
      });
    },
    [updateCache],
  );

  const loadConversations = useCallback(async (forceFull = false) => {
    if (refreshingRef.current) {
      refreshQueuedRef.current = true;
      forceRefreshQueuedRef.current ||= forceFull;
      return;
    }
    refreshingRef.current = true;
    try {
      let nextForceFull = forceFull;
      do {
        refreshQueuedRef.current = false;
        forceRefreshQueuedRef.current = false;
        const cursor = cacheRef.current.cursor;
        const replace = nextForceFull || cursor.kind === "none";
        const incoming = replace
          ? await queryRecentMessages(connection, { limit: 750 })
          : await queryMessageDelta(connection, cursor);
        acceptFeed(incoming, replace ? "refresh" : "delta");
        setStatus(
          incoming.length > 0 ? `synced · ${incoming.length} new` : "up to date",
        );
        nextForceFull = forceRefreshQueuedRef.current;
      } while (refreshQueuedRef.current);
    } catch (error) {
      setStatus(
        feedRef.current.length > 0
          ? "cached · refresh failed"
          : error instanceof Error
            ? error.message
            : "refresh failed",
      );
    } finally {
      setBusy(false);
      refreshingRef.current = false;
    }
  }, [acceptFeed, connection]);

  const loadThread = useCallback(
    async (guid: string) => {
      try {
        const snapshot = new Map(
          cacheRef.current.threads[guid]?.map((message) => [message.guid, message]),
        );
        const next = await getChatMessages(connection, guid, { limit: 100 });
        updateCache((cache) => {
          // Fresh fields replace cached values, except for socket changes
          // that arrived while this particular request was in flight.
          const current = cache.threads[guid] ?? [];
          const changed = current.filter((m) => snapshot.get(m.guid) !== m);
          const refreshed = mergeThread(mergeThread(current, next), changed);
          const retained = Object.fromEntries(
            Object.entries(cache.threads)
              .filter(([key]) => key !== guid)
              .slice(-29),
          );
          return {
            ...cache,
            threads: {
              ...retained,
              [guid]: refreshed,
            },
          };
        });
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "thread failed");
      }
    },
    [connection, updateCache],
  );

  useEffect(() => {
    void loadConversations();
    if (
      startingCache.contacts.length === 0 ||
      Date.now() - startingCache.contactsUpdatedAt > CONTACT_CACHE_TTL
    ) {
      void getContacts(connection)
        .then((items) => {
          setContacts(buildContactIndex(items));
          updateCache((cache) => ({
            ...cache,
            contacts: items,
            contactsUpdatedAt: Date.now(),
          }));
        })
        .catch(() => undefined);
    }
    void getServerInfo(connection)
      .then((info) => setPrivateApi(Boolean(info.private_api && info.helper_connected)))
      .catch(() => undefined);
  }, [connection, loadConversations, updateCache]);

  useEffect(() => {
    const timer = setInterval(() => void loadConversations(), 10_000);
    return () => clearInterval(timer);
  }, [loadConversations]);

  useEffect(() => {
    if (conversations.length === 0) {
      if (selectedGuid) setSelectedGuid(undefined);
      return;
    }
    if (!selectedGuid || !conversations.some(({ chat }) => chat.guid === selectedGuid)) {
      setSelectedGuid(conversations[0].chat.guid);
    }
  }, [conversations, selectedGuid]);

  useEffect(() => {
    if (selectedChat) {
      setMessageOffset(0);
      void loadThread(selectedChat.guid);
    }
  }, [loadThread, selectedChat?.guid]);

  useEffect(() => {
    const socket = connectSocket(connection, {
      onConnectionChange: (isConnected) => {
        setConnected(isConnected);
        if (isConnected) void loadConversations();
      },
      onNewMessage: (message) => {
        if (message.chats?.length) acceptFeed([message]);
        else void loadConversations();
      },
      onUpdatedMessage: (message) => {
        if (message.chats?.length) acceptFeed([message]);
        else {
          const known = feedRef.current.find((m) => m.guid === message.guid);
          if (known?.chats?.length) acceptFeed([{ ...known, ...message, chats: known.chats }]);
          else if (selectedGuidRef.current) void loadThread(selectedGuidRef.current);
        }
      },
      onChatsChanged: () => void loadConversations(true),
    });
    return () => {
      socket.disconnect();
    };
  }, [acceptFeed, connection, loadConversations, loadThread]);

  const send = useCallback(async () => {
    const body = draft.trim();
    if (!body || !selectedChat) return;
    const guid = selectedChat.guid;
    setDrafts((all) => changeDraft(all, guid, (old) => ({ ...old, text: "" })));
    setStatus("sending…");
    try {
      const sent = await sendText(connection, {
        chatGuid: selectedChat.guid,
        message: body,
        method: resolveSendMethod({}, privateApi),
      });
      acceptFeed([{ ...sent, chats: [selectedChat] }]);
      await loadThread(selectedChat.guid);
      void loadConversations();
      setStatus("sent");
    } catch (error) {
      setDrafts((all) => changeDraft(all, guid, (old) => restoreFailed(old, body)));
      setStatus(error instanceof Error ? error.message : "send failed");
    }
  }, [acceptFeed, connection, draft, loadConversations, loadThread, privateApi, selectedChat]);

  const rows = process.stdout.rows ?? 30;
  const bodyHeight = Math.max(8, rows - 6);
  const messagePageSize = Math.max(1, Math.floor((bodyHeight - 3) / 3));
  const composing = focusedPane === "composer";

  useEffect(() => {
    setMessageOffset((offset) =>
      Math.min(offset, Math.max(0, messages.length - messagePageSize)),
    );
  }, [messagePageSize, messages.length]);

  useInput((input, key) => {
    if (isMouseInput(input)) return;
    if (key.ctrl && input === "c") return exit();

    if (composing) {
      if (key.escape) return setFocusedPane("messages");
      if (key.return) return void send();
      if (key.ctrl && input === "r" && selectedChat) {
        return setDrafts((all) => changeDraft(all, selectedChat.guid, cycleFailed));
      }
      if (key.backspace || key.delete) {
        return editDraft((value) => Array.from(value).slice(0, -1).join(""));
      }
      if (!key.ctrl && !key.meta && input && !/\p{C}/u.test(input)) {
        editDraft((value) => value + input);
      }
      return;
    }

    if (input === "q") return exit();
    if (input === "r") return void loadConversations(true);
    if (key.leftArrow || input === "h") {
      return setFocusedPane("conversations");
    }
    if ((key.rightArrow || input === "l") && selectedChat) {
      return setFocusedPane("messages");
    }
    if (key.tab && selectedChat) {
      return setFocusedPane((pane) =>
        pane === "conversations" ? "messages" : "conversations",
      );
    }

    if (focusedPane === "conversations") {
      if (key.downArrow || input === "j") {
        const next = Math.min(Math.max(0, conversations.length - 1), selected + 1);
        return setSelectedGuid(conversations[next]?.chat.guid);
      }
      if (key.upArrow || input === "k") {
        const next = Math.max(0, selected - 1);
        return setSelectedGuid(conversations[next]?.chat.guid);
      }
    } else if (focusedPane === "messages") {
      if (key.upArrow || input === "k") {
        return setMessageOffset((offset) =>
          Math.min(Math.max(0, messages.length - messagePageSize), offset + 1),
        );
      }
      if (key.downArrow || input === "j") {
        return setMessageOffset((offset) => Math.max(0, offset - 1));
      }
    }

    if ((key.return || input === "i") && selectedChat) {
      setFocusedPane("composer");
    }
  });

  const columns = process.stdout.columns ?? 100;
  const sidebarWidth = Math.max(28, Math.min(46, Math.floor(columns * 0.34)));
  const visibleChats = Math.max(1, Math.floor((bodyHeight - 3) / 2));
  const chatStart = Math.max(
    0,
    Math.min(selected - Math.floor(visibleChats / 2), conversations.length - visibleChats),
  );
  const visibleMessages = useMemo(
    () => {
      const end = Math.max(0, messages.length - messageOffset);
      return messages.slice(Math.max(0, end - messagePageSize), end);
    },
    [messageOffset, messagePageSize, messages],
  );
  const service = selectedChat ? chatService(selectedChat) : null;
  const accent = service === "SMS" ? GREEN : BLUE;

  useMouse(({ action, column, row }) => {
    const inBody = row >= 2 && row <= bodyHeight + 1;
    const inSidebar = inBody && column <= sidebarWidth;
    const inMessages = inBody && column > sidebarWidth;

    if (action === "left") {
      if (inSidebar) {
        setFocusedPane("conversations");
        // Header is row 3; each item then occupies a blank row and a name row.
        const clicked = chatStart + Math.floor((row - 5) / 2);
        if (row >= 5 && clicked >= chatStart && clicked < chatStart + visibleChats) {
          const conversation = conversations[clicked];
          if (conversation) setSelectedGuid(conversation.chat.guid);
        }
      } else if (inMessages && selectedChat) {
        setFocusedPane("messages");
      } else if (row > bodyHeight + 1 && selectedChat) {
        setFocusedPane("composer");
      }
      return;
    }

    if (inSidebar) {
      setFocusedPane("conversations");
      const direction = action === "wheel-up" ? -1 : 1;
      const next = Math.max(
        0,
        Math.min(conversations.length - 1, selected + direction),
      );
      setSelectedGuid(conversations[next]?.chat.guid);
    } else if (inMessages) {
      setFocusedPane("messages");
      const direction = action === "wheel-up" ? 1 : -1;
      setMessageOffset((offset) =>
        Math.max(
          0,
          Math.min(messages.length - messagePageSize, offset + direction),
        ),
      );
    }
  });

  return (
    <Box flexDirection="column" height={rows}>
      <Box paddingX={1} justifyContent="space-between">
        <Text bold color="#82fb9c">BUBBLES</Text>
        <Text color={connected ? GREEN : "yellow"}>
          {clip(`${connected ? "● live" : "○ offline"} · ${status}`, Math.max(10, columns - 12))}
        </Text>
      </Box>

      <Box height={bodyHeight}>
        <Box
          width={sidebarWidth}
          flexShrink={0}
          flexDirection="column"
          borderStyle="single"
          borderColor={focusedPane === "conversations" ? "cyan" : MUTED}
          paddingX={1}
        >
          <Text bold>conversations {busy ? "…" : `(${conversations.length})`}</Text>
          {conversations.slice(chatStart, chatStart + visibleChats).map((item) => {
            const chat = conversationChat(item);
            const active = chat.guid === selectedGuid;
            const label = chatTitle(chat, resolveName);
            return (
              <Box key={chat.guid} marginTop={1}>
                <Text bold={active} color={active ? accent : undefined}>
                  {active ? "› " : "  "}{clip(label, sidebarWidth - 6)}
                </Text>
              </Box>
            );
          })}
        </Box>

        <Box
          flexGrow={1}
          flexDirection="column"
          borderStyle="single"
          borderColor={focusedPane === "messages" ? accent : MUTED}
          paddingX={1}
        >
          <Box justifyContent="space-between">
            <Text bold color={accent}>{selectedChat ? chatTitle(selectedChat, resolveName) : "No conversation"}</Text>
            <Text color={accent}>{service ?? ""}</Text>
          </Box>
          <Box
            flexDirection="column"
            flexGrow={1}
            justifyContent="flex-end"
            rowGap={1}
          >
            {visibleMessages.map((message) => {
              const outgoing = message.isFromMe;
              const messageAccent = messageService(message) === "SMS" ? GREEN : BLUE;
              const sender = outgoing
                ? "YOU"
                : message.handle
                  ? resolveName(message.handle.address) ?? message.handle.formattedAddress ?? message.handle.address
                  : "them";
              const senderKey = outgoing ? "you" : message.handle?.address ?? sender;
              const senderColor = outgoing ? messageAccent : colorForName(senderKey);
              const time = formatTime(message.dateCreated);
              return (
                <Box
                  key={message.guid}
                  justifyContent={outgoing ? "flex-end" : "flex-start"}
                  flexShrink={0}
                >
                  <Box width="85%" flexDirection="column">
                    <Box justifyContent={outgoing ? "flex-end" : "flex-start"}>
                      {outgoing ? (
                        <>
                          <Text color={MUTED}>{time} </Text>
                          <Text bold color={senderColor}>{sender} ●</Text>
                        </>
                      ) : (
                        <>
                          <Text bold color={senderColor}>● {sender}</Text>
                          <Text color={MUTED}> {time}</Text>
                        </>
                      )}
                    </Box>
                    <Box justifyContent={outgoing ? "flex-end" : "flex-start"}>
                      {outgoing ? (
                        <>
                          <Text>{displayText(message)}</Text>
                          <Text color={senderColor}> │</Text>
                        </>
                      ) : (
                        <>
                          <Text color={senderColor}>│ </Text>
                          <Text>{displayText(message)}</Text>
                        </>
                      )}
                    </Box>
                  </Box>
                </Box>
              );
            })}
          </Box>
        </Box>
      </Box>

      <Box borderStyle="single" borderColor={composing ? accent : MUTED} paddingX={1}>
        <Text color={accent}>{composing ? `${service ?? "message"}> ` : "press enter to compose › "}</Text>
        <Text>{draft}</Text>
        {composing && <Text inverse> </Text>}
      </Box>
      <Text color={composer.failed.length ? "yellow" : MUTED}>
        {composer.failed.length
          ? " Unsent drafts · Ctrl+R in composer to switch drafts"
          : " tab/←→/hl switch · ↑↓/jk navigate · enter/i compose · r refresh · q quit"}
      </Text>
    </Box>
  );
}
