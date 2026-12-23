import { del, get, set, update } from "idb-keyval";
import type { PersistedClient, Persister } from "@tanstack/react-query-persist-client";

const CACHE_KEY = "bubbles-query-cache";
export const CACHE_BUSTER = "v2";
export const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface SessionCache {
  id: string;
  client?: PersistedClient;
}

// Replace the previous account in one transaction, including any legacy
// unscoped cache. The ID is random per sign-in and contains no credentials.
export async function changeSession(id: string | null) {
  try {
    if (id) await set(CACHE_KEY, { id });
    else await del(CACHE_KEY);
  } catch {
    // Private browsing may disable storage. A different ID can never restore it.
  }
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel("bubbles-session");
    channel.postMessage(id);
    channel.close();
  }
}

// Compare and write inside the same IndexedDB transaction so that late
// persistence from another tab cannot undo logout or replace a new account.
export function createIdbPersister(id: string): Persister {
  const write = (client?: PersistedClient) =>
    update<SessionCache | undefined>(CACHE_KEY, (current) =>
      current?.id === id ? { id, client } : current,
    ).catch(() => undefined);
  return {
    persistClient: write,
    restoreClient: async () => {
      const current = await get<SessionCache>(CACHE_KEY).catch(() => undefined);
      return current?.id === id ? current.client : undefined;
    },
    removeClient: () => write(),
  };
}
