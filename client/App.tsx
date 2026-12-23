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
  nudgeMeter,
  releaseShot,
  SHOTS_PER_SESSION,
  startPractice,
  updatePractice,
  type MeterInput,
} from "./src/freeThrow";
import { loadPreferences, savePreferences } from "./src/storage";

type LeaderboardEntry = {
  rank: number;
  player_name: string;
  score: number;
  platform: string;
  created_at: string;
};

export default function App() {
  const practiceRef = useRef(createPractice());
  const meterInputRef = useRef<MeterInput>({
    left: false,
    right: false,
    up: false,
    down: false,
  });
  const submittedRef = useRef(false);
  const [, setFrame] = useState(0);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState("");
  const [apiBase, setApiBase] = useState(defaultApiBase());
  const [apiStatus, setApiStatus] = useState("Checking API…");
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [boardError, setBoardError] = useState(false);
  const [boardLoading, setBoardLoading] = useState(true);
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
      updatePractice(practiceRef.current, dt, meterInputRef.current);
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
    const clearMeterInput = () => {
      meterInputRef.current = { left: false, right: false, up: false, down: false };
    };
    const setMeterKey = (code: string, pressed: boolean): boolean => {
      if (code === "ArrowLeft") {
        meterInputRef.current.left = pressed;
        return true;
      }
      if (code === "ArrowRight") {
        meterInputRef.current.right = pressed;
        return true;
      }
      if (code === "ArrowUp") {
        meterInputRef.current.up = pressed;
        return true;
      }
      if (code === "ArrowDown") {
        meterInputRef.current.down = pressed;
        return true;
      }
      return false;
    };
    const typingTarget = (target: EventTarget | null) =>
      target instanceof HTMLElement && Boolean(target.closest("input, textarea, select"));
    const onKeyDown = (event: KeyboardEvent) => {
      if (feedbackOpen || menuOpen || resultOpen || typingTarget(event.target)) {
        return;
      }
      if (setMeterKey(event.code, true)) {
        event.preventDefault();
        if (!event.repeat) {
          nudgeMeter(practiceRef.current, {
            left: event.code === "ArrowLeft",
            right: event.code === "ArrowRight",
            up: event.code === "ArrowUp",
            down: event.code === "ArrowDown",
          });
        }
        return;
      }
      if (event.code !== "Space" && event.code !== "Enter") {
        return;
      }
      if (event.target instanceof HTMLElement && event.target.closest("button")) {
        return;
      }
      event.preventDefault();
      releaseShot(practiceRef.current);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (setMeterKey(event.code, false)) {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", clearMeterInput);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", clearMeterInput);
      clearMeterInput();
    };
  }, [feedbackOpen, menuOpen, resultOpen]);

  function enteredUsername(): string {
    return name.trim().slice(0, 24);
  }

  function usernameProblem(value: string): string {
    if (!value) {
      return "Enter a username before practice.";
    }
    if (!/^[A-Za-z0-9 _-]+$/.test(value)) {
      return "Username may only use letters, numbers, spaces, _ and -.";
    }
    return "";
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
    setBoardLoading(true);
    try {
      const entries = await apiRequest<LeaderboardEntry[]>(apiBase, "/api/leaderboard");
      setLeaderboard(entries);
      setBoardError(false);
    } catch {
      setBoardError(true);
    } finally {
      setBoardLoading(false);
    }
  }

  async function submitFinalScore() {
    const makes = practiceRef.current.makes;
    setFinalScore(`${makes} of ${SHOTS_PER_SESSION} free throws`);
    setSubmitStatus("Saving score…");
    const savedName = enteredUsername();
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
    const savedName = enteredUsername();
    const problem = usernameProblem(savedName);
    if (problem) {
      setNameError(problem);
      setMenuOpen(true);
      setResultOpen(false);
      return;
    }
    setName(savedName);
    setNameError("");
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
          player_name: enteredUsername() || "Player",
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
              Stand at the free-throw line in the 3D court. Left and right aim the shot. The power
              meter moves on its own. Press Shoot when it is in the green, and that lock stops it.
              Then time the accuracy needle and press Shoot again. The ball launches only after
              that second lock. After each shot, the hoop moves to a new spot in the lane, so the
              next shot needs a new aim. A make needs aim on the hoop, power, and timing. Each shot
              shows its arc, then MAKE or MISS.
            </Text>
            <Text style={styles.label}>Username</Text>
            <TextInput
              value={name}
              onChangeText={(value) => {
                setName(value);
                if (nameError) {
                  setNameError("");
                }
              }}
              maxLength={24}
              placeholder="Enter a username"
              placeholderTextColor="#8d7564"
              autoCapitalize="none"
              style={styles.input}
            />
            {nameError ? <Text style={styles.error}>{nameError}</Text> : null}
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

        {menuOpen ? null : (
          <Text style={styles.status}>Playing as {enteredUsername()}</Text>
        )}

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

        <View style={styles.board}>
          <Text style={styles.cardTitle}>Leaderboard</Text>
          {boardLoading ? <Text style={styles.copy}>Loading leaderboard…</Text> : null}
          {!boardLoading && boardError ? (
            <Text style={styles.copy}>Leaderboard unavailable.</Text>
          ) : null}
          {!boardLoading && !boardError && leaderboard.length === 0 ? (
            <Text style={styles.copy}>No scores yet. Be the first.</Text>
          ) : null}
          {!boardLoading && !boardError
            ? leaderboard.map((entry) => (
                <Text key={`${entry.rank}-${entry.player_name}-${entry.created_at}`} style={styles.boardRow}>
                  {entry.rank}. {entry.player_name} — {entry.score} ({entry.platform})
                </Text>
              ))
            : null}
          <Text style={styles.hint}>Scores come from the FastAPI leaderboard. A session is 10 free throws.</Text>
        </View>

        {menuOpen ? <Court practice={practice} /> : null}

        <Pressable style={styles.shootButton} onPress={() => releaseShot(practiceRef.current)}>
          <Text style={styles.shootLabel}>{practice.phase === "power" ? "Lock power" : "Shoot"}</Text>
        </Pressable>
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
  error: { color: "#f0a8a0" },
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
