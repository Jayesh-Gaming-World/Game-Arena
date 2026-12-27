export type ArenaBoostPageProps = {
  apiBase: string;
  token: string;
  onBack: () => void;
  onClose: () => void;
  /** Show only this game's sliders to start with. */
  initialGame?: string;
};

// The Arena Boost workspace is a web page (ArenaBoostPage.web.tsx). The Developer button is only shown on web.
export function ArenaBoostPage(_props: ArenaBoostPageProps) {
  return null;
}
