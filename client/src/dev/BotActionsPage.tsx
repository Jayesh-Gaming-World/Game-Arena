export type BotActionsPageProps = {
  apiBase: string;
  token: string;
  onBack: () => void;
  onClose: () => void;
};

// The bot action catalog is a web page (BotActionsPage.web.tsx). The Developer button is only shown on web.
export function BotActionsPage(_props: BotActionsPageProps) {
  return null;
}
