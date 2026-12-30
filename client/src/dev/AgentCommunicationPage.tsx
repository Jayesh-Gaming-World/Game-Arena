export type AgentCommunicationPageProps = {
  apiBase: string;
  token: string;
  onBack: () => void;
  onGitWorkflow: () => void;
  onClose: () => void;
};

// The Agent Communication workspace is a web page (AgentCommunicationPage.web.tsx).
// The Developer button is only shown on web.
export function AgentCommunicationPage(_props: AgentCommunicationPageProps) {
  return null;
}
