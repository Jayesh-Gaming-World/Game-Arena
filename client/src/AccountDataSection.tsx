import { useLayoutEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import {
  ACCOUNT_DELETE_CONFIRMATION,
  accountDeleteConfirmed,
  createAccountDataGuard,
  type AccountDataIdentity,
  deleteAccount,
  downloadAccountExport,
  exportAccountData,
} from "./accountData";
import { isApiError } from "./api";

const CREAM = "#f6efe6";
const GOLD = "#f0c36a";

type Status = { ok: boolean; message: string } | null;

export function AccountDataSection({
  visible,
  signedIn,
  apiBase,
  sessionToken,
  accountOwnerKey,
  onDeleted,
}: {
  visible: boolean;
  signedIn: boolean;
  apiBase: string;
  sessionToken: string;
  accountOwnerKey: string;
  onDeleted: (identity: AccountDataIdentity) => void;
}) {
  const [exportStatus, setExportStatus] = useState<Status>(null);
  const [exportPreview, setExportPreview] = useState("");
  const [exporting, setExporting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [deleteStatus, setDeleteStatus] = useState<Status>(null);
  const [deleting, setDeleting] = useState(false);

  const [guard] = useState(createAccountDataGuard);
  useLayoutEffect(() => {
    setExportStatus(null);
    setExportPreview("");
    setExporting(false);
    setConfirming(false);
    setConfirmText("");
    setDeleteStatus(null);
    setDeleting(false);
    return () => guard.invalidate();
  }, [guard, visible, signedIn, apiBase, sessionToken, accountOwnerKey]);

  const identity = { apiBase, ownerKey: accountOwnerKey, sessionToken };
  const accountReady = Boolean(visible && signedIn && accountOwnerKey && sessionToken);

  async function downloadData() {
    if (!accountReady || exporting || deleting) return;
    const request = guard.capture();
    setExporting(true);
    setExportStatus(null);
    try {
      const payload = await exportAccountData(apiBase, sessionToken, accountOwnerKey);
      if (!guard.isCurrent(request)) return;
      const result = downloadAccountExport(payload);
      if (result === "downloaded") {
        setExportPreview("");
        setExportStatus({ ok: true, message: "Your account data download started." });
      } else {
        setExportPreview(JSON.stringify(payload, null, 2));
        setExportStatus({ ok: true, message: "Your account data is ready below. Copy it to keep a copy on this device." });
      }
    } catch (error) {
      if (!guard.isCurrent(request)) return;
      const detail = isApiError(error) ? error.detail : "";
      setExportStatus({
        ok: false,
        message: detail || "Could not download your account data. Check your connection and try again.",
      });
    } finally {
      if (guard.isCurrent(request)) setExporting(false);
    }
  }

  async function confirmDelete() {
    if (!accountReady || !accountDeleteConfirmed(confirmText) || deleting || exporting) return;
    const request = guard.capture();
    setDeleting(true);
    setDeleteStatus(null);
    try {
      const result = await deleteAccount(apiBase, sessionToken, ACCOUNT_DELETE_CONFIRMATION, accountOwnerKey);
      if (result.status !== "deleted") {
        throw new Error("Account deletion was not confirmed.");
      }
      // Deletion may complete after the panel closes. The app checks that the
      // captured account is still active before clearing auth state.
      onDeleted(identity);
    } catch (error) {
      if (!guard.isCurrent(request)) return;
      const detail = isApiError(error) ? error.detail : "";
      setDeleteStatus({
        ok: false,
        message: detail || "Could not delete your account. Check your connection and try again.",
      });
    } finally {
      if (guard.isCurrent(request)) setDeleting(false);
    }
  }

  if (!signedIn) {
    return (
      <View style={styles.block} nativeID="settings-account-data">
        <Text style={styles.heading} accessibilityRole="header">Account &amp; data</Text>
        <Text style={styles.copy} nativeID="settings-guest-data-note">
          Guest play has no server account. Guest scores, Arena Currency, and your player name stay on this device. Guest AC moves into an account only when you create a new account for the first time, not when you sign back into an existing account.
        </Text>
      </View>
    );
  }

  const deleteReady = accountReady && accountDeleteConfirmed(confirmText) && !deleting && !exporting;

  return (
    <View style={styles.block} nativeID="settings-account-data">
      <Text style={styles.heading} accessibilityRole="header">Account &amp; data</Text>
      <Text style={styles.copy} nativeID="settings-account-scope">
        Download my data includes your account profile, linked sign-in providers, active session times, Arena Currency and challenge progress, scores saved to your account, and your private feedback reports. It never includes session tokens or sign-in secrets.
      </Text>
      <Text style={styles.copy} nativeID="settings-account-delete-scope">
        Delete my account immediately removes your profile, linked sign-in providers, sessions, Arena Currency, challenge progress, and scores saved to your account.
      </Text>
      <Text style={styles.copy} nativeID="settings-account-retention">
        Some private feedback reports stay after deletion when retention rules still apply: reports that are open, in progress, fixed, or deployed; closed reports still inside the 90-day window; and any report on retention hold. Those reports are unlinked from your account and the stored player name is replaced. Guest data on this device is not part of your account and is not deleted here.
      </Text>
      <Text style={styles.copy} nativeID="settings-account-confirm-help">
        Deletion asks you to type DELETE to confirm. You can cancel before that. After deletion you are signed out and the account cannot be restored.
      </Text>

      {!accountReady ? <Text style={styles.copy}>Sign in again if your account is not available.</Text> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Download my data"
        nativeID="settings-download-data"
        disabled={!accountReady || exporting || deleting}
        onPress={() => void downloadData()}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
          styles.secondaryButton,
          (!accountReady || exporting || deleting) && styles.disabled,
          hovered && !exporting && styles.secondaryHover,
          pressed && styles.pressed,
        ]}
      >
        <Text style={styles.secondaryLabel}>{exporting ? "Preparing download…" : "Download my data"}</Text>
      </Pressable>
      {exportStatus ? (
        <Text
          nativeID="settings-export-status"
          accessibilityLiveRegion="polite"
          accessibilityRole={exportStatus.ok ? "text" : "alert"}
          style={exportStatus.ok ? styles.success : styles.error}
        >
          {exportStatus.message}
        </Text>
      ) : null}
      {exportPreview ? (
        <Text selectable nativeID="settings-export-preview" style={styles.preview}>
          {exportPreview}
        </Text>
      ) : null}

      {!confirming ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Delete my account"
          nativeID="settings-delete-account"
          disabled={!accountReady || exporting || deleting}
          onPress={() => {
            setConfirming(true);
            setDeleteStatus(null);
            setConfirmText("");
            setExportStatus(null);
            setExportPreview("");
          }}
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
            styles.dangerButton,
            (!accountReady || exporting || deleting) && styles.disabled,
            hovered && styles.dangerHover,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.dangerLabel}>Delete my account</Text>
        </Pressable>
      ) : (
        <View style={styles.confirmBox} nativeID="settings-delete-confirm">
          <Text style={styles.copy}>
            Type {ACCOUNT_DELETE_CONFIRMATION} to permanently delete this account.
          </Text>
          <TextInput
            nativeID="settings-delete-input"
            accessibilityLabel="Type DELETE to confirm account deletion"
            value={confirmText}
            onChangeText={setConfirmText}
            autoCapitalize="characters"
            autoCorrect={false}
            placeholder={ACCOUNT_DELETE_CONFIRMATION}
            placeholderTextColor="#8d7564"
            style={styles.confirmInput}
          />
          <View style={styles.confirmRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancel account deletion"
              nativeID="settings-delete-cancel"
              disabled={deleting}
              onPress={() => {
                setConfirming(false);
                setConfirmText("");
                setDeleteStatus(null);
                setExportStatus(null);
                setExportPreview("");
              }}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.secondaryButton,
                styles.confirmAction,
                hovered && styles.secondaryHover,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.secondaryLabel}>Cancel</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Confirm delete my account"
              accessibilityState={{ disabled: !deleteReady }}
              nativeID="settings-delete-confirm-button"
              disabled={!deleteReady}
              onPress={() => void confirmDelete()}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.dangerButton,
                styles.confirmAction,
                !deleteReady && styles.disabled,
                hovered && deleteReady && styles.dangerHover,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.dangerLabel}>{deleting ? "Deleting…" : "Delete account"}</Text>
            </Pressable>
          </View>
        </View>
      )}
      {deleteStatus ? (
        <Text
          nativeID="settings-delete-status"
          accessibilityLiveRegion="polite"
          accessibilityRole="alert"
          style={styles.error}
        >
          {deleteStatus.message}
        </Text>
      ) : null}
      {Platform.OS !== "web" ? (
        <Text style={styles.copy}>On this device, Download my data shows the JSON export in Settings so you can copy it.</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: 8, marginTop: 6 },
  heading: { color: GOLD, fontSize: 13, fontWeight: "800", letterSpacing: 0.4 },
  copy: { color: "#cbb8a4", fontSize: 12.5, lineHeight: 18 },
  secondaryButton: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(240, 195, 106, 0.45)",
    backgroundColor: "rgba(0, 0, 0, 0.22)",
  },
  secondaryHover: { borderColor: "#ffe2a8", backgroundColor: "rgba(240, 195, 106, 0.14)" },
  secondaryLabel: { color: CREAM, fontWeight: "800", fontSize: 14 },
  dangerButton: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#f0a8a0",
    backgroundColor: "rgba(120, 32, 28, 0.55)",
  },
  dangerHover: { backgroundColor: "rgba(150, 42, 36, 0.75)" },
  dangerLabel: { color: "#ffe8e4", fontWeight: "800", fontSize: 14 },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.82 },
  success: { color: "#9be7b0", fontWeight: "700" },
  error: { color: "#f0a8a0" },
  preview: {
    color: CREAM,
    fontSize: 11,
    lineHeight: 16,
    padding: 10,
    borderRadius: 10,
    backgroundColor: "rgba(8, 5, 3, 0.6)",
  },
  confirmBox: { gap: 8 },
  confirmInput: {
    borderColor: "rgba(240, 168, 160, 0.7)",
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    color: CREAM,
    fontSize: 16,
    fontWeight: "700",
    backgroundColor: "rgba(8, 5, 3, 0.6)",
  },
  confirmRow: { flexDirection: "row", gap: 10 },
  confirmAction: { flex: 1 },
});
