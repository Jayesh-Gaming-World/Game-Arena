export interface AgentCollaborationPageProps {
  apiBase: string;
  token: string;
  onBack: () => void;
  onOpenManagement?: () => void;
  onClose: () => void;
}

// Only the web Developer menu exposes this workspace.
export function AgentCollaborationPage(_props: AgentCollaborationPageProps) {
  return null;
}
