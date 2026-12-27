import type { GameStatus } from "../gameAvailability";

export type GameManagementPageProps = {
  apiBase: string;
  token: string;
  onBack: () => void;
  onClose: () => void;
  onGameStatusChange?: (slug: string, status: GameStatus) => void;
};

// Developer tools are available on web.
export function GameManagementPage(_props: GameManagementPageProps) {
  return null;
}
