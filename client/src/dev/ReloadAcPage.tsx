export type ReloadAcPageProps = {
  apiBase: string;
  token: string;
  /** True only when the signed-in developer's email is whitelisted. The server checks every request again. */
  canReload: boolean;
  onBack: () => void;
  onClose: () => void;
  /** Called after developers add AC to their own account, so the header balance refreshes. */
  onOwnBalanceChange?: () => void;
};

// The Reload AC workspace is a web page (ReloadAcPage.web.tsx). The Developer button is only shown on web.
export function ReloadAcPage(_props: ReloadAcPageProps) {
  return null;
}
