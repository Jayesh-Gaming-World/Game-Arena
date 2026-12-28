import type { AgentSkillsetResponse, CapabilityStatus, SkillInput } from "./agentSkillsetModel";

function authHeaders(token: string): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = "Bearer " + token;
  return headers;
}

async function readJson(response: Response): Promise<AgentSkillsetResponse> {
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    const detail =
      parsed && typeof parsed === "object" && "detail" in parsed && typeof (parsed as { detail?: unknown }).detail === "string"
        ? (parsed as { detail: string }).detail
        : "Request failed (" + response.status + ")";
    throw new Error(detail);
  }
  return parsed as AgentSkillsetResponse;
}

const BASE = "/api/dev/agent-skillset";

export async function getAgentSkillset(apiBase: string, token: string, signal?: AbortSignal): Promise<AgentSkillsetResponse> {
  return readJson(await fetch(apiBase + BASE, { headers: authHeaders(token), credentials: "include", signal }));
}

export async function createSkill(apiBase: string, token: string, skill: SkillInput): Promise<AgentSkillsetResponse> {
  return readJson(await fetch(apiBase + BASE + "/skills", {
    method: "POST", headers: authHeaders(token), credentials: "include", body: JSON.stringify(skill),
  }));
}

export async function updateSkill(
  apiBase: string, token: string, skillId: string, changes: Partial<Omit<SkillInput, "id">>,
): Promise<AgentSkillsetResponse> {
  return readJson(await fetch(apiBase + BASE + "/skills/" + encodeURIComponent(skillId), {
    method: "PATCH", headers: authHeaders(token), credentials: "include", body: JSON.stringify(changes),
  }));
}

export async function deleteSkill(apiBase: string, token: string, skillId: string): Promise<AgentSkillsetResponse> {
  return readJson(await fetch(apiBase + BASE + "/skills/" + encodeURIComponent(skillId), {
    method: "DELETE", headers: authHeaders(token), credentials: "include",
  }));
}

export async function setAssignment(
  apiBase: string, token: string, botKey: string, skillId: string, enabled: boolean,
): Promise<AgentSkillsetResponse> {
  return readJson(await fetch(apiBase + BASE + "/assignments", {
    method: "PUT", headers: authHeaders(token), credentials: "include",
    body: JSON.stringify({ bot_key: botKey, skill_id: skillId, enabled }),
  }));
}

export async function setCapability(
  apiBase: string, token: string, botKey: string, capabilityKey: string, status: CapabilityStatus,
): Promise<AgentSkillsetResponse> {
  return readJson(await fetch(apiBase + BASE + "/capabilities", {
    method: "PUT", headers: authHeaders(token), credentials: "include",
    body: JSON.stringify({ bot_key: botKey, capability_key: capabilityKey, status }),
  }));
}
