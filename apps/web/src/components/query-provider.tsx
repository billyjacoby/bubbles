"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { useEffect, useState, type ReactNode } from "react";
import {
  CACHE_BUSTER,
  CACHE_MAX_AGE_MS,
  createIdbPersister,
} from "@/lib/persister";

export function QueryProvider({ children, cacheId }: { children: ReactNode; cacheId?: string }) {
  // Created lazily per-mount so server-rendered navigations never share a cache
  // between users.
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // Updates arrive by socket while connected, and by delta sync on
            // load, so time-based refetching would only duplicate work.
            staleTime: Infinity,
            // Must outlive the persisted cache: a query garbage-collected from
            // memory is dropped from the next write to IndexedDB too.
            gcTime: 24 * 60 * 60 * 1000,
            refetchOnWindowFocus: false,
            refetchOnReconnect: false,
            retry: 1,
          },
        },
      }),
  );

  const [persister] = useState(() => cacheId ? createIdbPersister(cacheId) : null);
  useEffect(() => {
    const channel = typeof BroadcastChannel === "undefined"
      ? null : new BroadcastChannel("bubbles-session");
    if (channel) channel.onmessage = () => window.location.replace("/");
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", onShow);
    return () => {
      channel?.close();
      window.removeEventListener("pageshow", onShow);
    };
  }, []);

  // Cookies from before session scoping can keep working in memory until
  // the next sign-in, but must never restore unowned data.
  if (!persister) return <QueryClientProvider client={client}>{children}</QueryClientProvider>;

  return (
    // Children render immediately, but queries are held until the cache has
    // been restored — that is what stops a full refetch racing the restore.
    <PersistQueryClientProvider
      client={client}
      persistOptions={{
        persister,
        buster: CACHE_BUSTER,
        maxAge: CACHE_MAX_AGE_MS,
      }}
    >
      {children}
    </PersistQueryClientProvider>
  );
}
