// Server data for the screens, kept fresh by the live stream: messages arrive in place, and bets,
// odds and results refresh the markets, balance and ledger they touch.
import { QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";

import { ApiError, api, type CallerRow, type CircleSummary, type Config, type FxView, type LedgerRow, type MarketCard, type Me, type Member, type Message, type MyRecord } from "./api";
import { LiveStream, type LiveEvent } from "./sse";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
      refetchOnWindowFocus: true,
    },
  },
});

export const keys = {
  me: ["me"] as const,
  config: ["config"] as const,
  fx: ["fx"] as const,
  balance: ["balance"] as const,
  circles: ["circles"] as const,
  messages: (id: string) => ["messages", id] as const,
  markets: (id: string) => ["circle-markets", id] as const,
  market: (id: string) => ["market", id] as const,
  members: (id: string) => ["members", id] as const,
  ledger: ["ledger"] as const,
  matchday: ["matchday"] as const,
  myBets: ["my-bets"] as const,
  board: (circleId: string | null, period: string) => ["board", circleId, period] as const,
  record: ["record"] as const,
};

/** The signed-in user, or null when signed out (never an error screen for that). */
export function useMe() {
  return useQuery({
    queryKey: keys.me,
    queryFn: async () => {
      try {
        return await api<Me>("/me");
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
  });
}

export const useConfig = () => useQuery({ queryKey: keys.config, queryFn: () => api<Config>("/config"), staleTime: Infinity });
export const useFx = () => useQuery({ queryKey: keys.fx, queryFn: () => api<FxView>("/fx"), staleTime: 5 * 60_000 });
export const useBalance = (enabled = true) =>
  useQuery({ queryKey: keys.balance, queryFn: async () => BigInt((await api<{ balance: string }>("/me/balance")).balance), enabled });
export const useCircles = () => useQuery({ queryKey: keys.circles, queryFn: async () => (await api<{ circles: CircleSummary[] }>("/circles")).circles });
export const useMembers = (id: string) => useQuery({ queryKey: keys.members(id), queryFn: async () => (await api<{ members: Member[] }>(`/circles/${id}/members`)).members });
export const useCircleMarkets = (id: string) =>
  useQuery({ queryKey: keys.markets(id), queryFn: async () => (await api<{ markets: MarketCard[] }>(`/circles/${id}/markets`)).markets });
export const useLedger = () => useQuery({ queryKey: keys.ledger, queryFn: async () => (await api<{ rows: LedgerRow[] }>("/ledger")).rows });

export const useMatchday = () => useQuery({ queryKey: keys.matchday, queryFn: async () => (await api<{ markets: MarketCard[] }>("/matchday")).markets });
export const useMyBets = () => useQuery({ queryKey: keys.myBets, queryFn: async () => (await api<{ markets: MarketCard[] }>("/me/bets")).markets });
/** A circle's table, or the public one (Matchday markets only) for null. */
export const useBoard = (circleId: string | null, period: "week" | "all", enabled = true) =>
  useQuery({
    queryKey: keys.board(circleId, period),
    queryFn: async () => (await api<{ rows: CallerRow[] }>(`/leaderboard?period=${period}${circleId ? `&circleId=${circleId}` : ""}`)).rows,
    enabled,
  });
export const useRecord = () => useQuery({ queryKey: keys.record, queryFn: () => api<MyRecord>("/me/record") });

/** Oldest first, for the chat. */
export const useMessages = (id: string) =>
  useQuery({ queryKey: keys.messages(id), queryFn: async () => (await api<{ messages: Message[] }>(`/circles/${id}/messages?limit=50`)).messages.reverse() });

// ---------- live stream ----------

const LiveContext = createContext<(channels: string[]) => void>(() => {});

/** Which channels the current screen needs ("global" is always on). */
export function useLiveChannels(channels: string[]) {
  const set = useContext(LiveContext);
  const key = channels.join(",");
  useEffect(() => set(channels), [key]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function LiveProvider({ children, enabled }: { children: ReactNode; enabled: boolean }) {
  const qc = useQueryClient();
  const live = useRef<LiveStream | undefined>(undefined);
  const extra = useRef<string[]>([]);

  const onEvent = (e: LiveEvent) => {
    const circleId = e.channel.startsWith("circle:") ? e.channel.slice(7) : undefined;
    if (e.type === "snapshot" && circleId) {
      qc.setQueryData(keys.messages(circleId), (e.data as { messages: Message[] }).messages);
      return;
    }
    if (e.type === "message" && circleId) {
      const m = e.data as Message;
      qc.setQueryData<Message[]>(keys.messages(circleId), (old) => (old && !old.some((x) => x.id === m.id) ? [...old, m] : old));
      qc.invalidateQueries({ queryKey: keys.circles });
      if (m.marketId) qc.invalidateQueries({ queryKey: keys.markets(circleId) });
      return;
    }
    if (e.type === "fx") {
      qc.setQueryData(keys.fx, e.data);
      return;
    }
    if (["market", "bet", "odds", "resolved"].includes(e.type)) {
      if (circleId) qc.invalidateQueries({ queryKey: keys.markets(circleId) });
      qc.invalidateQueries({ queryKey: ["market"] });
      qc.invalidateQueries({ queryKey: keys.matchday });
      qc.invalidateQueries({ queryKey: keys.myBets });
      if (e.type === "resolved") {
        qc.invalidateQueries({ queryKey: ["board"] });
        qc.invalidateQueries({ queryKey: keys.record });
      }
      qc.invalidateQueries({ queryKey: keys.circles });
      if (e.type !== "odds") {
        qc.invalidateQueries({ queryKey: keys.balance });
        qc.invalidateQueries({ queryKey: keys.ledger });
        qc.invalidateQueries({ queryKey: keys.me });
      }
    }
  };

  const setChannels = useMemo(
    () => (channels: string[]) => {
      extra.current = channels;
      live.current?.setChannels(["global", ...channels]);
    },
    [],
  );

  useEffect(() => {
    if (!enabled) return;
    live.current = new LiveStream({ onEvent });
    live.current.setChannels(["global", ...extra.current]);
    return () => live.current?.close();
  }, [enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  return <LiveContext.Provider value={setChannels}>{children}</LiveContext.Provider>;
}
