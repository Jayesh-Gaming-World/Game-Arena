export type AcEconomyPageProps = {
  apiBase: string;
  token: string;
  onBack: () => void;
  onClose: () => void;
  /** Open the Arena Boost sliders, for one game when a row asked for it. */
  onEditPrices: (game?: string) => void;
};

// The AC Economy workspace is a web page (AcEconomyPage.web.tsx). The Developer button is only shown on web.
export function AcEconomyPage(_props: AcEconomyPageProps) {
  return null;
}
