export type DevSecretsProps = {
  apiBase: string;
  token: string;
  onBack: () => void;
  onClose: () => void;
};

// The editor is only offered on web.
export function DevSecretsPage(_props: DevSecretsProps) {
  return null;
}
