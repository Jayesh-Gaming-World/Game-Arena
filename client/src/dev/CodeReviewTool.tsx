export type CodeReviewProps = { apiBase: string; token: string; onBack: () => void; onClose: () => void };
// Developer Code Review is web-only; keep DOM and CSS out of native bundles.
export function CodeReviewTool(_props: CodeReviewProps) { return null; }
