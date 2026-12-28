export type AgentCommunicationProps = { apiBase: string; token: string; onBack: () => void; onClose: () => void };
// Native builds do not load the Developer web dashboard.
export function AgentCommunicationTool(_props: AgentCommunicationProps) { return null; }
