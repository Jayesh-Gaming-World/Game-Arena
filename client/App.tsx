import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState } from "react";
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { apiRequest, clientPlatform, defaultApiBase } from "./src/api";
import { Court } from "./src/Court";
import {
  createPractice,
  releaseShot,
  SHOTS_PER_SESSION,
  startPractice,
  updatePractice,
} from "./src/freeThrow";
import { loadPreferences, savePreferences } from "./src/storage";

type LeaderboardEntry = {
  rank: number;
  player_name: string;
  score: number;
  platform: string;
};

export default function App() {
  const practiceRef = useRef(createPractice());
  const submittedRef = useRef(false);
  const [, setFrame] = useState(0);
  const [name, setName] = useState("");
  const [apiBase, setApiBase] = useState(defaultApiBase());
  const [apiStatus, setApiStatus] = useState("Checking API…");
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [boardError, setBoardError] = useState(false);
  const [menuOpen, setMenuOpen] = useState(true);
  const [resultOpen, setResultOpen] = useState(false);
  const [finalScore, setFinalScore] = useState("0 of 10 free throws");
  const [submitStatus, setSubmitStatus] = useState("");
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackKind, setFeedbackKind] = useState<"bug" | "feature">("bug");
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [feedbackStatus, setFeedbackStatus] = useState("");

  const practice = practiceRef.current;

  useEffect(() => {
    void loadPreferences().then((saved) => {
      if (saved.name) {
        setName(saved.name);
      }
      if (saved.apiBase !== null) {
        setApiBase(saved.apiBase);
      }
    });
  }, []);

  useEffect(() => {
    let frame = 0;
    let last = Date.now();
    const tick = () => {
      const now = Date.now();
      const dt = Math.min(0.033, (now - last) / 1000);
      last = now;
      updatePractice(practiceRef.current, dt);
      if (practiceRef.current.phase === "done" && !submittedRef.current) {
        submittedRef.current = true;
        setResultOpen(true);
        void submitFinalScore();
      }
      setFrame((value) => value + 1);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [apiBase, name]);

  useEffect(() => {
    void checkApi();
    void refreshLeaderboard();
  }, [apiBase]);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== "Space" && event.code !== "Enter") {
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, select, button")) {
        return;
      }
      if (feedbackOpen || menuOpen || resultOpen) {
        return;
      }
      event.preventDefault();
      releaseShot(practiceRef.current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [feedbackOpen, menuOpen, resultOpen]);

  function playerName(): string {
    return (name.trim() || "Player").slice(0, 24);
  }

  async function checkApi() {
    try {
      await apiRequest(apiBase, "/health");
      setApiStatus("API connected");
    } catch {
      setApiStatus("API offline — local play only");
    }
  }

  async function refreshLeaderboard() {
    try {
      const entries = await apiRequest<LeaderboardEntry[]>(apiBase, "/api/leaderboard");
      setLeaderboard(entries);
      setBoardError(false);
    } catch {
      setBoardError(true);
    }
  }

  async function submitFinalScore() {
    const makes = practiceRef.current.makes;
    setFinalScore(`${makes} of ${SHOTS_PER_SESSION} free throws`);
    setSubmitStatus("Saving score…");
    const savedName = playerName();
    await savePreferences(savedName, apiBase.trim());
    try {
      await apiRequest(apiBase, "/api/scores", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          player_name: savedName,
          score: makes,
          platform: clientPlatform(),
          shots_made: makes,
          shots_taken: SHOTS_PER_SESSION,
        }),
      });
      setSubmitStatus("Score saved.");
      await refreshLeaderboard();
    } catch {
      setSubmitStatus("Could not save score. You can still practice again.");
    }
  }

  function beginPractice() {
    const savedName = playerName();
    setName(savedName);
    void savePreferences(savedName, apiBase.trim());
    submittedRef.current = false;
    startPractice(practiceRef.current);
    setMenuOpen(false);
    setResultOpen(false);
    setSubmitStatus("");
  }

  async function sendFeedback() {
    setFeedbackStatus("Sending…");
    try {
      await apiRequest(apiBase, "/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: feedbackKind,
          message: feedbackMessage,
          player_name: playerName(),
          platform: clientPlatform(),
        }),
      });
      setFeedbackMessage("");
      setFeedbackStatus("Thanks. Feedback saved.");
    } catch {
      setFeedbackStatus("Could not send feedback. Check the API URL and try again.");
    }
  }

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <ScrollView contentContainerStyle={styles.shell}>
        <View style={styles.topbar}>
          <View>
            <Text style={styles.eyebrow}>FREE-THROW PRACTICE</Text>
            <Text style={styles.title}>Mini-Basketball</Text>
          </View>
          <View style={styles.topActions}>
            <Text style={styles.status}>{apiStatus}</Text>
            <Pressable style={styles.secondaryButton} onPress={() => setFeedbackOpen(true)}>
              <Text style={styles.secondaryLabel}>Feedback</Text>
            </Pressable>
          </View>
        </View>

        {menuOpen ? null : <Court practice={practice} />}

        {menuOpen ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Free-throw line</Text>
            <Text style={styles.copy}>
              Stand still and shoot. The meter sets both power and direction. Press Shoot to release.
              Each shot shows its arc, then MAKE or MISS.
            </Text>
            <Text style={styles.label}>Player name</Text>
            <TextInput
              value={name}
              onChangeText={setName}
              maxLength={24}
              placeholder="Your name"
              placeholderTextColor="#8d7564"
              style={styles.input}
            />
            <Text style={styles.label}>API URL</Text>
            <TextInput
              value={apiBase}
              onChangeText={setApiBase}
              autoCapitalize="none"
              placeholder="Leave blank to use this site"
              placeholderTextColor="#8d7564"
              style={styles.input}
            />
            <Pressable style={styles.primaryButton} onPress={beginPractice}>
              <Text style={styles.primaryLabel}>Start 10 free throws</Text>
            </Pressable>
          </View>
        ) : null}

        {menuOpen ? <Court practice={practice} /> : null}

        {resultOpen ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Practice over</Text>
            <Text style={styles.copy}>{finalScore}</Text>
            <Text style={styles.status}>{submitStatus}</Text>
            <Pressable style={styles.primaryButton} onPress={beginPractice}>
              <Text style={styles.primaryLabel}>Practice again</Text>
            </Pressable>
          </View>
        ) : null}

        <Pressable style={styles.shootButton} onPress={() => releaseShot(practiceRef.current)}>
          <Text style={styles.shootLabel}>Shoot</Text>
        </Pressable>

        <View style={styles.board}>
          <Text style={styles.cardTitle}>Leaderboard</Text>
          {boardError ? <Text style={styles.copy}>Leaderboard unavailable.</Text> : null}
          {!boardError && leaderboard.length === 0 ? (
            <Text style={styles.copy}>No scores yet. Be the first.</Text>
          ) : null}
          {leaderboard.map((entry) => (
            <Text key={`${entry.rank}-${entry.player_name}`} style={styles.boardRow}>
              {entry.player_name} — {entry.score} ({entry.platform})
            </Text>
          ))}
          <Text style={styles.hint}>A session is 10 free throws. Score is the number of makes.</Text>
        </View>
      </ScrollView>

      <Modal visible={feedbackOpen} transparent animationType="fade" onRequestClose={() => setFeedbackOpen(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.card, styles.feedbackCard]}>
            <Text style={styles.cardTitle}>Send feedback</Text>
            <Text style={styles.copy}>Report a bug or ask for a new feature.</Text>
            <View style={styles.kindRow}>
              <Pressable
                style={[styles.kindButton, feedbackKind === "bug" && styles.kindSelected]}
                onPress={() => setFeedbackKind("bug")}
              >
                <Text style={styles.kindLabel}>Bug report</Text>
              </Pressable>
              <Pressable
                style={[styles.kindButton, feedbackKind === "feature" && styles.kindSelected]}
                onPress={() => setFeedbackKind("feature")}
              >
                <Text style={styles.kindLabel}>New feature</Text>
              </Pressable>
            </View>
            <Text style={styles.label}>Message</Text>
            <TextInput
              value={feedbackMessage}
              onChangeText={setFeedbackMessage}
              maxLength={1000}
              multiline
              placeholder="What happened, or what should we add?"
              placeholderTextColor="#8d7564"
              style={[styles.input, styles.textarea]}
            />
            <Text style={styles.status}>{feedbackStatus}</Text>
            <View style={styles.feedbackActions}>
              <Pressable style={styles.secondaryButton} onPress={() => setFeedbackOpen(false)}>
                <Text style={styles.secondaryLabel}>Cancel</Text>
              </Pressable>
              <Pressable style={styles.primaryButton} onPress={() => void sendFeedback()}>
                <Text style={styles.primaryLabel}>Send</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#1b120c" },
  shell: { padding: 20, gap: 14, maxWidth: 980, width: "100%", alignSelf: "center" },
  topbar: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", gap: 12, flexWrap: "wrap" },
  topActions: { flexDirection: "row", alignItems: "center", gap: 10 },
  eyebrow: { color: "#e8772e", letterSpacing: 1.6, fontSize: 12, fontWeight: "700" },
  title: { color: "#f6efe6", fontSize: 36, fontWeight: "700" },
  status: { color: "#cbb8a4" },
  copy: { color: "#cbb8a4", lineHeight: 20 },
  hint: { color: "#cbb8a4", marginTop: 8 },
  label: { color: "#f6efe6", marginTop: 4 },
  card: {
    backgroundColor: "#2a1b13",
    borderColor: "#5a3a28",
    borderWidth: 1,
    borderRadius: 16,
    padding: 18,
    gap: 10,
  },
  cardTitle: { color: "#f6efe6", fontSize: 22, fontWeight: "700" },
  input: {
    borderColor: "#5a3a28",
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: "#f6efe6",
    backgroundColor: "#1a100c",
  },
  textarea: { minHeight: 110, textAlignVertical: "top" },
  primaryButton: {
    backgroundColor: "#e8772e",
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
    alignItems: "center",
  },
  primaryLabel: { color: "#1b120c", fontWeight: "700" },
  secondaryButton: {
    backgroundColor: "#3b261b",
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  secondaryLabel: { color: "#f6efe6", fontWeight: "700" },
  shootButton: {
    backgroundColor: "#3b261b",
    borderRadius: 10,
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
  },
  shootLabel: { color: "#f6efe6", fontWeight: "700", fontSize: 18 },
  board: {
    backgroundColor: "#2a1b13",
    borderColor: "#5a3a28",
    borderWidth: 1,
    borderRadius: 16,
    padding: 18,
    gap: 8,
  },
  boardRow: { color: "#f6efe6" },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(20, 10, 6, 0.72)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  feedbackCard: { width: "100%", maxWidth: 440 },
  kindRow: { flexDirection: "row", gap: 8 },
  kindButton: {
    borderColor: "#5a3a28",
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  kindSelected: { backgroundColor: "#3b261b", borderColor: "#e8772e" },
  kindLabel: { color: "#f6efe6", fontWeight: "700" },
  feedbackActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
});
