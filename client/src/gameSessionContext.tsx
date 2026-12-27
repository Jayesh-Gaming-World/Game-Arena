import { createContext, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { View } from "react-native";

export type GameSessionMode = "idle" | "solo" | "online";
type GameSessionDetails = { summarize?: () => string; quit?: () => void; runKey?: number };
export type GameSessionStatus = { mode: GameSessionMode } & GameSessionDetails;
type Report = (id: string, status: GameSessionStatus | null) => void;

const GameSessionContext = createContext<{ active: boolean; ownsOnline: boolean; publish: (status: GameSessionStatus | null) => void } | null>(null);

export function useGameSession(mode: GameSessionMode, details?: GameSessionDetails) {
  const publish = useContext(GameSessionContext)?.publish;
  const latest = useRef(details);
  const runKey = details?.runKey;
  latest.current = details;
  useLayoutEffect(() => {
    if (!publish) return;
    publish({
      mode,
      runKey,
      summarize: () => latest.current?.summarize?.() ?? "",
      quit: () => latest.current?.quit?.(),
    });
    return () => publish(null);
  }, [mode, runKey, publish]);
}

export function useGameSessionVisible() {
  return useContext(GameSessionContext)?.active ?? true;
}

// A parked online match still owns its network session. A parked solo game
// ignores any new online room for the same title.
export function useGameSessionOwnsOnline() {
  return useContext(GameSessionContext)?.ownsOnline ?? true;
}

export function GameSessionSlot({ id, active, online, report, children }: {
  id: string; active: boolean; online?: boolean; report: Report; children: ReactNode;
}) {
  const publish = useMemo(() => (status: GameSessionStatus | null) => report(id, status), [id, report]);
  const value = useMemo(() => ({ active, ownsOnline: active || !!online, publish }), [active, online, publish]);
  return (
    <GameSessionContext.Provider value={value}>
      <View style={active ? { flex: 1, minHeight: 0 } : { display: "none" }}>{children}</View>
    </GameSessionContext.Provider>
  );
}
