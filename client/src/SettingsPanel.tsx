import { CloseIcon, PanelBackdrop, PanelHeader } from "./PanelHeader";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
} from "react-native";
import Svg, { Circle, Line, Path } from "react-native-svg";
import {
  playTestSound,
  setGameVolume,
  setMusicVolume,
  useAudioSettings,
} from "./audioSettings";
import {
  setGraphicsQualityPreference,
  useGraphicsQuality,
  type GraphicsQualityPreference,
} from "./graphicsQuality";
import { AccountDataSection } from "./AccountDataSection";
import { apiRequest } from "./api";
import { authHeaders } from "./auth";
import { formatAccountDate, formatAccountProvider, formatRemainingChanges, matchesAccountGamerId, maskAccountEmail, validAccountEmail, watchAccountInfo, type AccountInfo, type AccountInfoResult } from "./accountInfo";

export const PLAYER_NAME_MAX = 24;

/** Same rules as the name screen and the backend (letters, numbers, spaces, _ and -; max 24). */
export function cleanPlayerName(value: string): string {
  return value.split(/\s+/).filter(Boolean).join(" ").slice(0, PLAYER_NAME_MAX);
}

export function playerNameProblem(value: string): string {
  const cleaned = cleanPlayerName(value);
  if (!cleaned) return "Enter a name.";
  if (!/^[A-Za-z0-9 _-]+$/.test(cleaned)) return "Names may only use letters, numbers, spaces, _ and -.";
  return "";
}

const GOLD = "#f0c36a";
const GOLD_LIGHT = "#ffe2a8";
const CREAM = "#f6efe6";

type IconProps = { size?: number; color?: string };

export function GearIcon({ size = 18, color = GOLD_LIGHT }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Z"
        stroke={color}
        strokeWidth={1.9}
        fill="none"
      />
      <Path
        d="M19.4 13.5a7.6 7.6 0 0 0 0-3l1.9-1.4-1.9-3.3-2.3.8a7.5 7.5 0 0 0-2.6-1.5L14.1 2.7H9.9l-.4 2.4a7.5 7.5 0 0 0-2.6 1.5l-2.3-.8-1.9 3.3 1.9 1.4a7.6 7.6 0 0 0 0 3l-1.9 1.4 1.9 3.3 2.3-.8a7.5 7.5 0 0 0 2.6 1.5l.4 2.4h4.2l.4-2.4a7.5 7.5 0 0 0 2.6-1.5l2.3.8 1.9-3.3-1.9-1.4Z"
        stroke={color}
        strokeWidth={1.7}
        strokeLinejoin="round"
        fill="none"
      />
    </Svg>
  );
}

function SpeakerIcon({ size = 22, color = GOLD_LIGHT, level = 1, muted = false }: IconProps & { level?: number; muted?: boolean }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M4 9.5v5h3.2L11.5 18V6L7.2 9.5H4Z" fill={color} stroke={color} strokeWidth={1.4} strokeLinejoin="round" />
      {muted || level <= 0 ? (
        <>
          <Line x1={15} y1={9.5} x2={20} y2={14.5} stroke={color} strokeWidth={1.9} strokeLinecap="round" />
          <Line x1={20} y1={9.5} x2={15} y2={14.5} stroke={color} strokeWidth={1.9} strokeLinecap="round" />
        </>
      ) : (
        <>
          <Path d="M14.5 9.2a4 4 0 0 1 0 5.6" stroke={color} strokeWidth={1.8} strokeLinecap="round" fill="none" />
          {level > 0.5 ? (
            <Path d="M17 6.8a7.4 7.4 0 0 1 0 10.4" stroke={color} strokeWidth={1.8} strokeLinecap="round" fill="none" />
          ) : null}
        </>
      )}
    </Svg>
  );
}

function MusicNoteIcon({ size = 22, color = GOLD_LIGHT, muted = false }: IconProps & { muted?: boolean }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M9.5 17.5V5.5l9-2v11.5" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <Circle cx={7} cy={17.8} r={2.6} fill={color} />
      <Circle cx={16} cy={15.3} r={2.6} fill={color} />
      {muted ? <Line x1={3.5} y1={3.5} x2={20.5} y2={20.5} stroke="#ff9b7a" strokeWidth={2.2} strokeLinecap="round" /> : null}
    </Svg>
  );
}

function GamepadIcon({ size = 22, color = GOLD_LIGHT }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M7.5 7.5h9a4.8 4.8 0 0 1 4.7 5.7l-.6 3.2a2.4 2.4 0 0 1-4.2 1.1L15 16h-6l-1.4 1.5a2.4 2.4 0 0 1-4.2-1.1l-.6-3.2A4.8 4.8 0 0 1 7.5 7.5Z"
        stroke={color}
        strokeWidth={1.7}
        strokeLinejoin="round"
        fill="none"
      />
      <Line x1={6.2} y1={11.8} x2={9.4} y2={11.8} stroke={color} strokeWidth={1.6} strokeLinecap="round" />
      <Line x1={7.8} y1={10.2} x2={7.8} y2={13.4} stroke={color} strokeWidth={1.6} strokeLinecap="round" />
      <Circle cx={15.6} cy={11} r={1} fill={color} />
      <Circle cx={17.6} cy={13} r={1} fill={color} />
    </Svg>
  );
}

function PersonIcon({ size = 22, color = GOLD_LIGHT }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Circle cx={12} cy={8.2} r={3.7} stroke={color} strokeWidth={1.8} fill="none" />
      <Path d="M4.8 20a7.2 7.2 0 0 1 14.4 0" stroke={color} strokeWidth={1.8} strokeLinecap="round" fill="none" />
    </Svg>
  );
}

function CheckIcon({ size = 16, color = "#9be7b0" }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M5 12.5l4.5 4.5L19 7.5" stroke={color} strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </Svg>
  );
}

/** Gold pill button used in the Arena dock and game top bars. */
export function SettingsButton({ onPress, compact = false, variant = "arena", iconOnly = false }: { onPress: () => void; compact?: boolean; variant?: "arena" | "game"; iconOnly?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Settings"
      nativeID="settings-button"
      onPress={onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        styles.trigger,
        variant === "game" && styles.triggerGame,
        compact && styles.triggerCompact,
        iconOnly && styles.triggerIconOnly,
        hovered && styles.triggerHover,
        pressed && styles.triggerPressed,
      ]}
    >
      <GearIcon size={compact ? 16 : 17} />
      {iconOnly ? null : <Text style={[styles.triggerLabel, variant === "game" && styles.triggerLabelGame]}>Settings</Text>}
    </Pressable>
  );
}

function VolumeSlider({
  value,
  onChange,
  onRelease,
  label,
  disabled = false,
  id,
}: {
  /** 0..1 */
  value: number;
  onChange: (value: number) => void;
  onRelease?: () => void;
  label: string;
  disabled?: boolean;
  id: string;
}) {
  const widthRef = useRef(0);
  const leftRef = useRef(0);
  const trackRef = useRef<React.ComponentRef<typeof View>>(null);
  const percent = Math.round(value * 100);

  const measure = () => {
    const node = trackRef.current as unknown as HTMLElement | null;
    if (node && typeof node.getBoundingClientRect === "function") {
      const rect = node.getBoundingClientRect();
      leftRef.current = rect.left;
      widthRef.current = rect.width;
    }
  };

  const fromEvent = (event: GestureResponderEvent) => {
    const native = event.nativeEvent as unknown as { pageX?: number; locationX?: number };
    const width = widthRef.current;
    if (!width) return;
    const x = typeof native.pageX === "number" ? native.pageX - leftRef.current : (native.locationX ?? 0);
    onChange(Math.min(1, Math.max(0, x / width)));
  };

  const nudge = (delta: number) => onChange(Math.min(1, Math.max(0, (percent + delta) / 100)));

  const webKeys =
    Platform.OS === "web"
      ? ({
          onKeyDown: (event: KeyboardEvent) => {
            if (disabled) return;
            const key = event.key;
            let handled = true;
            if (key === "ArrowRight" || key === "ArrowUp") nudge(5);
            else if (key === "ArrowLeft" || key === "ArrowDown") nudge(-5);
            else if (key === "PageUp") nudge(10);
            else if (key === "PageDown") nudge(-10);
            else if (key === "Home") onChange(0);
            else if (key === "End") onChange(1);
            else handled = false;
            if (handled) {
              event.preventDefault();
              event.stopPropagation();
              onRelease?.();
            }
          },
        } as object)
      : {};

  return (
    <View
      ref={trackRef}
      nativeID={id}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: percent, text: `${percent}%` }}
      accessibilityState={{ disabled }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => {
        if (disabled) return;
        const action = event.nativeEvent.actionName;
        if (action !== "increment" && action !== "decrement") return;
        // VoiceOver / TalkBack swipe up or down steps the slider by 5%, staying within 0-100%.
        const stepped = Math.round((value + (action === "increment" ? 0.05 : -0.05)) * 100) / 100;
        onChange(Math.min(1, Math.max(0, stepped)));
        onRelease?.();
      }}
      // react-native-web ignores the accessibilityValue object, so mirror it for web screen readers.
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={`${percent}%`}
      focusable={!disabled}
      onLayout={(event) => {
        widthRef.current = event.nativeEvent.layout.width;
        measure();
      }}
      onStartShouldSetResponder={() => !disabled}
      onMoveShouldSetResponder={() => !disabled}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(event) => {
        measure();
        fromEvent(event);
      }}
      onResponderMove={fromEvent}
      onResponderRelease={() => onRelease?.()}
      style={[styles.sliderHit, disabled && styles.sliderDisabled]}
      {...webKeys}
    >
      <View style={styles.sliderTrack} pointerEvents="none">
        <View style={[styles.sliderTicks]} />
        <View style={[styles.sliderFill, { width: `${percent}%` }]} />
      </View>
      <View style={[styles.sliderThumb, { left: `${percent}%` }]} pointerEvents="none">
        <View style={styles.sliderThumbCore} />
      </View>
    </View>
  );
}

function VolumeRow({
  title,
  hint,
  value,
  onChange,
  onRelease,
  icon,
  action,
  dimmed = false,
  id,
}: {
  title: string;
  hint: string;
  value: number;
  onChange: (value: number) => void;
  onRelease?: () => void;
  icon: React.ReactNode;
  action?: React.ReactNode;
  dimmed?: boolean;
  id: string;
}) {
  const percent = Math.round(value * 100);
  return (
    <View style={styles.row}>
      <View style={styles.rowHead}>
        <View style={styles.rowTitle}>
          <View style={styles.rowIcon}>{icon}</View>
          <View style={{ flexShrink: 1 }}>
            <Text style={styles.rowLabel}>{title}</Text>
            <Text style={styles.rowHint}>{hint}</Text>
          </View>
        </View>
        <View style={styles.rowRight}>
          <View style={[styles.percentPill, (percent === 0 || dimmed) && styles.percentPillMuted]} nativeID={`${id}-percent`}>
            <Text style={[styles.percentText, (percent === 0 || dimmed) && styles.percentTextMuted]}>
              {dimmed ? "Muted" : `${percent}%`}
            </Text>
          </View>
          {action}
        </View>
      </View>
      <VolumeSlider id={id} label={title} value={value} onChange={onChange} onRelease={onRelease} />
      <View style={styles.scaleRow} pointerEvents="none">
        <Text style={styles.scaleText}>0</Text>
        <Text style={styles.scaleText}>50</Text>
        <Text style={styles.scaleText}>100</Text>
      </View>
    </View>
  );
}

const GRAPHICS_OPTIONS: { value: GraphicsQualityPreference; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low (Data Saver)" },
];

function GraphicsQualityRow({ compact }: { compact: boolean }) {
  const graphics = useGraphicsQuality();
  const effective = graphics.quality === "low" ? "Low" : graphics.quality === "medium" ? "Medium" : "High";
  const hint =
    graphics.preference === "auto"
      ? `Currently ${effective}, picked from your connection and device`
      : graphics.quality === "low"
        ? "Flat lobby, simpler 3D, no lobby music"
        : graphics.quality === "medium"
          ? "Lighter art and 3D, shadows on, no bloom"
          : "Full 3D models, shadows and effects";
  return (
    <View style={styles.row}>
      <View style={styles.rowHead}>
        <View style={styles.rowTitle}>
          <View style={styles.rowIcon}>
            <GraphicsIcon />
          </View>
          <View style={{ flexShrink: 1 }}>
            <Text style={styles.rowLabel}>Graphics Quality</Text>
            <Text style={styles.rowHint}>{hint}</Text>
          </View>
        </View>
      </View>
      <View style={styles.segmented} accessibilityRole="radiogroup" nativeID="settings-graphics-quality">
        {GRAPHICS_OPTIONS.map((option) => {
          const selected = graphics.preference === option.value;
          return (
            <Pressable
              key={option.value}
              onPress={() => setGraphicsQualityPreference(option.value)}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected, selected }}
              accessibilityLabel={`Graphics quality: ${option.label}`}
              nativeID={`settings-graphics-${option.value}`}
              style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.segment,
                compact && styles.segmentCompact,
                hovered && !selected && styles.segmentHover,
                selected && styles.segmentSelected,
              ]}
            >
              <Text style={[styles.segmentLabel, compact && styles.segmentLabelCompact, selected && styles.segmentLabelSelected]}>
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.graphicsNote}>
        Medium downloads smaller art and models. Low skips optional ones for slow connections or older devices.
      </Text>
    </View>
  );
}

function GraphicsIcon({ size = 18, color = GOLD_LIGHT }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M4 7h16M4 12h16M4 17h16" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
      <Circle cx={9} cy={7} r={2.2} fill="#2a1b12" stroke={color} strokeWidth={1.8} />
      <Circle cx={15} cy={12} r={2.2} fill="#2a1b12" stroke={color} strokeWidth={1.8} />
      <Circle cx={8} cy={17} r={2.2} fill="#2a1b12" stroke={color} strokeWidth={1.8} />
    </Svg>
  );
}

function AccountInfoRow({ label, value, id, action }: { label: string; value: string; id: string; action?: ReactNode }) {
  return (
    <View style={styles.accountInfoRow}>
      <Text style={styles.accountInfoLabel}>{label}</Text>
      <View style={styles.accountInfoValueGroup}>
        <Text nativeID={id} style={[styles.accountInfoValue, Platform.OS === "web" && styles.accountInfoWrap]}>{value}</Text>
        {action}
      </View>
    </View>
  );
}

/** Mounted only while full Settings is visible for this signed-in account. */
function AccountInfoDetails({ apiBase, sessionToken, accountOwnerKey, currentName }: {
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

export type NameSaveResult = { ok: boolean; message: string };

export function SettingsPanel({
  visible,
  nameOnly = false,
  gamePaused = false,
  onClose,
  currentName,
  signedIn,
  buildDetails,
  onSaveName,
  onEditGamerId,
  apiBase = "",
  sessionToken = "",
  accountOwnerKey = "",
  onAccountDeleted,
}: {
  visible: boolean;
  nameOnly?: boolean;
  gamePaused?: boolean;
  onClose: () => void;
  currentName: string;
  signedIn: boolean;
  buildDetails: React.ReactNode;
  onSaveName: (name: string) => Promise<NameSaveResult>;
  /** Signed-in players change their public name in the Gamer ID editor. */
  onEditGamerId?: () => void;
  apiBase?: string;
  sessionToken?: string;
  /** Profile progress scope, stable across a cookie-session account switch. */
  accountOwnerKey?: string;
  onAccountDeleted?: () => void;
}) {
  const audio = useAudioSettings();
  const { width, height } = useWindowDimensions();
  const compact = width < 520;
  const [draft, setDraft] = useState(currentName);
  const [nameError, setNameError] = useState("");
  const [nameStatus, setNameStatus] = useState<NameSaveResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [lastMusic, setLastMusic] = useState(audio.musicVolume > 0 ? audio.musicVolume : 1);
  const testTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (visible) {
      setDraft(currentName);
      setNameError("");
      setNameStatus(null);
    }
  }, [visible, currentName]);

  useEffect(() => {
    if (audio.musicVolume > 0) setLastMusic(audio.musicVolume);
  }, [audio.musicVolume]);

  useEffect(() => () => {
    if (testTimer.current) clearTimeout(testTimer.current);
  }, []);

  const musicSilent = audio.musicVolume === 0;

  function toggleMusicMute() {
    // Music is off exactly when Music volume is 0; unmuting restores the last level above 0.
    setMusicVolume(musicSilent ? lastMusic : 0);
  }

  function changeMusic(value: number) {
    setMusicVolume(value);
  }

  function changeGame(value: number) {
    setGameVolume(value);
  }

  function previewGame() {
    if (testTimer.current) clearTimeout(testTimer.current);
    testTimer.current = setTimeout(() => playTestSound(), 120);
  }

  async function saveName() {
    const problem = playerNameProblem(draft);
    if (problem) {
      setNameError(problem);
      setNameStatus(null);
      return;
    }
    const next = cleanPlayerName(draft);
    setSaving(true);
    try {
      const result = await onSaveName(next);
      setDraft(next);
      setNameStatus(result);
      if (nameOnly && result.ok) onClose();
    } finally {
      setSaving(false);
    }
  }

  const unchanged = cleanPlayerName(draft) === currentName && Boolean(currentName);

  const nameForm = (
    <>
      <View style={[styles.nameRow, compact && styles.nameRowCompact]}>
        <View style={styles.nameInputWrap}>
          <TextInput
            nativeID="settings-name-input"
            autoFocus={nameOnly}
            selectTextOnFocus={nameOnly}
            accessibilityLabel="Player name"
            value={draft}
            onChangeText={(value) => {
              setDraft(value);
              if (nameError) setNameError("");
              if (nameStatus) setNameStatus(null);
            }}
            onSubmitEditing={() => void saveName()}
            returnKeyType="done"
            maxLength={PLAYER_NAME_MAX}
            placeholder="Enter a name"
            placeholderTextColor="#8d7564"
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.nameInput, Boolean(nameError) && styles.nameInputError]}
          />
          <Text style={styles.counter}>
            {draft.length}/{PLAYER_NAME_MAX}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Save name"
          nativeID="settings-name-save"
          disabled={saving || unchanged}
          onPress={() => void saveName()}
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
            styles.saveButton,
            compact && styles.saveButtonCompact,
            (saving || unchanged) && styles.saveButtonDisabled,
            hovered && !(saving || unchanged) && styles.saveButtonHover,
            pressed && styles.triggerPressed,
          ]}
        >
          <Text style={styles.saveLabel}>{saving ? "Saving…" : "Save"}</Text>
        </Pressable>
      </View>
      {nameError ? (
        <Text style={styles.error} nativeID="settings-name-status">
          {nameError}
        </Text>
      ) : nameStatus ? (
        <View style={styles.statusRow} nativeID="settings-name-status">
          {nameStatus.ok ? <CheckIcon /> : null}
          <Text style={nameStatus.ok ? styles.success : styles.error}>{nameStatus.message}</Text>
        </View>
      ) : (
        <Text style={styles.nameNote}>Up to {PLAYER_NAME_MAX} characters: letters, numbers, spaces, _ and -.</Text>
      )}
    </>
  );

  if (nameOnly) {
    return (
      <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
        <View style={styles.backdrop}>
          <PanelBackdrop onClose={onClose} />
          <View style={[styles.card, { maxHeight: "100%", paddingTop: 12, paddingHorizontal: 12 }]} accessibilityViewIsModal>
            <PanelHeader label="Close guest name editor" onClose={onClose}>
              <Text accessibilityRole="header" style={styles.title}>Edit guest name</Text>
            </PanelHeader>
            <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
              <Text style={styles.rowHint}>Use a nickname. It may appear on public leaderboards.</Text>
              {nameForm}
              <Pressable accessibilityRole="button" onPress={onClose} style={styles.cancelName}>
                <Text style={styles.rowLabel}>Cancel</Text>
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </Modal>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="fade" accessibilityLabel="Settings" onRequestClose={onClose}>
      <Pressable
        style={styles.backdrop}
        onPress={onClose}
        // Pointer-only dismiss layer: not a tab stop and hidden from assistive tech, which use
        // the labelled Close button or Escape instead (WCAG 4.1.2).
        accessible={false}
        // null omits tabindex entirely, so neither Tab nor the dialog's initial focus lands here.
        tabIndex={null as unknown as undefined}
        nativeID="settings-backdrop"
      >
        <Pressable
          style={[styles.card, compact && styles.cardCompact, { maxHeight: Math.max(0, height - (compact ? 24 : 48)) }]}
          onPress={(event) => event.stopPropagation()}
          // Only stops backdrop clicks; the card itself is not a control, so keep it out of the Tab order.
          tabIndex={null as unknown as undefined}
          nativeID="settings-panel"
          accessibilityViewIsModal
        >
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <View style={styles.headerGear}>
                <GearIcon size={22} />
              </View>
              <View>
                <Text style={styles.title}>Settings</Text>
                <Text style={styles.subtitle}>Sound, graphics and player</Text>
              </View>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close settings"
              nativeID="settings-close"
              onPress={onClose}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.closeButton,
                hovered && styles.closeHover,
                pressed && styles.triggerPressed,
              ]}
            >
              <CloseIcon />
            </Pressable>
          </View>
          <View style={styles.goldLine} />
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            {gamePaused ? <Text style={styles.gamePaused}>Ⅱ Game paused</Text> : null}
            <View style={styles.section}>
              <Text style={styles.sectionLabel}>BUILD INFORMATION</Text>
              {buildDetails}
            </View>
            <View style={styles.section}>
              <Text style={styles.sectionLabel}>AUDIO</Text>
              <VolumeRow
                id="settings-music"
                title="Music volume"
                hint={musicSilent ? "Music is switched off" : "Lobby and in-game background music"}
                value={audio.musicVolume}
                onChange={changeMusic}
                dimmed={musicSilent}
                icon={<MusicNoteIcon muted={musicSilent} />}
                action={
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={musicSilent ? "Unmute music" : "Mute music"}
                    nativeID="settings-music-mute"
                    onPress={toggleMusicMute}
                    style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                      styles.iconButton,
                      musicSilent && styles.iconButtonMuted,
                      hovered && styles.iconButtonHover,
                      pressed && styles.triggerPressed,
                    ]}
                  >
                    <SpeakerIcon size={18} level={audio.musicVolume} muted={musicSilent} />
                  </Pressable>
                }
              />
              <View style={styles.divider} />
              <VolumeRow
                id="settings-game"
                title="Game volume"
                hint="Sound effects in every game"
                value={audio.gameVolume}
                onChange={changeGame}
                onRelease={previewGame}
                icon={<GamepadIcon />}
                action={
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Play test sound"
                    nativeID="settings-test-sound"
                    onPress={() => playTestSound()}
                    style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                      styles.testButton,
                      hovered && styles.iconButtonHover,
                      pressed && styles.triggerPressed,
                    ]}
                  >
                    <SpeakerIcon size={15} level={audio.gameVolume} />
                    <Text style={styles.testLabel}>Test</Text>
                  </Pressable>
                }
              />
            </View>

            <View style={styles.section}>
              <Text style={styles.sectionLabel}>GRAPHICS</Text>
              <GraphicsQualityRow compact={compact} />
            </View>

            <View style={styles.section}>
              <Text style={styles.sectionLabel}>PLAYER</Text>
              <View style={styles.accountInfoBlock} nativeID="settings-account-info">
                <Text style={styles.accountInfoHeading} accessibilityRole="header">Account Info</Text>
                <View style={styles.rowHead}>
                  <View style={styles.rowTitle}>
                    <View style={styles.rowIcon}>
                      <PersonIcon />
                    </View>
                    <View style={{ flexShrink: 1 }}>
                      <Text style={styles.rowLabel}>{signedIn ? "Gamer ID" : "Player name"}</Text>
                      <Text style={styles.rowHint} nativeID="account-info-gamer-id">
                        {currentName ? `Playing as ${currentName}` : "No name yet"}
                        {signedIn ? " · saved to your account" : ""}
                      </Text>
                    </View>
                  </View>
                </View>
                {signedIn ? (
                  <Pressable
                    accessibilityRole="button"
                    nativeID="settings-gamer-id"
                    onPress={onEditGamerId}
                    style={({ pressed }) => [styles.saveButton, pressed && styles.triggerPressed]}
                  >
                    <Text style={styles.saveLabel}>Change Gamer ID</Text>
                  </Pressable>
                ) : nameForm}
                <AccountInfoRow label="Account type" value={signedIn ? "Registered player" : "Guest player"} id="account-info-type" />
                {visible && signedIn && sessionToken && accountOwnerKey ? (
                  <AccountInfoDetails
                    key={accountOwnerKey}
                    apiBase={apiBase}
                    sessionToken={sessionToken}
                    accountOwnerKey={accountOwnerKey}
                    currentName={currentName}
                  />
                ) : null}
              </View>
              <AccountDataSection
                visible={visible}
                signedIn={signedIn}
                apiBase={apiBase}
                sessionToken={sessionToken}
                onDeleted={() => onAccountDeleted?.()}
              />
            </View>
            <View style={styles.section} nativeID="settings-age-guidance">
              <Text style={styles.sectionLabel} accessibilityRole="header">AGE &amp; PARENTS</Text>
              <Text style={styles.ageNote}>
                Account sign-in is for players aged 13 or older, or younger players with a parent or guardian&apos;s permission. Younger players can play as a guest.
              </Text>
              <Text style={styles.ageNote}>
                Guest play does not ask for personal information. Please use a nickname, not your real name: player names can appear on public leaderboards.
              </Text>
              <Text style={styles.ageNote}>
                Parents and guardians: signed-in players can download or delete account data in Settings → Player. You can also open Send feedback and choose the Privacy category.
              </Text>
            </View>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  gamePaused: { alignSelf: "flex-start", color: "#bdf1db", backgroundColor: "#193c31", borderRadius: 12, paddingHorizontal: 8, paddingVertical: 3, fontSize: 12, fontWeight: "800" },
  trigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#3a2418",
    borderColor: GOLD,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 6,
    paddingHorizontal: 10,
  },
  triggerGame: {
    backgroundColor: "rgba(34, 44, 71, 0.95)",
    borderColor: "rgba(255, 207, 107, 0.35)",
    borderRadius: 999,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  triggerCompact: { paddingVertical: 5, paddingHorizontal: 8 },
  triggerIconOnly: { width: 36, height: 36, paddingHorizontal: 0, paddingVertical: 0, justifyContent: "center", borderRadius: 10 },
  triggerHover: { borderColor: GOLD_LIGHT, backgroundColor: "#4a2e1e" },
  triggerPressed: { opacity: 0.82, transform: [{ scale: 0.98 }] },
  triggerLabel: { color: CREAM, fontWeight: "700", fontSize: 14 },
  triggerLabelGame: { fontSize: 14 },

  backdrop: {
    flex: 1,
    backgroundColor: "rgba(14, 7, 4, 0.76)",
    justifyContent: "center",
    alignItems: "center",
    padding: 12,
  },
  card: {
    width: "100%",
    maxWidth: 480,
    borderRadius: 20,
    borderWidth: 1.5,
    borderColor: "rgba(240, 195, 106, 0.75)",
    backgroundColor: "#1d120b",
    overflow: "hidden",
    shadowColor: "#000",
    shadowOpacity: 0.55,
    shadowRadius: 28,
    shadowOffset: { width: 0, height: 14 },
    elevation: 16,
  },
  cardCompact: { borderRadius: 18 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 14,
    backgroundColor: "#2a1a10",
  },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 12 },
  headerGear: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(240, 195, 106, 0.12)",
    borderWidth: 1,
    borderColor: "rgba(240, 195, 106, 0.55)",
  },
  title: { color: GOLD_LIGHT, fontSize: 24, fontWeight: "900", letterSpacing: 0.4 },
  subtitle: { color: "#cbb8a4", fontSize: 13, marginTop: 1 },
  closeButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "rgba(240, 195, 106, 0.4)",
    backgroundColor: "rgba(0, 0, 0, 0.25)",
  },
  closeHover: { borderColor: GOLD_LIGHT, backgroundColor: "rgba(240, 195, 106, 0.14)" },
  goldLine: { height: 2, backgroundColor: "rgba(240, 195, 106, 0.55)" },
  body: { padding: 16, gap: 14 },
  section: {
    backgroundColor: "rgba(42, 27, 18, 0.92)",
    borderWidth: 1,
    borderColor: "rgba(122, 80, 48, 0.8)",
    borderRadius: 16,
    padding: 14,
    gap: 10,
  },
  sectionLabel: { color: GOLD, fontSize: 11, fontWeight: "800", letterSpacing: 1.6 },
  row: { gap: 4 },
  rowHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  rowTitle: { flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 1 },
  rowIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(240, 195, 106, 0.1)",
    borderWidth: 1,
    borderColor: "rgba(240, 195, 106, 0.28)",
  },
  rowLabel: { color: CREAM, fontSize: 16, fontWeight: "800" },
  rowHint: { color: "#cbb8a4", fontSize: 12, marginTop: 1 },
  rowRight: { flexDirection: "row", alignItems: "center", gap: 8 },
  percentPill: {
    minWidth: 54,
    alignItems: "center",
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: 999,
    backgroundColor: "rgba(240, 195, 106, 0.14)",
    borderWidth: 1,
    borderColor: "rgba(240, 195, 106, 0.45)",
  },
  percentPillMuted: { backgroundColor: "rgba(255, 155, 122, 0.1)", borderColor: "rgba(255, 155, 122, 0.4)" },
  percentText: { color: GOLD_LIGHT, fontWeight: "800", fontSize: 13, fontVariant: ["tabular-nums"] },
  percentTextMuted: { color: "#ffb59c" },
  iconButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "rgba(240, 195, 106, 0.45)",
    backgroundColor: "rgba(0, 0, 0, 0.22)",
  },
  iconButtonMuted: { borderColor: "rgba(255, 155, 122, 0.55)" },
  iconButtonHover: { borderColor: GOLD_LIGHT, backgroundColor: "rgba(240, 195, 106, 0.14)" },
  testButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 34,
    paddingHorizontal: 10,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: "rgba(240, 195, 106, 0.45)",
    backgroundColor: "rgba(0, 0, 0, 0.22)",
  },
  testLabel: { color: CREAM, fontWeight: "700", fontSize: 12 },
  divider: { height: 1, backgroundColor: "rgba(122, 80, 48, 0.6)", marginVertical: 4 },
  sliderHit: {
    height: 34,
    justifyContent: "center",
    marginHorizontal: 11,
    marginTop: 4,
    cursor: "pointer",
  } as object,
  sliderDisabled: { opacity: 0.6 },
  sliderTrack: {
    height: 8,
    borderRadius: 999,
    backgroundColor: "rgba(8, 5, 3, 0.75)",
    borderWidth: 1,
    borderColor: "rgba(240, 195, 106, 0.28)",
    overflow: "hidden",
  },
  sliderTicks: { position: "absolute", left: "50%", top: 0, bottom: 0, width: 1, backgroundColor: "rgba(240, 195, 106, 0.25)" },
  sliderFill: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    borderRadius: 999,
    backgroundColor: "#e8a33d",
    backgroundImage: "linear-gradient(90deg, #c9741f 0%, #f0c36a 60%, #ffe2a8 100%)",
  } as object,
  sliderThumb: {
    position: "absolute",
    width: 22,
    height: 22,
    marginLeft: -11,
    borderRadius: 11,
    backgroundColor: "#fff4dc",
    borderWidth: 2,
    borderColor: "#d98a2b",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOpacity: 0.45,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
  sliderThumbCore: { width: 8, height: 8, borderRadius: 4, backgroundColor: "#e8a33d" },
  scaleRow: { flexDirection: "row", justifyContent: "space-between", marginHorizontal: 8 },
  scaleText: { color: "#9d8773", fontSize: 10, fontWeight: "700" },
  segmented: {
    flexDirection: "row",
    gap: 4,
    padding: 4,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(240, 195, 106, 0.35)",
    backgroundColor: "rgba(8, 5, 3, 0.6)",
    marginTop: 4,
  },
  segment: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 9,
    paddingHorizontal: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "transparent",
  },
  segmentCompact: { paddingHorizontal: 4, paddingVertical: 9 },
  segmentHover: { backgroundColor: "rgba(240, 195, 106, 0.1)" },
  segmentSelected: {
    backgroundColor: "#e8772e",
    borderColor: "#ffd18a",
    shadowColor: "#e8772e",
    shadowOpacity: 0.45,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
  segmentLabel: { color: "#d8c4ae", fontSize: 13, fontWeight: "800" },
  segmentLabelCompact: { fontSize: 12 },
  segmentLabelSelected: { color: "#1b0f06", fontWeight: "900" },
  graphicsNote: { color: "#9d8773", fontSize: 12, marginTop: 2 },
  cancelName: { alignItems: "center", justifyContent: "center", minHeight: 44 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 2 },
  nameRowCompact: { flexDirection: "row" },
  nameInputWrap: { flex: 1, position: "relative", justifyContent: "center" },
  nameInput: {
    borderColor: "rgba(240, 195, 106, 0.45)",
    borderWidth: 1,
    borderRadius: 12,
    paddingLeft: 12,
    paddingRight: 52,
    paddingVertical: 11,
    color: CREAM,
    fontSize: 16,
    fontWeight: "600",
    backgroundColor: "rgba(8, 5, 3, 0.6)",
  },
  nameInputError: { borderColor: "#f0a8a0" },
  counter: { position: "absolute", right: 10, color: "#9d8773", fontSize: 11, fontWeight: "700" },
  saveButton: {
    minWidth: 84,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 12,
    backgroundColor: "#e8772e",
    borderWidth: 1,
    borderColor: "#ffd18a",
  },
  saveButtonCompact: { minWidth: 72, paddingHorizontal: 14 },
  saveButtonHover: { backgroundColor: "#f28a3f" },
  saveButtonDisabled: { opacity: 0.5 },
  saveLabel: { color: "#1b0f06", fontWeight: "900", fontSize: 15 },
  accountInfoBlock: { gap: 10 },
  accountInfoHeading: { color: GOLD, fontSize: 13, fontWeight: "800", letterSpacing: 0.4 },
  accountInfoRow: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 10 },
  accountInfoLabel: { color: "#cbb8a4", fontSize: 12, flexShrink: 1, maxWidth: "45%" },
  accountInfoValueGroup: { flex: 1, minWidth: 0, alignItems: "flex-end", gap: 4 },
  accountInfoValue: { color: CREAM, fontSize: 13, fontWeight: "700", textAlign: "right", maxWidth: "100%" },
  accountInfoWrap: { overflowWrap: "anywhere" } as object,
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
  statusRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  success: { color: "#9be7b0", fontWeight: "700" },
  error: { color: "#f0a8a0" },
  nameNote: { color: "#9d8773", fontSize: 12 },
  ageNote: { color: "#cbb8a4", fontSize: 12.5, lineHeight: 18 },
});
