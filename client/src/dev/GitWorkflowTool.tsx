export type GitWorkflowToolProps = {
  apiBase: string;
  token: string;
  dashboard?: boolean;
  onBack: () => void;
  onFeedbacks: () => void;
  onClose: () => void;
};

// Git Workflow is a web-only Developer tool. Keep DOM/CSS out of native builds.
export function GitWorkflowTool(_props: GitWorkflowToolProps) {
  return null;
}
