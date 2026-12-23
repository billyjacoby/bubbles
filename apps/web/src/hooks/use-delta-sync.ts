"use client";

import { useEffect, useRef } from "react";
import { useIsRestoring, useQueryClient } from "@tanstack/react-query";
import { queryMessageDelta } from "@bubbles/shared";
import { applyDelta, type MessagePages } from "@/lib/cache";
import { queryKeys } from "@/lib/query-keys";
import { useConnection } from "@/components/connection-provider";
import { useUiStore } from "@/store/ui-store";
import { useConversationFeed } from "./use-queries";

/** Catch up after restoration, initial load and socket reconnection. */
export function useDeltaSync(): void {
  const conn = useConnection();
  const client = useQueryClient();
  const isRestoring = useIsRestoring();
  const ready = useConversationFeed().isSuccess;
  const socketConnected = useUiStore((s) => s.socketConnected);
  const running = useRef(false);
  const queued = useRef(false);

  useEffect(() => {
    if (isRestoring || !ready) return;
    if (running.current) {
      queued.current = true;
      return;
    }

    const sync = async () => {
      running.current = true;
      useUiStore.getState().setSyncing(true);
      try {
        do {
          queued.current = false;
          const feed = client.getQueryData<MessagePages>(queryKeys.conversations);
          const cursor = feed?.pages[0]?.cursor;
          if (!cursor) return;
          try {
            const messages = await queryMessageDelta(conn, cursor);
            applyDelta(client, messages);
          } catch {
            // A queued reconnect can retry from the unmodified cursor.
          }
        } while (queued.current);
      } finally {
        running.current = false;
        useUiStore.getState().setSyncing(false);
      }
    };
    void sync();
  }, [client, conn, isRestoring, ready, socketConnected]);
}
