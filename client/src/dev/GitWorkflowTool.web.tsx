import { Modal } from "react-native";
import { GitWorkflowPage } from "./GitWorkflowPage";
import type { GitWorkflowToolProps } from "./GitWorkflowTool";
import "./feedbacks.css";

// The existing read-only monitor is now opened directly from Developer.
export function GitWorkflowTool({ apiBase, token, onBack, onFeedbacks, onClose }: GitWorkflowToolProps) {
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onBack}>
      <GitWorkflowPage apiBase={apiBase} token={token} onBack={onBack} onFeedbacks={onFeedbacks} onClose={onClose} />
    </Modal>
  );
}
