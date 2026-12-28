export type FeedbacksPageProps = {
  apiBase: string;
  token: string;
  onBack: () => void;
  onGitWorkflow: () => void;
  onClose: () => void;
};

// The Feedbacks workspace is a web page (FeedbacksPage.web.tsx). The Developer button is only shown on web.
export function FeedbacksPage(_props: FeedbacksPageProps) {
  return null;
}
