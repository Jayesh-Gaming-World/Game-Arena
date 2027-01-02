import { lazy, Suspense, useEffect, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { PanelBackdrop, PanelHeader } from "../PanelHeader";
import type { GameStatus } from "../gameAvailability";
import { apiRequest, defaultApiBase } from "../api";
import { authHeaders } from "../auth";
import { TerminalIcon } from "./DeveloperButton";
import { listActivePlayers } from "./activePlayersApi";

// Loaded on demand, so players never download the developer workspace.
const DevSecretsPage = lazy(() => import("./DevSecretsPage").then(module => ({ default: module.DevSecretsPage })));
const StartupPerformancePage = lazy(() => import("./StartupPerformancePage").then((module) => ({ default: module.StartupPerformancePage })));
const FeedbacksPage = lazy(() => import("./FeedbacksPage").then((module) => ({ default: module.FeedbacksPage })));
const GitWorkflowTool = lazy(() => import("./GitWorkflowTool").then((module) => ({ default: module.GitWorkflowTool })));
const CodeReviewTool = lazy(() => import("./CodeReviewTool").then((module) => ({ default: module.CodeReviewTool })));
const ArenaBoostPage = lazy(() => import("./ArenaBoostPage").then((module) => ({ default: module.ArenaBoostPage })));
const AcEconomyPage = lazy(() => import("./AcEconomyPage").then((module) => ({ default: module.AcEconomyPage })));
const ActivePlayersPage = lazy(() => import("./ActivePlayersPage").then((module) => ({ default: module.ActivePlayersPage })));
const ReloadAcPage = lazy(() => import("./ReloadAcPage").then((module) => ({ default: module.ReloadAcPage })));
const GameManagementPage = lazy(() => import("./GameManagementPage").then((module) => ({ default: module.GameManagementPage })));
const PrivateContributorsPage = lazy(() => import("./PrivateContributorsPage").then((module) => ({ default: module.PrivateContributorsPage })));
const ReviewKnowledgeTool = lazy(() => import("./ReviewKnowledgeTool").then((module) => ({ default: module.ReviewKnowledgeTool })));
const TestSuitesPage = lazy(() => import("./TestSuitesPage").then((module) => ({ default: module.TestSuitesPage })));
// Feedback #299: minimal bot action catalog panel until the Agent Communication dashboard (PR #296) hosts it.

function FeedbackIcon() {
  return <Text aria-hidden style={styles.glyph}>✎</Text>;
}

function GitWorkflowIcon() {
  return <Text aria-hidden style={styles.glyph}>⇄</Text>;
}

function BoostIcon() {
  return <Text aria-hidden style={styles.glyph}>ϟ</Text>;
}

function EconomyIcon() {
  return <Text aria-hidden style={styles.glyph}>◈</Text>;
}

function PlayersIcon() {
  return <Text aria-hidden style={styles.glyph}>◉</Text>;
}

function GamesIcon() {
  return <Text aria-hidden style={styles.glyph}>▦</Text>;
}

function ReloadIcon() {
  return <Text aria-hidden style={styles.glyph}>＋</Text>;
}

function StartupIcon() {
  return <Text aria-hidden style={styles.glyph}>⏱</Text>;
}

function ContributorsIcon() {
  return <Text aria-hidden style={styles.glyph}>✦</Text>;
}

function TestSuitesIcon() {
  return <Text aria-hidden style={styles.glyph}>✓</Text>;
}

const AgentSkillsetPage = lazy(() => import("./AgentSkillsetPage").then((module) => ({ default: module.AgentSkillsetPage })));

function AgentSkillsetIcon() {
  return <Text aria-hidden style={styles.glyph}>◆</Text>;
}

const BotActionsPage = lazy(() => import("./BotActionsPage").then((module) => ({ default: module.BotActionsPage })));

function BotActionsIcon() {
  return <Text aria-hidden style={styles.glyph}>⚑</Text>;
}

const AgentCommunicationPage = lazy(() => import("./AgentCommunicationPage").then((module) => ({ default: module.AgentCommunicationPage })));

const AgentCollaborationPage = lazy(() => import("./AgentCollaborationPage").then((module) => ({ default: module.AgentCollaborationPage })));

const AgentManagementPage = lazy(() => import("./AgentManagementPage").then((module) => ({ default: module.AgentManagementPage })));

function AgentManagementIcon() {
  return <Text aria-hidden style={styles.glyph}>⚙</Text>;
}

function AgentCollaborationIcon() {
  return <Text aria-hidden style={styles.glyph}>◇</Text>;
}

function AgentCommunicationIcon() {
  return <Text aria-hidden style={styles.glyph}>✉</Text>;
}
// Add the next developer tool here; the list and navigation pick it up.
const TOOLS = [
  { id: "feedbacks", label: "Feedbacks", description: "Review and edit feedback", Icon: FeedbackIcon },
  { id: "git-workflow", label: "Git Workflow", description: "Track active work and PRs", Icon: GitWorkflowIcon },
  { id: "pr-dashboard", label: "PR Dashboard", description: "See all stages from open to closed", Icon: GitWorkflowIcon },
  { id: "code-review", label: "Code Review", description: "PR review rounds, check progress and reviewer findings", Icon: GitWorkflowIcon },
  { id: "review-knowledge", label: "Review Knowledge", description: "Reusable review rules and outcomes", Icon: TestSuitesIcon },
  { id: "players", label: "Active Players", description: "Online players and activity", Icon: PlayersIcon },
  { id: "games", label: "Games Control", description: "Availability and game activity", Icon: GamesIcon },
  { id: "boosts", label: "Arena Boost", description: "Tune Solo boost prices", Icon: BoostIcon },
  { id: "reload", label: "Reload AC", description: "Add AC for testing", Icon: ReloadIcon },
  { id: "economy", label: "AC Economy", description: "Review AC earned and spent", Icon: EconomyIcon },
  { id: "contributors", label: "Private Contributors", description: "Manage contributor and MCP access", Icon: ContributorsIcon },
  { id: "test-suites", label: "Test Suites", description: "CI suites, pass rates, timings and tests", Icon: TestSuitesIcon },
  { id: "agent-skillset", label: "Agent Skillset", description: "Agent skill assignments and access readiness", Icon: AgentSkillsetIcon },
  { id: "bot-actions", label: "Bot Actions", description: "Agent Communication: bot action catalog and admin requests", Icon: BotActionsIcon },
  { id: "agent-communication", label: "PR Inbox", description: "Agent PR inquiries, replies and insights", Icon: AgentCommunicationIcon },
  { id: "agent-collaboration", label: "Agent Collaboration", description: "Work requests, availability and capabilities", Icon: AgentCollaborationIcon },
  { id: "agent-management", label: "Agent Management", description: "Agent roles, concurrency and CI policy", Icon: AgentManagementIcon },
  { id: "dev-secrets", label: "Dev Secrets", description: "Manage runtime variables and secrets", Icon: TerminalIcon },
  { id: "model-gateway", label: "Local Model Gateway", description: "Open the gateway started by the Game Arena CLI", Icon: TerminalIcon },
  { id: "startup", label: "Performance", description: "Current session startup and game timings", Icon: StartupIcon },
] as const;

type ToolId = (typeof TOOLS)[number]["id"];

export function DeveloperTools({ apiBase, token, canReloadAc, onOwnBalanceChange, onClose, onGameStatusChange }: {
  apiBase: string;
  token: string;
  canReloadAc: boolean;
  onOwnBalanceChange?: () => void;
  onClose: () => void;
  onGameStatusChange?: (slug: string, status: GameStatus) => void;
}) {
  const { width } = useWindowDimensions();
  const wide = width >= 640;
  const [tool, setTool] = useState<ToolId | null>(null);
  const [online, setOnline] = useState<number | null>(null);
  // Arena Boost opened from AC Economy goes back there, filtered to the game being priced.
  const [fromEconomy, setFromEconomy] = useState<{ game?: string } | null>(null);

  const [canManageSecrets, setCanManageSecrets] = useState(false);
  useEffect(() => {
    if (tool !== null || Platform.OS !== "web" || apiBase !== defaultApiBase()) return;
    const controller = new AbortController();
    void apiRequest<{ allowed: boolean }>(apiBase, "/api/dev/secrets/access", {
      headers: authHeaders(token), cache: "no-store", signal: controller.signal, redirect: "error",
    }).then(result => {
      if (!controller.signal.aborted) setCanManageSecrets(result.allowed === true);
    }).catch(() => { if (!controller.signal.aborted) setCanManageSecrets(false); });
    return () => controller.abort();
  }, [apiBase, token, tool]);

  // Live online count for the Active Players button; refreshed while the Developer menu is showing.
  useEffect(() => {
    if (tool !== null) return;
    let cancelled = false;
    const load = () => listActivePlayers(apiBase, token)
      .then((data) => { if (!cancelled) setOnline(data.summary.total_online); })
      .catch(() => { if (!cancelled) setOnline(null); });
    void load();
    const timer = setInterval(() => void load(), 10_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [apiBase, token, tool]);

  if (tool === "dev-secrets" && apiBase === defaultApiBase()) {
    return <Suspense fallback={null}><DevSecretsPage apiBase={apiBase} token={token} onBack={() => setTool(null)} onClose={onClose} /></Suspense>;
  }

  if (tool === "players") {
    return (
      <Suspense fallback={null}>
        <ActivePlayersPage apiBase={apiBase} token={token} onBack={() => setTool(null)} onClose={onClose} />
      </Suspense>
    );
  }

  if (tool === "games") {
    return (
      <Suspense fallback={null}>
        <GameManagementPage apiBase={apiBase} token={token} onBack={() => setTool(null)} onClose={onClose}
          onGameStatusChange={onGameStatusChange} />
      </Suspense>
    );
  }

  if (tool === "boosts") {
    return (
      <Suspense fallback={null}>
        <ArenaBoostPage apiBase={apiBase} token={token} initialGame={fromEconomy?.game} onClose={onClose}
          onBack={() => { setTool(fromEconomy ? "economy" : null); setFromEconomy(null); }} />
      </Suspense>
    );
  }

  if (tool === "economy") {
    return (
      <Suspense fallback={null}>
        <AcEconomyPage apiBase={apiBase} token={token} onBack={() => setTool(null)} onClose={onClose}
          onEditPrices={(game) => { setFromEconomy({ game }); setTool("boosts"); }} />
      </Suspense>
    );
  }

  if (tool === "reload") {
    return (
      <Suspense fallback={null}>
        <ReloadAcPage apiBase={apiBase} token={token} canReload={canReloadAc} onOwnBalanceChange={onOwnBalanceChange}
          onBack={() => setTool(null)} onClose={onClose} />
      </Suspense>
    );
  }

  if (tool === "feedbacks") {
    return (
      <Suspense fallback={null}>
        <FeedbacksPage apiBase={apiBase} token={token} onBack={() => setTool(null)}
          onGitWorkflow={() => setTool("git-workflow")} onClose={onClose} />
      </Suspense>
    );
  }

  if (tool === "git-workflow" || tool === "pr-dashboard") {
    return (
      <Suspense fallback={null}>
        <GitWorkflowTool dashboard={tool === "pr-dashboard"} apiBase={apiBase} token={token} onBack={() => setTool(null)}
          onFeedbacks={() => setTool("feedbacks")} onClose={onClose} />
      </Suspense>
    );
  }

  if (tool === "code-review") {
    return <Suspense fallback={null}><CodeReviewTool apiBase={apiBase} token={token} onBack={() => setTool(null)} onClose={onClose} /></Suspense>;
  }

  if (tool === "review-knowledge") {
    return <Suspense fallback={null}><ReviewKnowledgeTool apiBase={apiBase} token={token} onBack={() => setTool(null)} onClose={onClose}/></Suspense>;
  }

  if (tool === "startup") {
    return (
      <Suspense fallback={null}>
        <StartupPerformancePage onBack={() => setTool(null)} onClose={onClose} />
      </Suspense>
    );
  }

  if (tool === "contributors") {
    return (
      <Suspense fallback={null}>
        <PrivateContributorsPage apiBase={apiBase} token={token} onBack={() => setTool(null)} onClose={onClose} />
      </Suspense>
    );
  }

  if (tool === "agent-skillset") {
    return (
      <Suspense fallback={null}>
        <AgentSkillsetPage apiBase={apiBase} token={token} onBack={() => setTool(null)} onClose={onClose} />
      </Suspense>
    );
  }

  if (tool === "test-suites") {
    return (
      <Suspense fallback={null}>
        <TestSuitesPage apiBase={apiBase} token={token} onBack={() => setTool(null)} onClose={onClose} />
      </Suspense>
    );
  }

  if (tool === "bot-actions") {
    return (
      <Suspense fallback={null}>
        <BotActionsPage apiBase={apiBase} token={token} onBack={() => setTool(null)} onClose={onClose} />
      </Suspense>
    );
  }

  if (tool === "agent-collaboration") {
    return (
      <Suspense fallback={null}>
        <AgentCollaborationPage apiBase={apiBase} token={token} onBack={() => setTool(null)} onOpenManagement={() => setTool("agent-management")} onClose={onClose} />
      </Suspense>
    );
  }

  if (tool === "agent-management") {
    return (
      <Suspense fallback={null}>
        <AgentManagementPage apiBase={apiBase} token={token} onBack={() => setTool(null)} onClose={onClose} />
      </Suspense>
    );
  }

  if (tool === "agent-communication") {
    return (
      <Suspense fallback={null}>
        <AgentCommunicationPage apiBase={apiBase} token={token} onBack={() => setTool(null)} onGitWorkflow={() => setTool("git-workflow")} onClose={onClose} />
      </Suspense>
    );
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <PanelBackdrop onClose={onClose} />
        <View nativeID="arena-modal" style={styles.card}>
          <PanelHeader label="Close developer tools" onClose={onClose}>
            <View style={styles.titleRow}>
              <TerminalIcon size={22} />
              <Text style={styles.title}>Developer</Text>
            </View>
          </PanelHeader>
          <Text style={styles.copy}>Tools for authorized developers. Changes here affect live data.</Text>
          <ScrollView style={styles.toolScroll} contentContainerStyle={[styles.toolList, wide && styles.toolGrid]}>
            {TOOLS.map(({ id, label, description, Icon }) => {
              if ((id === "git-workflow" || id === "pr-dashboard" || id === "code-review" || id === "review-knowledge" || id === "startup") && Platform.OS !== "web") return null;
              // Every developer sees Reload AC, but only a whitelisted email can use it.
              const locked = id === "reload" && !canReloadAc;
              if (id === "dev-secrets" && !canManageSecrets) return null;
              if (id === "agent-skillset" && Platform.OS !== "web") return null;
              if ((id === "bot-actions" || id === "model-gateway") && Platform.OS !== "web") return null;
              if ((id === "agent-communication" || id === "agent-collaboration" || id === "agent-management") && Platform.OS !== "web") return null;
              return (
              <Pressable
                key={id}
                nativeID={"developer-tool-" + id}
                accessibilityRole="button"
                accessibilityLabel={id === "players" && online !== null ? label + " (" + online + " online)" : label}
                style={({ pressed }) => [styles.tool, wide && styles.toolHalf, pressed && styles.pressed, locked && styles.locked]}
                disabled={locked}
                accessibilityState={{ disabled: locked }}
                onPress={() => {
                  if (id === "model-gateway") {
                    globalThis.open("http://127.0.0.1:8765/", "_blank", "noopener,noreferrer");
                    return;
                  }
                  setCanManageSecrets(false);
                  setTool(id);
                }}
              >
                <View style={styles.badge}><Icon /></View>
                <View style={styles.toolText}>
                  <View style={styles.toolLabelRow}>
                    <Text style={styles.toolLabel}>{label}</Text>
                    {id === "players" && online !== null ? (
                      <View style={styles.onlinePill} accessibilityLabel={online + " online"}>
                        <View style={styles.onlineDot} />
                        <Text style={styles.onlineText}>{online}</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={styles.toolHint}>{locked ? "Whitelisted email only" : description}</Text>
                </View>
                <Text aria-hidden style={styles.chevron}>›</Text>
              </Pressable>
              );
            })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

// Matches the card, title and modal backdrop used by the Arena panels in App.tsx.
const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(10, 5, 3, 0.76)", justifyContent: "center", alignItems: "center", padding: 20 },
  card: {
    width: "100%", maxWidth: 720, maxHeight: "90%", gap: 8, padding: 16, borderRadius: 20, borderWidth: 1.5,
    borderColor: "rgba(240, 195, 106, 0.75)", backgroundColor: "#1f130c",
  },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  title: { color: "#ffe2a8", fontSize: 23, fontWeight: "900", letterSpacing: 0.3 },
  copy: { color: "#cbb8a4", lineHeight: 20 },
  toolScroll: { flexGrow: 0, flexShrink: 1 },
  toolList: { gap: 8 },
  // Keep all nine rows of developer actions visible on desktop; short
  // viewports retain the scroll container and phone targets stay unchanged.
  toolGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 6 },
  toolHalf: { width: "48.5%", minHeight: 54, paddingVertical: 6 },
  tool: {
    flexDirection: "row", alignItems: "center", minHeight: 60, gap: 9, padding: 9, borderRadius: 12, borderWidth: 1.5,
    borderColor: "rgba(240, 195, 106, 0.45)", backgroundColor: "#33200f",
  },
  pressed: { opacity: 0.75 },
  locked: { opacity: 0.45, cursor: "auto" },
  badge: {
    width: 36, height: 36, flexShrink: 0, alignItems: "center", justifyContent: "center", borderRadius: 10,
    borderWidth: 1, borderColor: "#ffd9a0", backgroundColor: "#e8772e",
  },
  glyph: { color: "#1b0f06", fontSize: 20, fontWeight: "900" },
  toolText: { flex: 1, minWidth: 0, gap: 2 },
  toolLabelRow: { flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" },
  onlinePill: {
    flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999,
    borderWidth: 1, borderColor: "rgba(111, 227, 161, 0.65)", backgroundColor: "rgba(30, 130, 80, 0.22)",
  },
  onlineDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: "#4ade80" },
  onlineText: { color: "#a8f0c6", fontSize: 12, fontWeight: "900" },
  toolLabel: { color: "#fff1d6", fontSize: 15, fontWeight: "900", letterSpacing: 0.2, flexShrink: 1 },
  toolHint: { color: "#cbb8a4", fontSize: 12, lineHeight: 16 },
  chevron: { color: "#ffd98a", fontSize: 24, lineHeight: 26, flexShrink: 0 },
});
