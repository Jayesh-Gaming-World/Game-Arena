import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { AccountInfoRow } from "./AccountInfoRow";
import { apiRequest } from "./api";
import { authHeaders } from "./auth";
import { formatAccountDate, formatAccountProvider, formatRemainingChanges, matchesAccountGamerId, maskAccountEmail, validAccountEmail, watchAccountInfo, type AccountInfo, type AccountInfoResult } from "./accountInfo";

/** Mounted only while full Settings is visible for this signed-in account. */
export default function AccountInfoDetails({ apiBase, sessionToken, accountOwnerKey, currentName }: {
  apiBase: string;
  sessionToken: string;
  accountOwnerKey: string;
  currentName: string;
}) {
  const [attempt, setAttempt] = useState(0);
  // The cookie-session sentinel is identical for different accounts. Include the
  // profile owner and API base, not just the token, when invalidating private state.
  const request = useMemo(() => ({}), [apiBase, sessionToken, accountOwnerKey, currentName, attempt]);
  const [result, setResult] = useState<{ request: object; result: AccountInfoResult } | null>(null);
  const [revealedFor, setRevealedFor] = useState<object | null>(null);

  useEffect(() => {
    setResult(null);
    setRevealedFor(null);
    return watchAccountInfo(
      signal => apiRequest<AccountInfo>(apiBase, "/api/account/info", {
        headers: authHeaders(sessionToken),
        cache: "no-store",
        signal,
      }),
      result => setResult({ request, result }),
    );
  }, [request, apiBase, sessionToken]);

  // Even before effect cleanup runs, no result (or reveal permission) from
  // another account, endpoint or attempt may be rendered.
  const current = result?.request === request ? result.result : null;
  if (!current) {
    return <Text style={styles.rowHint} nativeID="account-info-loading" accessibilityLiveRegion="polite">Loading account info…</Text>;
  }
  if (current.status === "error") {
    return (
      <>
        <Text style={styles.error} nativeID="account-info-error" accessibilityLiveRegion="polite">Could not load account info. Try again.</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Retry account info"
          nativeID="account-info-retry"
          onPress={() => setAttempt(n => n + 1)}
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
            styles.accountInfoAction, hovered && styles.iconButtonHover, pressed && styles.triggerPressed,
          ]}
        >
          <Text style={styles.testLabel}>Retry</Text>
        </Pressable>
      </>
    );
  }

  const info = current.info;
  // Another tab can replace the HttpOnly session cookie without updating this
  // tab's local profile. Gamer IDs are unique; fail closed unless it still matches.
  if (!matchesAccountGamerId(info.gamer_id, currentName)) {
    return <Text style={styles.error} nativeID="account-info-mismatch" accessibilityRole="alert">Account info changed. Reload the page or sign in again.</Text>;
  }
  const email = validAccountEmail(info.email);
  const revealed = email !== null && revealedFor === request;
  return (
    <>
      <AccountInfoRow label="Signed in with" value={formatAccountProvider(info.provider)} id="account-info-provider" />
      <AccountInfoRow
        label="Email"
        value={email ? (revealed ? email : maskAccountEmail(email)) : "Not shared"}
        id="account-info-email"
        action={email ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={revealed ? "Hide email" : "Show email"}
            nativeID="account-info-email-toggle"
            onPress={() => setRevealedFor(revealed ? null : request)}
            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
              styles.accountInfoAction, hovered && styles.iconButtonHover, pressed && styles.triggerPressed,
            ]}
          >
            <Text style={styles.testLabel}>{revealed ? "Hide email" : "Show email"}</Text>
          </Pressable>
        ) : null}
      />
      <AccountInfoRow label="Member since" value={formatAccountDate(info.member_since)} id="account-info-member-since" />
      <AccountInfoRow label="Current sign-in" value={formatAccountDate(info.session_started_at)} id="account-info-session-started" />
      <AccountInfoRow label="Gamer ID changes remaining" value={formatRemainingChanges(info.gamer_id_changes_remaining)} id="account-info-changes" />
      {info.gamer_id_changes_remaining === 0 && info.gamer_id_next_change_at ? (
        <AccountInfoRow label="Next change available" value={formatAccountDate(info.gamer_id_next_change_at)} id="account-info-next-change" />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  triggerPressed: { opacity: 0.82, transform: [{ scale: 0.98 }] },
  rowHint: { color: "#cbb8a4", fontSize: 12, marginTop: 1 },
  iconButtonHover: { borderColor: "#ffe2a8", backgroundColor: "rgba(240, 195, 106, 0.14)" },
  testLabel: { color: "#f6efe6", fontWeight: "700", fontSize: 12 },
  error: { color: "#f0a8a0" },
  accountInfoAction: {
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "flex-end",
    minHeight: 44,
    paddingHorizontal: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(240, 195, 106, 0.45)",
    backgroundColor: "rgba(0, 0, 0, 0.22)",
  },
});
