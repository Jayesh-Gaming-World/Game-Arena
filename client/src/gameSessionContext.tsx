import { createContext, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { View } from "react-native";

export type GameSessionMode = "idle" | "solo" | "online";
type GameSessionDetails = { summarize?: () => string; quit?: () => void };
export type GameSessionStatus = { mode: GameSessionMode } & GameSessionDetails;
type Report = (id: string, status: GameSessionStatus | null) => void;

const GameSessionContext = createContext<{ active: boolean; publish: (status: GameSessionStatus | null) => void } | null>(null);

export function useGameSession(mode: GameSessionMode, details?: GameSessionDetails) {
  const publish = useContext(GameSessionContext)?.publish;
  const latest = useRef(details);
  latest.current = details;
  useLayoutEffect(() => {
    if (!publish) return;
    publish({
      mode,
      summarize: () => latest.current?.summarize?.() ?? "",
      quit: () => latest.current?.quit?.(),
    });
    return () => publish(null);
  }, [mode, publish]);
}

export function useGameSessionVisible() {
  return useContext(GameSessionContext)?.active ?? true;
}

export function GameSessionSlot({ id, active, report, children }: {
  id: string; active: boolean; report: Report; children: ReactNode;
}) {
  const publish = useMemo(() => (status: GameSessionStatus | null) => report(id, status), [id, report]);
  const value = useMemo(() => ({ active, publish }), [active, publish]);
  return (
    <GameSessionContext.Provider value={value}>
      <View style={active ? { flex: 1, minHeight: 0 } : { display: "none" }}>{children}</View>
    </GameSessionContext.Provider>
  );
}
