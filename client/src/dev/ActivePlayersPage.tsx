export type ActivePlayersPageProps = {
  apiBase: string;
  token: string;
  onBack: () => void;
  onClose: () => void;
};

// The Active Players workspace is a web page (ActivePlayersPage.web.tsx). The Developer button is only shown on web.
export function ActivePlayersPage(_props: ActivePlayersPageProps) {
  return null;
}
