import { useState } from "react";
import { WorkflowDashboard } from "./WorkflowDashboard";
import { CiQueuePage } from "./CiQueuePage";
import { Modal } from "react-native";
import { GitWorkflowPage } from "./GitWorkflowPage";
import type { GitWorkflowToolProps } from "./GitWorkflowTool";
import "./feedbacks.css";

// The existing read-only monitor is now opened directly from Developer.
export function GitWorkflowTool({ dashboard, apiBase, token, onBack, onFeedbacks, onClose }: GitWorkflowToolProps) {
  const [queue, setQueue] = useState(false);
  const backToWorkflow = () => setQueue(false);
  return (
    <Modal visible transparent animationType="fade" onRequestClose={queue ? backToWorkflow : onBack}>
      {dashboard ? <WorkflowDashboard apiBase={apiBase} token={token} onBack={onBack} onClose={onClose} /> :
        queue ? <CiQueuePage apiBase={apiBase} token={token} onBack={backToWorkflow} onClose={onClose} /> :
        <GitWorkflowPage apiBase={apiBase} token={token} onBack={onBack} onFeedbacks={onFeedbacks} onClose={onClose} onCiQueue={() => setQueue(true)} />}
    </Modal>
  );
}
