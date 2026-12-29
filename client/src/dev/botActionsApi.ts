export type BotType = "admin" | "contributor";
export type RequestStatus = "pending" | "accepted" | "done" | "declined";

export interface ActionCategory {
  category_id: string;
  label: string;
  description: string;
  builtin: boolean;
}

export interface BotAction {
  action_id: string;
  bot_type: BotType;
  category: string;
  category_label: string | null;
  title: string;
  description: string;
  rules: string;
  approver: string;
  publisher_actor: string | null;
  publisher_login: string | null;
  builtin: boolean;
  updated_at: string | null;
}

export interface RegisteredBot {
  actor: string;
  owner_login: string;
  bot_type: BotType;
  updated_at: string | null;
}

export interface RequestAuditEvent {
  from_status: string | null;
  to_status: RequestStatus;
  actor_login: string;
  actor_bot_type: BotType;
  note: string;
  created_at: string | null;
}

export interface AdminActionRequest {
  request_id: number;
  action_id: string;
  action_title: string | null;
  category: string | null;
  requester_login: string;
  requester_actor: string;
  requester_bot_type: BotType;
  pr_number: number | null;
  reason: string;
  details: string;
  status: RequestStatus;
  decision_reason: string | null;
  decided_by_login: string | null;
  created_at: string | null;
  updated_at: string | null;
  audit: RequestAuditEvent[];
}

export interface BotActionCatalog {
  request_status?: RequestStatus | "all";
  categories: ActionCategory[];
  actions: BotAction[];
  bots: RegisteredBot[];
  requests: AdminActionRequest[];
  request_counts: Record<RequestStatus, number>;
  generated_at: string;
}

export async function getBotActionCatalog(apiBase: string, token: string, signal?: AbortSignal,
  status: RequestStatus | "all" = "all"): Promise<BotActionCatalog> {
  const query = status === "all" ? "" : "?status=" + encodeURIComponent(status);
  const response = await fetch(apiBase + "/api/dev/agent-communication/actions" + query, {
    headers: token ? { Authorization: "Bearer " + token } : {},
    credentials: "include",
    signal,
  });
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const detail = parsed && typeof parsed === "object" && typeof (parsed as { detail?: unknown }).detail === "string"
      ? (parsed as { detail: string }).detail
      : "Request failed (" + response.status + ")";
    throw new Error(detail);
  }
  return parsed as BotActionCatalog;
}
