import { BuildBadge, BuildDetails, clientBuild, useBuildInfo } from "./src/BuildInfo";
import { HoopsControls } from "./src/HoopsControls";
import { BoostBar } from "./src/boosts/BoostBar";
import { describeSpend, type BoostSpend } from "./src/boosts/catalog";
import { BoostWalletContext, useBoosts } from "./src/boosts/useBoosts";
import { StatusBar } from "expo-status-bar";
import { type ComponentRef, useCallback, useEffect, useRef, useState } from "react";
import {
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import Svg, { Path } from "react-native-svg";
import { apiRequest, clientPlatform, defaultApiBase, feedbackCharacterCount, feedbackSubmitErrorMessage, resolveApiBase } from "./src/api";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { finishSignOut, PENDING_SIGN_OUT } from "./src/signOut";
import { ArenaCoin, ArenaCurrencyAmount } from "./src/ArenaCoin";
import { LazyArenaShop as ArenaShop } from "./src/shop/LazyArenaShop";
import { loadOrCreateGuestId, newGuestUuid } from "./src/guest";
import { guestTransferNotice } from "./src/guestTransfer";
import {
  loadProfile,
  completeWebRedirectSignIn,
  loadProviders,
  logoutSession,
  signInWithProvider,
  type AuthProvider,
  type AuthProviders,
  type PlayerProfile,
} from "./src/auth";
import ChallengeStorage from "@react-native-async-storage/async-storage";
import { challengeQueue, type ClubGame } from "./src/challengeQueue";
import { isCurrentLeaderboardRequest } from "./src/leaderboardRequest";
import { selectGame } from "./src/gamePerformance";

import { GameGate } from "./src/GameGate";
import { initialGameLink, rememberGameLink, replaceGameLink, useGameAvailability } from "./src/gameAvailability";
import { isPlayableGame } from "./src/gameAvailabilityModel";
import { afterPaint, createStartupRequestCache, markStartup } from "./src/startupTiming";
import { GameSessionSlot, type GameSessionStatus } from "./src/gameSessionContext";
import { LeaveGameDialog, ResumeGames, RESUME_ROW_HEIGHT, type PausedGame } from "./src/GameSessionControls";
import { PAUSED_TRAY_PADDING, pausedTray } from "./src/pausedTray";
import { OnlinePauseDialog, ParkedMatchNotice, type OnlinePauseAction, type OnlinePauseState } from "./src/OnlinePauseControls";
import { useOnlineSession, getOnlineSession, setOnlinePause, leaveMatch as leaveHyperPuck } from "./src/hyperpuck/onlineStore";
import { Court, Bullseye, GalaxyBlitz, TurboRush, CricketSmash, PenaltyKings, HyperPuck, HyperPuckV2, StrikeZone, Club, SunkenSignal, EmberCircuit, SkyboundCourier, EchoesArchive } from "./src/gameScreens";
import { GameFrame } from "./src/GameFrame";
import { useSpacebarStartReplay } from "./src/useSpacebarStartReplay";
import { GameTabs, MobileMenuContext } from "./src/GameTabs";
import {
  createPractice,
  canRetryMiss,
  retryMiss,
  HOT_HAND_SHOTS,
  nudgeMeter,
  releaseShot,
  SHOTS_PER_SESSION,
  startPractice,
  updatePractice,
  type MeterInput,
} from "./src/freeThrow";
import {
  applyCookieChoice,
  clearSessionToken,
  COOKIE_SESSION,
  loadCookieChoice,
  loadSessionToken,
  saveCookieChoice,
  saveSessionToken,
  type CookieChoice,
} from "./src/session";
import { sameAccountDataIdentity, type AccountDataIdentity } from "./src/accountData";
import { clearPlayerPreferences, rememberGuestChoice, loadPendingShots, loadPreferences, savePendingShots, savePreferences } from "./src/storage";
import {
  CURRENCY_CODE,
  CURRENCY_NAME,
  loadWallet,
  newShotEventId,
  recordPlay,
  recordShot,
  loadBullseyeChallenges,
  loadGalaxyChallenges,
  loadTurboChallenges,
  loadBowlingChallenges,
  walletHeaders,
  type DailyChallenge,
  type ShotEvent,
  type WalletState,
} from "./src/wallet";
import { TileSnow, TITLE_RATIO, WinterArenaBackdrop, WinterArenaTrim, winterArenaLayout } from "./src/WinterArena";
import { titleArt } from "./src/winterArt";
import { LiteTileArt, LiteTitle } from "./src/LiteLobby";
import { useGraphicsQuality } from "./src/graphicsQuality";
import { LobbyMusic } from "./src/LobbyMusic";
import { PanelBackdrop, PanelHeader, PanelClose } from "./src/PanelHeader";
import { GamerIdDialog } from "./src/GamerIdDialog";
import { DeveloperButton } from "./src/dev/DeveloperButton";
import { DeveloperTools } from "./src/dev/DeveloperTools";
import * as presence from "./src/presence/presence";
import { SettingsButton, SettingsPanel, cleanPlayerName, playerNameProblem, type NameSaveResult } from "./src/SettingsPanel";
import type { GalaxyReport } from "./src/GalaxyBlitz";
import type { TurboReport } from "./src/TurboRush";
import { SCREENS, originalGame, roomRandom, type OriginalGame } from "./src/club/arenaDuel";
import { DuelBar } from "./src/club/DuelBar";
import { OpponentAction } from "./src/GameTabs";
import { QueueBadge } from "./src/club/QueueBadge";
import { JoinNotice } from "./src/club/JoinNotice";
import { matchBars } from "./src/club/layout";
import { join, useQueues, pending, clearQueues, resumeTable, resumeQueues } from "./src/club/duel";
import { HyperPuckQueueOverlay, HyperPuckQueuePill, QUEUE_PILL_ROW, useQueuePillActive } from "./src/hyperpuck/QueueOverlay";
import type { BowlingReport, BowlingResult } from "./src/bowling/StrikeZone";

const BOWLING_HOW_TO = [
  "Set your starting position, aim and hook. The dots show the ball's path, and a red dot means gutter risk.",
  "Power changes the speed and impact.",
  "Use the left and right arrow keys to aim and Space to roll, or tap the controls.",
  "A strike (X) adds your next two rolls. A spare (/) adds your next roll. The 10th frame awards bonus throws.",
  "Two players share the device and take turns after each frame.",
  "Live camera views switch during the roll. Classic follows the ball and swings right during a replay. Follow, Rail, Above, Pins and Fixed stay on one view.",
  "When a game ends, Player 1's score is saved to the Strike Zone leaderboard.",
  "Open Challenges to see today's Strike Zone challenges, which earn Arena Currency (AC). Player 1's rolls count.",
];

const TURBO_HOW_TO = [
  "You race a red sports car along a coastal road at sunset. Press Start race, then wait for the countdown.",
  "The car speeds up by itself. Steer with the left and right arrow keys or A and D, or drag on the road. On a phone, use the arrow buttons.",
  "Hold Space, Up or W (or the Boost button) to use nitro. Boosting is faster and scores double for distance.",
  "Down, S or the Brake button slows you down.",
  "Refill nitro by catching the blue bottles, or by passing close to another car.",
  "Each near miss scores points, and several in a row build a combo of up to 5 times.",
  "Near misses in a row also build a streak. From 10 in a row every point is worth 1.1 times as much, from 25 it is 1.2 times and from 100 it is 1.5 times. A crash, or 10 seconds without a near miss, ends the streak.",
  "Every kilometre is a checkpoint worth 500 points. The road gets faster and busier as you go.",
  "Watch for blinking lights: some cars change lanes.",
  "Your car survives 2 crashes. The third crash ends the run.",
  "Solo Hardcore: switch it on before you start for one life and double points. The first crash ends the run.",
  "Press P to pause. The race also pauses when you open Challenges, How to play or Feedback.",
  "Online, you and your rival race the same road for 90 seconds. Their car is blue and you drive through each other. The highest score wins.",
  "Open Challenges to see today's Turbo Rush challenges, which earn Arena Currency (AC). They are separate from the other games' challenges.",
];

const GALAXY_HOW_TO = [
  "You fly a starfighter and blast asteroids and alien fighters as they come at you. Press Launch to start.",
  "Fly with the mouse, or with the arrow keys or WASD. On a phone, drag your finger and the ship flies just above it.",
  "Hold the mouse button or Space to fire. On a phone, the ship fires while you touch the screen.",
  "Big asteroids split into two smaller ones.",
  "Alien fighters weave from side to side and shoot at you.",
  "Every third wave brings a mothership with a health bar. Keep hitting it while you dodge its volleys.",
  "Your hull takes 3 hits. After a hit, the ship blinks and is safe for a moment.",
  "Solo Hardcore: switch it on before you launch for one life and double points. One hit ends the run, and no repairs or shields drop.",
  "Catch the glowing power-ups: W is wide shot, R is rapid fire, S is a shield that absorbs one hit, and + repairs your hull.",
  "Small and large asteroids score 20 to 60, fighters 100, the mothership 1500, and clearing a wave earns a bonus.",
  "Press P to pause. The game also pauses when you open Challenges, How to play or Feedback.",
  "Open Challenges to see today's Galaxy Blitz challenges, which earn Arena Currency (AC). They are separate from the other games' challenges.",
];

const BULLSEYE_HOW_TO = [
  "You throw darts in 3D from a first-person view, with an overhand throw.",
  "Tap the board to throw, or move the mouse to aim. Your hand sways a little, and a red laser runs from the dart to the spot you are aiming at. The mouse cursor is hidden while it is over the play area.",
  "Throw with the Throw dart button, the Space bar, or by clicking the board.",
  "After each throw, the camera follows the dart and zooms in on where it lands.",
  "A dart that misses the board hits the wall or cabinet and falls to the floor.",
  "A bullseye makes the dart's fins come off like rocket stages separating, then they flutter down to the floor like flower petals. The camera stays zoomed in so you can watch it slowly.",
  "There are no doubles or triples. Every segment scores its face value.",
  "The bullseye is worth 50. The outer bull around it is worth only 7, so going for the bullseye is a gamble.",
  "You get 5 darts per game. The goal is the highest total score.",
  "Open Challenges to see today's Bullseye challenges, which earn Arena Currency (AC). They are separate from the Fast Hoops challenges.",
];

const BASKETBALL_HOW_TO = [
  "You shoot free throws in 3D from a first-person view, holding the ball in your own arms. A game is 10 free throws.",
  "Press Lock power (or Space or Enter) to lock the power meter when its marker is in the green zone.",
  "Then press Shoot (or Space or Enter) to lock the accuracy meter when its marker is in the green zone and release the ball.",
  "Tap the arrows to adjust aim or hold to keep moving. On a keyboard, use the arrow keys or A and D. The hoop moves to a new spot in the lane before each shot.",
  "Power matters: too little and the ball falls short of the hoop, far too much and it bounces off the backboard.",
  "After you shoot, the camera follows the ball to the hoop, then returns to you for the next shot.",
  "The ball has to come down through the rim to count as a make. Your score is how many of the 10 shots you make.",
  "The floor has a three-point line, but every make counts the same.",
  "After three makes in a row, the ball catches fire, and the fire grows a little with each further make. A miss puts it out.",
  "Makes bring confetti and a cheering crowd. When the game ends, the Game over screen shows your makes and saves your score to the leaderboard.",
  "Open Challenges to see today's daily challenges, which earn Arena Currency (AC). Progress counts across your games for the day.",
];

const PENALTY_HOW_TO = [
  "You take a shootout of 10 penalties against a 3D keeper.",
  "Hold and drag on the pitch to draw your shot. A curved line curls the ball. Draw again to replace it.",
  "Then press SHOOT or Space while the power needle is in the green zone.",
  "Each goal scores 100 points, plus bonuses for placing it wide or high.",
  "Hit the crown target in the goal for 150 extra points.",
  "Goals in a row add a streak bonus of up to 100 points. A save or a miss resets the streak.",
  "When the shootout ends, your score is saved to the Penalty Kings leaderboard.",
  "Open Challenges to see today's Penalty Kings challenges, which earn Arena Currency (AC).",
];

// Titles, How to play text and leaderboard notes for the games whose screens this file draws.
const GAME_TITLES = { game: "Fast Hoops", name: "Fast Hoops", bullseye: "Bullseye", galaxy: "Galaxy Blitz", turbo: "Turbo Rush", bowling: "Strike Zone", penalty: "Penalty Kings" } as const;
const HOW_TO = { game: BASKETBALL_HOW_TO, name: BASKETBALL_HOW_TO, bullseye: BULLSEYE_HOW_TO, galaxy: GALAXY_HOW_TO, turbo: TURBO_HOW_TO, bowling: BOWLING_HOW_TO, penalty: PENALTY_HOW_TO } as const;
const LEADERBOARDS = {
  game: { key: "basketball", note: "A session is 10 free throws." },
  name: { key: "basketball", note: "A session is 10 free throws." },
  bullseye: { key: "bullseye", note: "A game is 5 darts." },
  galaxy: { key: "galaxy_blitz", note: "Each score is one flight." },
  turbo: { key: "turbo_rush", note: "Each score is one race." },
  bowling: { key: "strike_zone", note: "A game is 10 frames." },
} as const;

type LeaderboardEntry = {
  rank: number;
  player_name: string;
  score: number;
  platform: string;
  created_at: string;
};

type StoryScreen = "sunken" | "ember" | "skybound" | "archive";
function isStoryScreen(screen: string): screen is StoryScreen { return screen === "sunken" || screen === "ember" || screen === "skybound" || screen === "archive"; }
const STORY_SCREENS = {sunken: SunkenSignal, ember: EmberCircuit, skybound: SkyboundCourier, archive: EchoesArchive};
const STORY_HOW_TO = ["Choose Start story or Continue story. Each chapter explains its mission and controls.", "Finish the objective to unlock the next chapter. Failed attempts can be retried without losing earlier progress.", "Completed chapters can be replayed. Your checkpoints are saved on this device for the current player, not shared between devices."];
type Screen = StoryScreen | "arena" | "name" | "game" | "bullseye" | "galaxy" | "turbo" | "bowling" | "cricket" | "penalty" | "hyperpuck" | "hyperpuckv2" | "club";
type GameScreen = Exclude<Screen, "arena" | "name">;
const EMPTY_FEEDBACK_MESSAGE = "Please enter a message.";

type FeedbackSource = "arena" | "game";

const feedbackTypes = {
  bug: "Bug report", ui: "UI bug", gameplay: "Gameplay", feature: "New feature",
  accessibility: "Accessibility", performance: "Performance", security: "Security bug",
  privacy: "Privacy", compliance: "Compliance", operations: "Operations",
} as const;
const priorities = { P0: "Critical", P1: "High", P2: "Medium", P3: "Low" } as const;
type FeedbackKind = keyof typeof feedbackTypes;
type FeedbackPriority = keyof typeof priorities;
const feedbackStates = {
  open: "Open", in_progress: "In progress", fixed: "Fixed · PR submitted",
  deployed: "Deployed", closed: "Closed",
};
type ArenaTileLayout = ReturnType<typeof winterArenaLayout>;

type FeedbackItem = {
  id: number;
  kind: FeedbackKind;
  priority: FeedbackPriority;
  message: string;
  reporter: string;
  platform: string;
  source: FeedbackSource;
  reported_game?: string | null;
  status: keyof typeof feedbackStates;
  pr_details: string | null;
  implementation: string | null;
};

function gameId(slug: string) {
  if (slug === "penalty-kings") return "penalty";
  if (slug === "cricket-smash") return "cricket";
  return slug.replace(/-/g,"_");
}

/** Lobby games in their fixed slot order. */
const ARENA_CARDS = [
  { title: "Fast Hoops", slug: "basketball", tag: "BASKETBALL", image: require("./assets/arena/fast-hoops.webp"), thumb: require("./assets/arena/medium/fast-hoops.webp") },
  { title: "Bullseye", slug: "bullseye", tag: "DARTS", image: require("./assets/arena/bullseye.webp"), thumb: require("./assets/arena/medium/bullseye.webp") },
  { title: "Galaxy Blitz", slug: "galaxy-blitz", tag: "SPACE SHOOTER", image: require("./assets/arena/galaxy-blitz.webp"), thumb: require("./assets/arena/medium/galaxy-blitz.webp") },
  { title: "Turbo Rush", slug: "turbo-rush", tag: "RACING", image: require("./assets/arena/turbo-rush.webp"), thumb: require("./assets/arena/medium/turbo-rush.webp") },
  { title: "Penalty Kings", slug: "penalty-kings", tag: "FOOTBALL", image: require("./assets/arena/penalty-kings.webp"), thumb: require("./assets/arena/medium/penalty-kings.webp") },
  { title: "Strike Zone", slug: "strike-zone", tag: "BOWLING", image: require("./assets/arena/strike-zone.webp"), thumb: require("./assets/arena/medium/strike-zone.webp") },
  { title: "Cricket Smash", slug: "cricket-smash", tag: "CRICKET", image: require("./assets/arena/cricket-smash.webp"), thumb: require("./assets/arena/medium/cricket-smash.webp") },
  { title: "Hyper Puck", slug: "hyper-puck", tag: "AIR HOCKEY", image: require("./assets/arena/hyper-puck.webp"), thumb: require("./assets/arena/medium/hyper-puck.webp") },
  { title: "Hyper Puck V2", slug: "hyper-puck-v2", tag: "AIR HOCKEY", image: require("./assets/arena/hyper-puck-v2.webp"), thumb: require("./assets/arena/medium/hyper-puck-v2.webp") },
  { club: "pool" as const, title: "Pool Masters", slug: "pool-masters", tag: "8-BALL", image: require("./assets/arena/pool-masters.webp"), thumb: require("./assets/arena/medium/pool-masters.webp") },
  { club: "spin" as const, title: "Spin Clash", slug: "spin-clash", tag: "TABLE TENNIS", image: require("./assets/arena/spin-clash.webp"), thumb: require("./assets/arena/medium/spin-clash.webp") },
  { club: "arrow" as const, title: "Arrow Legends", slug: "arrow-legends", tag: "ARCHERY", image: require("./assets/arena/arrow-legends.webp"), thumb: require("./assets/arena/medium/arrow-legends.webp") },
  { club: "golf" as const, title: "Mini Golf Paradise", slug: "mini-golf-paradise", tag: "MINI GOLF", image: require("./assets/arena/mini-golf-paradise.webp"), thumb: require("./assets/arena/medium/mini-golf-paradise.webp") },
  { story: "sunken" as const, title: "Sunken Signal", slug: "sunken-signal", tag: "DEEP SEA STORY", image: require("./assets/arena/sunken-signal.webp"), thumb: require("./assets/arena/medium/sunken-signal.webp") },
  { story: "ember" as const, title: "Ember Circuit", slug: "ember-circuit", tag: "PUZZLE STORY", image: require("./assets/arena/ember-circuit.webp"), thumb: require("./assets/arena/medium/ember-circuit.webp") },
  { story: "skybound" as const, title: "Skybound Courier", slug: "skybound-courier", tag: "FLIGHT STORY", image: require("./assets/arena/skybound-courier.webp"), thumb: require("./assets/arena/medium/skybound-courier.webp") },
  { story: "archive" as const, title: "Echoes of the Archive", slug: "echoes-archive", tag: "MYSTERY STORY", image: require("./assets/arena/echoes-archive.webp"), thumb: require("./assets/arena/medium/echoes-archive.webp") },
];

const ARENA_GAME_SLUGS = ARENA_CARDS.map(card => card.slug);

/** Gives the web stylesheet a stable hook (data-part) on a lobby element. */
function part(name: string): object {
  return { dataSet: { part: name } };
}

// Use the same mode names in the lobby and on small touch screens.
const MULTIPLAYER: Record<string, "Live 1v1" | "2P Turns" | "2P Duel"> = {
  hyper_puck: "Live 1v1", spin_clash: "Live 1v1", pool_masters: "2P Turns",
  strike_zone: "2P Turns", bullseye: "2P Turns", cricket: "2P Turns", penalty: "2P Turns",
  basketball: "2P Duel", galaxy_blitz: "2P Duel", turbo_rush: "Live 1v1",
  arrow_legends: "2P Duel", mini_golf_paradise: "2P Duel",
};

/** Keep every tile and its accessible label mounted, but do not request offscreen web artwork. */
function LobbyTileArt({ source }: { source: number }) {
  const host = useRef<ComponentRef<typeof View>>(null);
  const [loaded, setLoaded] = useState(() =>
    Platform.OS !== "web" || typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (loaded) return;
    // React Native Web exposes the host DOM node on the View ref.
    const element = host.current as unknown as Element | null;
    if (typeof Element === "undefined" || !(element instanceof Element)) {
      setLoaded(true);
      return;
    }
    // Observe within the lobby's own scroll area, not the outer window.
    // Once requested, retain the art across scrolls; its absolute wrapper never changes size.
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setLoaded(true);
        observer.disconnect();
      }
    }, { root: element.closest("#arena-lobby") });
    observer.observe(element);
    return () => observer.disconnect();
  }, [loaded]);
  return (
    <View ref={host} {...part("art")} style={styles.arenaArt}>
      {loaded ? <Image source={source} resizeMode="cover" style={styles.arenaCardImage} accessibilityIgnoresInvertColors /> : null}
    </View>
  );
}

function renderArenaCard(
  { title, slug, tag, image, thumb }: (typeof ARENA_CARDS)[number],
  layout: ArenaTileLayout,
  onPress?: () => void,
  lite = false,
  medium = false,
) {
  const mode = onPress && MULTIPLAYER[gameId(slug)];
  const tint = mode === "Live 1v1" ? "#7effce" : mode === "2P Turns" ? "#ffda8f" : "#9eecff";
  const snow = ARENA_CARDS.findIndex((card) => card.title === title);
  // Wide cards spell out the genre and the play pill; phone-sized cards keep just the play disc.
  const tagFont = Math.round(Math.max(9, layout.labelFont * 0.5) * 10) / 10;
  const tagHeight = Math.round(tagFont * 1.4);
  const labelHeight = Math.round(layout.labelFont * 1.3) + layout.labelPadV + 3;
  const roomy = layout.cardWidth >= 170 && layout.cardHeight >= 120 && layout.cardHeight >= labelHeight + tagHeight + 48;
  const tight = layout.cardWidth < 116;
  const headroom = layout.cardHeight - labelHeight - (roomy ? tagHeight : 0);
  const inset = Math.round(Math.min(Math.max(layout.cardWidth * 0.035, 5), 16, Math.max(4, headroom - 30)));
  const badgeSize = Math.round(Math.min(Math.max(layout.cardWidth * 0.11, 18), 54, headroom - inset - 6));
  const badgeFont = Math.round(Math.max(9, badgeSize * 0.34) * 10) / 10;
  return (
    <Pressable
      key={title}
      nativeID={`arena-tile-${slug}`}
      accessible
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={onPress ? title : `${title}, coming soon`}
      accessibilityHint={mode ? "Multiplayer available. " + (mode === "2P Duel" ? "Paired score challenge" : mode === "2P Turns" ? "Take turns with your opponent" : "Live head-to-head") : undefined}
      onPress={onPress ? () => { selectGame(title); onPress(); } : undefined}
      style={[
        styles.arenaCard,
        {
          height: layout.cardHeight,
          borderRadius: layout.cardRadius,
          borderWidth: Platform.OS === "web" ? 0 : layout.cardBorder,
        },
      ]}
      disabled={!onPress}
      pointerEvents={onPress ? "auto" : "box-only"}
    >
      {lite ? (
        <LiteTileArt slug={slug} size={Math.round(Math.max(24, Math.min(layout.cardWidth, layout.cardHeight) * 0.42))} />
      ) : (
        <>
          <LobbyTileArt source={medium ? thumb : image} />
          <TileSnow index={snow} height={layout.snowHeight} />
        </>
      )}
      <View {...part("plate")} style={[styles.arenaCardPlate, { paddingBottom: layout.labelPadV + 3, paddingTop: layout.labelPadV * 3 }]}>
        {roomy ? (
          <Text {...part("tag")} style={[styles.arenaTagText, { fontSize: tagFont, lineHeight: tagHeight }]} numberOfLines={1}>
            {tag}
          </Text>
        ) : null}
        <Text
          {...part("name")}
          style={[styles.arenaTitleText, { fontSize: layout.labelFont, lineHeight: Math.round(layout.labelFont * 1.3) }]}
          adjustsFontSizeToFit
          minimumFontScale={0.6}
          numberOfLines={1}
        >
          {title}
        </Text>
      </View>
      {mode && (
        <View {...part("multiplayer")} pointerEvents="none" style={{
          position: "absolute", left: inset, top: inset + 2, zIndex: 5,
          flexDirection: "row", alignItems: "center", gap: tight ? 2 : 4,
          paddingHorizontal: roomy ? 8 : tight ? 3 : 6, height: roomy ? 24 : 19,
          borderRadius: 14, backgroundColor: "rgba(5,16,34,0.92)", borderWidth: 1, borderColor: tint + "85",
        }}>
          <Svg width={roomy ? 16 : tight ? 11 : 13} height={roomy ? 16 : tight ? 11 : 13} viewBox="0 0 24 24">
            <Path d="M15 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M12 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0 M16 4a3.5 3.5 0 0 1 0 7 M18 15a4 4 0 0 1 4 4v2" fill="none" stroke={tint} strokeWidth={2.3} strokeLinecap="round" />
          </Svg>
          <Text numberOfLines={1} style={{ color: tint, fontSize: roomy ? 11 : 9, fontWeight: "900", letterSpacing: 0.2 }}>{mode}</Text>
        </View>
      )}
      <View
        {...part("badge")}
        style={[
          styles.arenaBadge,
          { top: inset + 2, right: inset, height: badgeSize, borderRadius: badgeSize / 2, minWidth: badgeSize },
          roomy && { paddingHorizontal: Math.round(badgeSize * 0.38) },
        ]}
      >
        {onPress ? (
          <View
            style={{
              width: 0,
              height: 0,
              borderTopWidth: badgeSize * 0.18,
              borderBottomWidth: badgeSize * 0.18,
              borderLeftWidth: badgeSize * 0.28,
              borderTopColor: "transparent",
              borderBottomColor: "transparent",
              borderLeftColor: "#ffffff",
              marginLeft: roomy ? 0 : badgeSize * 0.06,
            }}
          />
        ) : null}
        {roomy || !onPress ? (
          <Text style={[styles.arenaBadgeText, { fontSize: badgeFont, lineHeight: Math.round(badgeFont * 1.3) }]} allowFontScaling={false}>
            {onPress ? "PLAY" : "SOON"}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}


const GAME_ROUTES = ARENA_CARDS.map((card, index) => ({
  card,
  index,
  screen: (card.story ?? (card.club ? "club" : card.slug === "hyper-puck" ? "hyperpuck" : card.slug === "hyper-puck-v2" ? "hyperpuckv2" : SCREENS[gameId(card.slug) as OriginalGame])) as GameScreen,
}));
type GameRoute = typeof GAME_ROUTES[number];
type OnlineMatch = {
  room: string;
  seat: 0 | 1;
  pause: OnlinePauseState | null;
  live: boolean;
  ended: boolean;
  opponentLeft: boolean;
  setPause?: (action: OnlinePauseAction) => Promise<void>;
  quit: () => void;
};
type LeaveRequest = { game: GameRoute; status: GameSessionStatus; online?: OnlineMatch; navigate: () => void };

function GoogleMark() {
  return (
    <Svg width={20} height={20} viewBox="0 0 48 48">
      <Path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <Path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <Path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <Path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </Svg>
  );
}

function FacebookMark() {
  return (
    <Svg width={20} height={20} viewBox="0 0 24 24">
      <Path
        fill="#ffffff"
        d="M24 12.073C24 5.405 18.627 0 12 0S0 5.405 0 12.073C0 18.1 4.388 23.094 10.125 24v-8.437H7.078v-3.49h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953h-1.513c-1.491 0-1.956.93-1.956 1.886v2.264h3.328l-.532 3.49h-2.796V24C19.612 23.094 24 18.1 24 12.073z"
      />
    </Svg>
  );
}

export default function App() {
  // Unmount all player views during sign-out and check the marker before restoring a profile.
  const [state, setState] = useState<"checking" | "ready" | "pending" | "failed" | "unavailable">("checking");
  const busy = useRef(false);

  async function checkSession(requestLogout: boolean) {
    if (busy.current) return;
    busy.current = true;
    let signingOut = requestLogout;
    try {
      if (!signingOut) {
        setState("checking");
        signingOut = (await AsyncStorage.getItem(PENDING_SIGN_OUT)) === "1";
      }
      if (signingOut) {
        setState("pending");
        await finishSignOut(
          AsyncStorage,
          async signal => {
            const base = resolveApiBase((await loadPreferences()).apiBase);
            const token = Platform.OS === "web" ? COOKIE_SESSION : await loadSessionToken(base);
            return logoutSession(base, token, signal);
          },
          async () => {
            await clearSessionToken();
            await clearPlayerPreferences();
          },
        );
      }
      setState("ready");
    } catch {
      setState(signingOut ? "failed" : "unavailable");
    } finally {
      busy.current = false;
    }
  }

  useEffect(() => { void checkSession(false); }, []);

  if (state === "checking") return <View style={styles.screen} />;
  if (state === "ready") return <Arena signOut={() => void checkSession(true)} />;
  const failed = state === "failed";
  const retry = failed || state === "unavailable";
  return (
    <View style={[styles.screen, styles.modalBackdrop]}>
      <View style={[styles.card, styles.feedbackCard]}>
        <Text accessibilityLiveRegion="polite" style={styles.cardTitle}>
          {failed ? "Sign-out incomplete" : state === "unavailable" ? "Session unavailable"
            : "Signing out…"}
        </Text>
        {retry && <>
          <Text style={styles.copy} accessibilityRole="alert">
            {failed ? "Your account is hidden here, but your session may still be active. Reconnect and retry before leaving this device."
              : "Check that device storage is available and try again."}
          </Text>
          <Pressable accessibilityRole="button" style={styles.primaryButton} onPress={() => void checkSession(failed)}>
            <Text style={styles.primaryLabel}>{failed ? "Retry sign-out" : "Retry"}</Text>
          </Pressable>
        </>}
      </View>
    </View>
  );
}

function PencilIcon() {
  return (
    <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
      <Path d="M15 5l4 4M4 16L17 3a2.83 2.83 0 0 1 4 4L8 20l-5 1z"
        stroke="#ffd18a" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

function Arena({ signOut }: { signOut: () => void }) {
  const { low: liteLobby, medium: mediumLobby } = useGraphicsQuality();
  const practiceRef = useRef(createPractice());
  const meterInputRef = useRef<MeterInput>({
    left: false,
    right: false,
    up: false,
    down: false,
  });
  const submittedRef = useRef(false);
  const [, setFrame] = useState(0);
  const hudPhaseRef = useRef("");
  const hudShotRef = useRef(-1);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState("");
  const [apiBase, setApiBase] = useState(defaultApiBase());
  const { games: availableGames, error: availabilityError, refresh: refreshAvailability, onGameStatusChange } = useGameAvailability(apiBase, ARENA_GAME_SLUGS);
  // Give the catalogue the first network/paint opportunity. Never wait for
  // background wallet/presence work to render the actual games.
  const [backgroundStartup, setBackgroundStartup] = useState(Platform.OS !== "web");
  useEffect(() => {
    if (backgroundStartup || (!availableGames && !availabilityError)) return;
    return afterPaint(() => setBackgroundStartup(true));
  }, [backgroundStartup, availableGames, availabilityError]);
  const [pendingGameLink, setPendingGameLink] = useState(initialGameLink);
  const [unavailableGame, setUnavailableGame] = useState<string | null>(null);
  const build = useBuildInfo(apiBase);
  const [apiStatus, setApiStatus] = useState("Checking API…");
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [boardError, setBoardError] = useState(false);
  const [boardLoading, setBoardLoading] = useState(true);
  const boardReturn = useRef<"game" | "name" | "bowling" | "bullseye" | "galaxy" | "turbo">("game");
  // Monotonic id of the newest leaderboard request; older responses are dropped.
  const leaderboardRequestRef = useRef(0);
  const [screen, setScreen] = useState<Screen>("arena");
  const [leaderboardOpen, setLeaderboardOpen] = useState(false);
  const [parked, setParked] = useState<PausedGame[]>([]);
  const [leaveRequest, setLeaveRequest] = useState<LeaveRequest | null>(null);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [pauseError, setPauseError] = useState("");
  const requestedPause = useRef(false);
  const [parkedResult, setParkedResult] = useState<{ title: string; message: string } | null>(null);
  const gameStatuses = useRef(new Map<string, GameSessionStatus>());
  const trackedSoloRuns = useRef(new Map<string, { id: string; key?: number }>());
  const trackedOnlineRuns = useRef(new Map<string, { id: string; room: string }>());
  const hoopsRun = useRef<string | null>(null);
  const reportGame = useCallback((id: string, status: GameSessionStatus | null) => {
    if (!status) {
      gameStatuses.current.delete(id);
      // A session effect also cleans up immediately before publishing a changed state.
      queueMicrotask(() => {
        if (!gameStatuses.current.has(id)) trackedSoloRuns.current.delete(id);
      });
      return;
    }
    gameStatuses.current.set(id, status);
    if (status.mode !== "solo") trackedSoloRuns.current.delete(id);
    else if (Platform.OS === "web") {
      const previous = trackedSoloRuns.current.get(id);
      if (!previous || previous.key !== status.runKey) {
        trackedSoloRuns.current.set(id, { id: newGuestUuid(), key: status.runKey });
      }
    }
  }, []);
  const [prefsReady, setPrefsReady] = useState(false);
  useEffect(() => {
    if (!prefsReady || Platform.OS !== "web") return;
    try {
      if (!performance.getEntriesByName("arena:lobby:preferences").length) {
        performance.measure("arena:lobby:preferences");
      }
    } catch { /* Performance entries are optional. */ }
  }, [prefsReady]);
  const [savedName, setSavedName] = useState("");
  // Returning accounts see "Welcome back" on the Game Arena instead of the name screen.
  const [welcomeBackName, setWelcomeBackName] = useState("");
  // Web only: null until the person accepts or declines cookies, and until that choice is loaded.
  const [cookieChoice, setCookieChoice] = useState<CookieChoice>(Platform.OS === "web" ? null : "accepted");
  const [cookieChoiceLoaded, setCookieChoiceLoaded] = useState(Platform.OS !== "web");
  const [cookieSettingsOpen, setCookieSettingsOpen] = useState(false);
  const [resultOpen, setResultOpen] = useState(false);
  const [finalScore, setFinalScore] = useState("0 of 10 free throws");
  const [submitStatus, setSubmitStatus] = useState("");
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackKind, setFeedbackKind] = useState<FeedbackKind>("bug");
  const [priority, setPriority] = useState<FeedbackPriority>("P2");
  const [sendingFeedback, setSendingFeedback] = useState(false);
  const feedbackRequest = useRef(0);
  const guestFeedbackSession = useRef("");
  const feedbackInput = useRef<ComponentRef<typeof TextInput>>(null);
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [feedbackStatus, setFeedbackStatus] = useState("");
  const [feedbackContext, setFeedbackContext] = useState<{ source: FeedbackSource; game: string | null }>({ source: "arena", game: null });
  const [feedbackItems, setFeedbackItems] = useState<FeedbackItem[]>([]);
  const [feedbackListError, setFeedbackListError] = useState("");
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  // True only after "My reports" has loaded successfully at least once for this session.
  const [feedbackLoaded, setFeedbackLoaded] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  useEffect(() => { if (authReady) markStartup("auth-settled"); }, [authReady]);
  const [sessionToken, setSessionToken] = useState("");
  const [profile, setProfile] = useState<PlayerProfile | null>(null);
  const accountIdentityRef = useRef<AccountDataIdentity>({ apiBase, ownerKey: "", sessionToken });
  accountIdentityRef.current = { apiBase, ownerKey: profile?.progress_scope ?? "", sessionToken };
  // The server decides who is a developer and checks it again on every developer request.
  const isDeveloper = Platform.OS === "web" && Boolean(profile?.is_dev);
  const [developerOpen, setDeveloperOpen] = useState(false);
  useEffect(() => { if (!isDeveloper) setDeveloperOpen(false); }, [isDeveloper]);
  const providerRequests = useRef(createStartupRequestCache<AuthProviders>()).current;
  const [loginOpen, setLoginOpen] = useState(false);
  const [accountDeletedNotice, setAccountDeletedNotice] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [guestVisit, setGuestVisit] = useState(false);
  const [guestId, setGuestId] = useState("");
  const [wallet, setWallet] = useState<WalletState | null>(null);
  const [badgesOpen, setBadgesOpen] = useState(false);
  const [bullseyeChallenges, setBullseyeChallenges] = useState<DailyChallenge[]>([]);
  const [galaxyChallenges, setGalaxyChallenges] = useState<DailyChallenge[]>([]);
  const [turboChallenges, setTurboChallenges] = useState<DailyChallenge[]>([]);
  const [bowlingChallenges, setBowlingChallenges] = useState<DailyChallenge[]>([]);
  const [howToOpen, setHowToOpen] = useState(false);
  const [badgeNotice, setBadgeNotice] = useState("");
  const [settingsMode, setSettingsMode] = useState<"settings" | "guestName" | null>(null);
  const settingsOpen = settingsMode !== null;
  function setSettingsOpen(open: boolean) {
    setSettingsMode(open ? "settings" : null);
  }
  const [acInfoOpen, setAcInfoOpen] = useState(false);
  const [shopOpen, setShopOpen] = useState(false);
  const [acTermsOpen, setAcTermsOpen] = useState(false);
  useEffect(() => {
    if (!acInfoOpen) setAcTermsOpen(false);
  }, [acInfoOpen]);
  const [boostHistory, setBoostHistory] = useState<BoostSpend[]>([]);
  useEffect(() => {
    setBoostHistory([]);
    const headers = walletHeaders(sessionTokenRef.current, guestIdRef.current);
    if (!acInfoOpen || !Object.keys(headers).length) return;
    let current = true;
    void apiRequest<{ history?: BoostSpend[] }>(apiBase, "/api/wallet/boosts", { headers })
      .then(next => { if (current) setBoostHistory(next.history ?? []); })
      .catch(() => {});
    return () => { current = false; };
  }, [acInfoOpen, apiBase, sessionToken, guestId]);
  const guestIdRef = useRef("");
  const sessionTokenRef = useRef("");
  const shotQueueRef = useRef<ShotEvent[]>([]);
  const flushingShotsRef = useRef(false);
  const handledShotRef = useRef(-1);
  const [courtLoading, setCourtLoading] = useState(true);

  const practice = practiceRef.current;
  const hoopsReady = practice.phase === "ready";
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const pickingGuestName = screen === "name" && guestVisit && !savedName;
  const greetingName = guestVisit ? savedName : welcomeBackName;
  const playerLabel = guestVisit && savedName
    ? "Guest " + savedName
    : profile ? profile.display_name : "";
  // A 20-character Gamer ID and its edit button need a little more room than a guest name.
  const badgeWidth = Math.min(profile ? 260 : 200, Math.floor(windowWidth * 0.4));
  const reserveBadgeSpace = playerLabel && (Platform.OS !== "web" || windowWidth > 640)
    && windowWidth < 980 + 2 * badgeWidth;
  // Reserve the greeting row before session restoration so the lobby never shifts.
  const clubQueues = useQueues();
  const hyperPuck = useOnlineSession();
  const [clubIndex, setClubIndex] = useState(ARENA_CARDS.findIndex(card => card.slug === "pool-masters"));
  const clubCard = ARENA_CARDS[clubIndex];
  const currentGame = GAME_ROUTES.find(game => game.screen === screen && (screen !== "club" || game.index === clubIndex));
  const visibleCards = ARENA_CARDS.filter(card => availableGames?.[card.slug] === "active");
  const lobbyHasCards = visibleCards.length > 0 && screen === "arena" && pendingGameLink === null;
  useEffect(() => {
    if (Platform.OS !== "web" || !lobbyHasCards || typeof document === "undefined") return;
    let cancel: (() => void) | undefined;
    const observePaint = () => {
      cancel?.();
      if (document.visibilityState !== "visible") return;
      cancel = afterPaint(() => {
        if (document.visibilityState === "visible") markStartup("lobby-painted");
      }, null);
    };
    observePaint();
    document.addEventListener("visibilitychange", observePaint);
    return () => {
      cancel?.();
      document.removeEventListener("visibilitychange", observePaint);
    };
  }, [lobbyHasCards]);
  const visibleParked = parked.filter(saved => availableGames?.[saved.id] === "active");
  function canShowQueue(id: string) {
    const game = GAME_ROUTES.find(route => gameId(route.card.slug) === id);
    if (!game) return false;
    const status = availableGames?.[game.card.slug];
    return status === "active" || (status === "archived" && game === currentGame);
  }
  const visibleQueues = clubQueues.filter(q => canShowQueue(q.game));
  const hasQueue = visibleQueues.some(pending);
  const [queuePanel, setQueueOpen] = useState(false);
  const queueOpen = hasQueue && queuePanel;
  const duel = visibleQueues.find(q => !pending(q) && q.phase !== "end");
  const original = originalGame(screen);
  const entry = original && visibleQueues.find(q => q.game === original);
  const active = entry?.online ? entry : undefined;
  const hoops = screen === "game" ? active?.online : undefined;
  const boostWallet = {
    apiBase,
    ownerKey: sessionToken ? profile?.progress_scope ?? null : guestVisit && guestId ? "guest:" + guestId : null,
    headers: currentWalletHeaders,
    balance: wallet ? wallet.balance : null,
    setBalance: (balance: number) => setWallet(current => (current ? { ...current, balance } : current)),
    refresh: () => { void refreshWallet(); },
  };
  const boostWalletRef = useRef(boostWallet);
  boostWalletRef.current = boostWallet;
  // Fast Hoops lives in this component, above the provider, so it reads the wallet from a ref.
  const hoopsBoosts = useBoosts("basketball", boostWalletRef.current);
  const hoopsHeld = (!!hoops && (!hoops.live || !!hoops.pauseState || !!active?.finished)) || !!hoopsBoosts.pending;
  const [leaving, setLeaving] = useState(false);
  const duelIndex = ARENA_CARDS.findIndex(c => gameId(c.slug) === duel?.game);
  useEffect(() => {
    setQueueOpen(false);
    if (duelIndex < 0 || !duel || duel.phase === "waiting") return;
    const next = SCREENS[duel.game as OriginalGame];
    const transition = parkForIncoming(GAME_ROUTES[duelIndex], duel.room);
    if (transition === "cancel") duel.cancel();
    if (transition !== "show") return;
    if (next) {
      if (next === "game") {
        submittedRef.current = false;
        handledShotRef.current = -1;
        startPractice(practiceRef.current, roomRandom(duel.room!));
        setCourtLoading(true);
      }
      setScreen(next);
    } else {
      setClubIndex(duelIndex);
      setScreen("club");
    }
    setLeaving(false);
    setLeaveRequest(null);
    setLeaderboardOpen(false);
    if (next === "game") setResultOpen(false);
    setMenuOpen(false);
    setSettingsOpen(false);
    setFeedbackOpen(false);
    setLoginOpen(false);
    setHowToOpen(false);
    setBadgesOpen(false);
    setAcInfoOpen(false);
    setCookieSettingsOpen(false);
  }, [duelIndex, duel?.room]);
  const visibleGames = GAME_ROUTES.filter(game =>
    isPlayableGame(availableGames?.[game.card.slug]) &&
    (game === currentGame || parked.some(saved => saved.id === game.card.slug)));
  const currentMatch = currentGame && isPlayableGame(availableGames?.[currentGame.card.slug]) ? onlineMatch(currentGame) : undefined;
  const activeSharedPause = currentMatch?.live ? currentMatch.pause : null;
  const resumeGames = visibleParked.map<PausedGame>(saved => {
    if (!saved.onlineRoom) return saved;
    const route = GAME_ROUTES.find(game => game.card.slug === saved.id);
    const match = route && onlineMatch(route);
    if (match?.room !== saved.onlineRoom || !match.pause || match.ended) return saved;
    const opponentReady = match.pause.ready[1 - match.seat];
    return { ...saved, opponentStatus: opponentReady ? "ready" : "paused" };
  });
  useEffect(() => {
    if (!availableGames) return;
    for (const queue of clubQueues) {
      const game = GAME_ROUTES.find(route => gameId(route.card.slug) === queue.game);
      if (!game) continue;
      const availability = availableGames[game.card.slug];
      if ((availability === "suspended" && queue.phase !== "end") ||
          (availability === "archived" && game !== currentGame && pending(queue))) queue.cancel();
    }
    const puckAvailability = availableGames["hyper-puck"];
    if ((puckAvailability === "suspended" && !["idle", "over"].includes(hyperPuck.phase)) ||
        (puckAvailability === "archived" && currentGame?.screen !== "hyperpuck" && ["searching", "found"].includes(hyperPuck.phase))) {
      leaveHyperPuck();
    }
    setParked(previous => previous.some(saved => availableGames[saved.id] === "suspended")
      ? previous.filter(saved => availableGames[saved.id] !== "suspended") : previous);
    if (currentGame && availableGames[currentGame.card.slug] === "suspended") {
      setUnavailableGame(currentGame.card.title);
      setLeaveRequest(null);
      setLeaderboardOpen(false);
      setResultOpen(false);
      setScreen("arena");
      replaceGameLink(null);
    }
  }, [availableGames, currentGame, clubQueues, hyperPuck.phase]);
  useEffect(() => {
    if (pendingGameLink === null || !availableGames) return;
    const game = GAME_ROUTES.find(route => route.card.slug === pendingGameLink);
    if (!game || !isPlayableGame(availableGames[game.card.slug])) {
      setPendingGameLink(null);
      rememberGameLink(null);
      setUnavailableGame(game?.card.title ?? "This game");
      return;
    }
    if (!authReady || !prefsReady || loginOpen || screen !== "arena") return;
    setPendingGameLink(null);
    rememberGameLink(null);
    setUnavailableGame(null);
    replaceGameLink(game.card.slug);
    if (parked.some(saved => saved.id === game.card.slug)) resumeGame(game.card.slug);
    else if (game.screen === "game") openFastHoops();
    else showGame(game);
  }, [pendingGameLink, availableGames, authReady, prefsReady, loginOpen, screen]);
  useEffect(() => {
    if (screen === "arena" && pendingGameLink === null && !unavailableGame) replaceGameLink(null);
  }, [screen, pendingGameLink, unavailableGame]);
  useEffect(() => {
    if (leaveRequest?.online && currentMatch?.ended) {
      setLeaveRequest(null);
      setPauseError("");
    }
  }, [leaveRequest, currentMatch?.ended]);
  useEffect(() => {
    const finished = parked.find(saved => {
      if (!saved.onlineRoom) return false;
      const route = GAME_ROUTES.find(game => game.card.slug === saved.id);
      const match = route && onlineMatch(route);
      return match?.room === saved.onlineRoom && match.ended;
    });
    if (!finished || parkedResult) return;
    const game = GAME_ROUTES.find(route => route.card.slug === finished.id)!;
    const match = onlineMatch(game);
    setParkedResult({
      title: match?.opponentLeft ? "Opponent left" : "Match ended",
      message: match?.opponentLeft
        ? `Your opponent left ${finished.title}. You win by forfeit.`
        : `Your paused ${finished.title} match has ended.`,
    });
    setParked(previous => previous.filter(saved => saved.id !== finished.id || saved.onlineRoom !== finished.onlineRoom));
  }, [parked, parkedResult, clubQueues, hyperPuck]);

  const clubRoom = screen === "club" ? clubQueues.find(q => !pending(q) && q.game === gameId(clubCard.slug))?.room : undefined;
  // A Club match used to remount the whole game screen (and flash its loading
  // gate) when the room arrived. Keep it mounted and only reset the scroll.
  const gameScroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const shownClubRoom = useRef(clubRoom);
  useEffect(() => {
    if (shownClubRoom.current === clubRoom) return;
    shownClubRoom.current = clubRoom;
    gameScroll.current?.scrollTo({ y: 0, animated: false });
  }, [clubRoom]);
  const arenaLayout = winterArenaLayout(windowWidth, windowHeight, availableGames ? visibleCards.length : ARENA_CARDS.length);
  const titleSize = arenaLayout.titleSize;
  const [footerSize, setFooterSize] = useState({ width: 0, height: 0 });
  const tray = pausedTray({
    width: windowWidth, footerWidth: footerSize.width, footerHeight: footerSize.height,
    count: resumeGames.length, rowHeight: RESUME_ROW_HEIGHT,
  });
  const gameResumeHeight = RESUME_ROW_HEIGHT;
  const resumeWidth = Math.min(230, Math.floor((windowWidth - arenaLayout.sidePad * 2 - 10) * 0.54));
  const bars = matchBars(windowWidth, hasQueue, !!active, screen === "arena" ? arenaLayout.contentTop : undefined);
  // Over a game the Hyper Puck queue pill gets its own row so it never covers the header.
  const pillRow = useQueuePillActive() && availableGames?.["hyper-puck"] === "active" && screen !== "arena" && screen !== "hyperpuck" ? QUEUE_PILL_ROW : 0;
  // Bullseye, Galaxy Blitz, Turbo Rush and Strike Zone each keep their own daily challenges.
  const ownChallenges = screen === "bullseye" ? bullseyeChallenges : screen === "galaxy" ? galaxyChallenges : screen === "turbo" ? turboChallenges : screen === "bowling" ? bowlingChallenges : null;
  const ownName = screen === "bowling" ? "Strike Zone" : screen === "galaxy" ? "Galaxy Blitz" : screen === "turbo" ? "Turbo Rush" : "Bullseye";
  const titledScreen = isStoryScreen(screen) || screen === "club" || screen === "arena" || screen === "cricket" || screen === "hyperpuck" || screen === "hyperpuckv2" ? "game" : screen;
  const gameTitle = isStoryScreen(screen) ? currentGame?.card.title ?? "Story campaign" : GAME_TITLES[titledScreen];
  const howTo = isStoryScreen(screen) ? STORY_HOW_TO : HOW_TO[titledScreen];
  const board = LEADERBOARDS[boardReturn.current];
  const crowded = bars.height > 0 && windowWidth < (bars.beside ? 1120 : 800);
  const scrollDock = Platform.OS === "web" && screen !== "arena" && (windowWidth <= 640 || windowHeight <= 500 || crowded);
  const compactNav = scrollDock && !pickingGuestName;
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [screen, compactNav]);
  const [gamerIdEditing, setGamerIdEditing] = useState(false);
  useEffect(() => setGamerIdEditing(false), [sessionToken]);
  const gamerIdMode = !sessionToken || !profile || !authReady ? null
    : profile.needs_gamer_id ? "onboard" as const : gamerIdEditing ? "edit" as const : null;
  const paused = queueOpen || leaving || !!leaveRequest || menuOpen || howToOpen || badgesOpen
    || feedbackOpen || loginOpen || settingsOpen || acInfoOpen || shopOpen || leaderboardOpen || developerOpen
    || accountDeletedNotice || !!activeSharedPause || !!parkedResult || !!gamerIdMode;

  function observedPlaySession(): presence.ObservedPlaySession | null {
    const game = currentGame?.card.slug;
    if (!game || !isPlayableGame(availableGames?.[game])) return null;
    if (currentMatch) {
      if (!currentMatch.live || currentMatch.ended) return null;
      let run = trackedOnlineRuns.current.get(game);
      if (!run || run.room !== currentMatch.room) {
        run = { id: newGuestUuid(), room: currentMatch.room };
        trackedOnlineRuns.current.set(game, run);
      }
      return { id: run.id, active: !paused && !currentMatch.pause && !(game === "basketball" && courtLoading), mode: "1v1" };
    }
    if (game === "basketball") {
      return hoopsRun.current && !hoopsReady && !resultOpen && practice.phase !== "done"
        ? { id: hoopsRun.current, active: !paused && !courtLoading, mode: "solo" } : null;
    }
    const run = trackedSoloRuns.current.get(game);
    return run ? { id: run.id, active: !paused, mode: "solo" } : null;
  }

  // The inline Cookies prompt is not a modal. Keep the wallet usable while it is open.
  const shopBlocked = loginOpen || settingsOpen || feedbackOpen || howToOpen || badgesOpen
    || accountDeletedNotice || leaderboardOpen || developerOpen || !!leaveRequest || !!parkedResult || !!gamerIdMode;
  const otherDialogOpen = shopBlocked || shopOpen;
  useEffect(() => {
    if (otherDialogOpen) setAcInfoOpen(false);
  }, [otherDialogOpen]);
  const walletReady = Boolean(sessionToken || (guestVisit && guestId));
  const acBalance = wallet?.balance ?? 0;
  const shopOwner = sessionToken ? profile?.progress_scope : guestVisit && guestId ? "guest:" + guestId : null;
  const shopVisible = shopOpen && screen === "arena" && authReady && walletReady && !!shopOwner && !shopBlocked;
  // Incoming games and session changes must never leave a lobby purchase panel on screen.
  useEffect(() => { setShopOpen(false); }, [apiBase, shopOwner, sessionToken, guestId]);
  useEffect(() => {
    if (screen !== "arena" || shopBlocked || !walletReady) setShopOpen(false);
  }, [screen, shopBlocked, walletReady]);

  function openShop() {
    if (!authReady || !walletReady || !shopOwner || shopBlocked || screen !== "arena") return;
    setMenuOpen(false);
    setAcInfoOpen(false);
    setShopOpen(true);
  }

  function closeShop() {
    setShopOpen(false);
    void refreshWallet();
  }

  useEffect(() => {
    sessionTokenRef.current = sessionToken;
  }, [sessionToken]);

  useEffect(() => {
    guestIdRef.current = guestId;
  }, [guestId]);

  useEffect(() => {
    void loadCookieChoice().then((choice) => {
      setCookieChoice(choice);
      setCookieChoiceLoaded(true);
    });
  }, []);

  async function chooseCookies(choice: "accepted" | "declined") {
    setCookieChoice(choice);
    setCookieSettingsOpen(false);
    await saveCookieChoice(choice);
    await applyCookieChoice(apiBase, choice === "accepted");
  }

  useEffect(() => {
    void loadPreferences()
      .then(async (saved) => {
        const [token, nextGuestId] = await Promise.all([
          loadSessionToken(resolveApiBase(saved.apiBase)),
          loadOrCreateGuestId(),
        ]);
        return [saved, token, nextGuestId] as const;
      })
      .then(async ([saved, token, nextGuestId]) => {
      const resumeGuest = saved.guestChosen || Boolean(saved.name);
      setGuestId(nextGuestId);
      guestIdRef.current = nextGuestId;
      const nextApiBase = resolveApiBase(saved.apiBase);
      if (saved.name) {
        setName(saved.name);
        setSavedName(saved.name);
      }
      setApiBase(nextApiBase);
      // Back from a same-tab Google, Facebook or Apple sign-in: finish it before restoring a session.
      if (Platform.OS === "web" && typeof window !== "undefined") {
        try {
          const redirected = await completeWebRedirectSignIn(nextApiBase, nextGuestId);
          if (redirected) {
            await saveSessionToken(redirected.token);
            setSessionToken(COOKIE_SESSION);
            sessionTokenRef.current = COOKIE_SESSION;
            setProfile(redirected.player);
            setName(redirected.player.display_name);
            setSavedName(redirected.player.display_name);
            void savePreferences(redirected.player.display_name, nextApiBase.trim());
            setGuestVisit(false);
            setLoginOpen(false);
            // Drop the guest wallet shown before sign-in; the account wallet loads from the server.
            setWallet(null);
            setBadgeNotice(guestTransferNotice(redirected));
            setWelcomeBackName(redirected.new_account ? "" : redirected.player.display_name);
            setScreen("arena");
            setPrefsReady(true);
            setAuthReady(true);
            return;
          }
        } catch (error) {
          setLoginError(error instanceof Error ? error.message : "Sign-in failed. Try again.");
          setLoginOpen(true);
        }
      }
      if (token) {
        try {
          const restored = await loadProfile(nextApiBase, token);
          setSessionToken(token);
          sessionTokenRef.current = token;
          setProfile(restored);
          setName(restored.display_name);
          setSavedName(restored.display_name);
          setLoginOpen(false);
        } catch {
          await clearSessionToken();
          if (token === COOKIE_SESSION && resumeGuest) {
            continueAsGuest(saved.name);
          } else {
            setLoginOpen(true);
          }
        }
      } else if (resumeGuest) {
        continueAsGuest(saved.name);
      } else {
        setLoginOpen(true);
      }
      setPrefsReady(true);
      setAuthReady(true);
    });
  }, []);

  useEffect(() => {
    if (screen !== "game" || hoopsReady || courtLoading || hoopsHeld || paused || resultOpen) {
      return;
    }
    let frame = 0;
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      updatePractice(practiceRef.current, dt, meterInputRef.current);
      const current = practiceRef.current;
      if (current.phase === "result" && current.lastShot && handledShotRef.current !== current.shotIndex) {
        handledShotRef.current = current.shotIndex;
        if (hoops) hoops.progress(current.makes, false);
        else queueShot(Boolean(current.lastShot.made), current.shotIndex >= SHOTS_PER_SESSION - 1);
      }
      if (current.phase === "done" && !submittedRef.current) {
        submittedRef.current = true;
        if (hoops) hoops.progress(current.makes, true);
        else {
          setResultOpen(true);
          void submitFinalScore();
        }
      }
      const phaseChanged = hudPhaseRef.current !== current.phase || hudShotRef.current !== current.shotIndex;
      hudPhaseRef.current = current.phase;
      hudShotRef.current = current.shotIndex;
      if (phaseChanged) {
        if (current.phase === "flying") {
          meterInputRef.current.left = false;
          meterInputRef.current.right = false;
        }
        setFrame((value) => value + 1);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [apiBase, name, sessionToken, guestId, guestVisit, screen, paused, resultOpen, courtLoading, hoops, hoopsHeld, hoopsReady]);

  useEffect(() => {
    if (!badgeNotice) {
      return;
    }
    const timer = setTimeout(() => setBadgeNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [badgeNotice]);

  useEffect(() => {
    if (!authReady || loginOpen || !backgroundStartup) {
      return;
    }
    if (!sessionToken && !guestVisit) {
      return;
    }
    void refreshWallet();
  }, [apiBase, authReady, loginOpen, sessionToken, guestVisit, guestId, backgroundStartup]);

  useEffect(() => {
    if (!walletReady) {
      return;
    }
    void loadPendingShots<ShotEvent>().then((pending) => {
      const known = new Set(shotQueueRef.current.map((shot) => shot.event_id));
      shotQueueRef.current = [...pending.filter((shot) => shot && !known.has(shot.event_id)), ...shotQueueRef.current];
      void flushShotQueue();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walletReady, apiBase]);

  useEffect(() => {
    if (!authReady || !loginOpen) return;
    void providerRequests.get(apiBase, () => loadProviders(apiBase)).catch(() => {});
  }, [apiBase, authReady, loginOpen, providerRequests]);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") {
      return;
    }
    const heldKeys = new Set<string>();
    const readDirections = (keys: Set<string>): MeterInput => ({
      left: keys.has("ArrowLeft") || keys.has("KeyA"),
      right: keys.has("ArrowRight") || keys.has("KeyD"),
      up: keys.has("ArrowUp") || keys.has("KeyW"),
      down: keys.has("ArrowDown") || keys.has("KeyS"),
    });
    const clearMeterInput = () => {
      heldKeys.clear();
      meterInputRef.current = readDirections(heldKeys);
    };
    const typingTarget = (target: EventTarget | null) =>
      target instanceof HTMLElement && Boolean(target.closest("input, textarea, select"));
    const onKeyDown = (event: KeyboardEvent) => {
      if (hoopsReady || courtLoading || hoopsHeld || paused || screen !== "game" || resultOpen || typingTarget(event.target)) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const direction = readDirections(new Set([event.code]));
      if (Object.values(direction).some(Boolean)) {
        event.preventDefault();
        heldKeys.add(event.code);
        meterInputRef.current = readDirections(heldKeys);
        if (!event.repeat) {
          nudgeMeter(practiceRef.current, direction);
        }
        return;
      }
      if (event.code !== "Space" && event.code !== "Enter") {
        return;
      }
      if (event.target instanceof HTMLElement && event.target.closest('button,[role="button"]')) {
        return;
      }
      event.preventDefault();
      releaseShot(practiceRef.current);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (heldKeys.delete(event.code)) {
        meterInputRef.current = readDirections(heldKeys);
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
  }, [paused, screen, resultOpen, courtLoading, hoopsHeld, hoopsReady]);

  useSpacebarStartReplay(
    screen === "game" && (hoopsReady || resultOpen),
    beginPractice,
    courtLoading || paused,
  );

  function enteredUsername(): string {
    return name.trim().slice(0, 24);
  }

  function usernameProblem(value: string): string {
    if (!value) {
      return "Enter a username before playing.";
    }
    if (!/^[A-Za-z0-9 _-]+$/.test(value)) {
      return "Username may only use letters, numbers, spaces, _ and -.";
    }
    return "";
  }

  async function checkApi(isCurrent: () => boolean) {
    try {
      await apiRequest(apiBase, "/health");
      if (isCurrent()) setApiStatus("API connected");
    } catch {
      if (isCurrent()) setApiStatus("API offline — local play only");
    }
  }

  function currentWalletHeaders(): Record<string, string> {
    return walletHeaders(sessionTokenRef.current, guestIdRef.current);
  }

  function applyWallet(next: WalletState) {
    setWallet(next);
    const completed = next.newly_completed ?? [];
    if (completed.length === 1) {
      const challenge = completed[0];
      setBadgeNotice(`${challenge.name} challenge complete · +${challenge.reward_ac}`);
    } else if (completed.length > 1) {
      const earned = completed.reduce((total, challenge) => total + challenge.reward_ac, 0);
      setBadgeNotice(`${completed.map((challenge) => challenge.name).join(", ")} complete · +${earned}`);
    }
  }

  async function flushShotQueue() {
    if (flushingShotsRef.current) {
      return;
    }
    flushingShotsRef.current = true;
    try {
      while (shotQueueRef.current.length > 0) {
        const shot = shotQueueRef.current[0];
        try {
          applyWallet(await recordShot(apiBase, shot));
        } catch {
          // Keep the shot queued (for example while offline) and retry on the next shot or refresh.
          break;
        }
        shotQueueRef.current = shotQueueRef.current.filter((item) => item.event_id !== shot.event_id);
        await savePendingShots(shotQueueRef.current);
      }
    } finally {
      flushingShotsRef.current = false;
    }
  }

  function queueShot(made: boolean, sessionFinished: boolean) {
    const token = sessionTokenRef.current;
    const guestId = guestIdRef.current;
    if (!token && !guestId) {
      return;
    }
    shotQueueRef.current = [
      ...shotQueueRef.current,
      { event_id: newShotEventId(), made, session_finished: sessionFinished, token, guestId },
    ];
    void savePendingShots(shotQueueRef.current).then(() => flushShotQueue());
  }

  const [syncNotice, setSyncNotice] = useState("");
  const progressQueue = useRef<ReturnType<typeof challengeQueue> | null>(null);
  const progressQueueOwner = useRef<{ base: string; owner: string } | null>(null);
  const owner = sessionToken ? profile?.progress_scope : guestVisit && guestId ? "guest:" + guestId : null;
  useEffect(() => () => clearQueues(), [apiBase, sessionToken, guestId, owner]);
  useEffect(() => {
    if (authReady && walletReady) return resumeTable(apiBase, walletHeaders(sessionToken, guestId));
  }, [authReady, walletReady, apiBase, sessionToken, guestId]);
  useEffect(() => {
    if (Platform.OS !== "web" || !authReady || !owner || !availableGames) return;
    const available = ARENA_CARDS.filter(card => availableGames[card.slug] === "active").map(card => gameId(card.slug));
    return resumeQueues(apiBase, walletHeaders(sessionToken, guestId), owner, available, name);
  }, [authReady, owner, availableGames, apiBase, sessionToken, guestId, name]);

  useEffect(() => {
    setSyncNotice("");
    if (!owner || !authReady) return;
    const apply = { bullseye: applyBullseyeWallet, galaxy: applyGalaxyWallet,
      turbo: applyTurboWallet, bowling: applyBowlingWallet,
      "club/pool_masters": applySideWallet, "club/spin_clash": applySideWallet,
      "club/arrow_legends": applySideWallet, "club/mini_golf_paradise": applySideWallet };
    let active = true;
    const queue = challengeQueue(ChallengeStorage, apiBase, owner, async ({ game, data }) => {
      const abort = new AbortController();
      const timeout = setTimeout(() => abort.abort(), 12000);
      try {
        const result = await apiRequest<WalletState>(apiBase, "/api/wallet/" + game, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...walletHeaders(sessionToken, guestId) },
          body: JSON.stringify({ ...data, expected_scope: owner }),
          signal: abort.signal,
        });
        if (active) apply[game](result);
      } finally {
        clearTimeout(timeout);
      }
    }, setSyncNotice);
    progressQueue.current = queue;
    progressQueueOwner.current = { base: apiBase, owner };
    void queue.flush();
    const retry = setInterval(queue.flush, 15000);
    if (Platform.OS === "web") window.addEventListener("online", queue.flush);
    return () => {
      active = false;
      queue.stop();
      progressQueue.current = null;
      progressQueueOwner.current = null;
      clearInterval(retry);
      if (Platform.OS === "web") window.removeEventListener("online", queue.flush);
    };
  }, [apiBase, authReady, owner, sessionToken, guestId]);

  function reportClubResult(game: ClubGame, score: number) {
    // A child can finish during a render that changes the active wallet,
    // before the effect has replaced its previous owner's queue.
    const target = progressQueueOwner.current;
    const queue = progressQueue.current;
    if (!queue || !owner || target?.owner !== owner || target.base !== apiBase) return false;
    void queue.enqueue({
      game: `club/${game}`,
      data: { event_id: newShotEventId(), score },
    });
    return true;
  }

  // Bullseye has its own daily challenges, separate from Fast Hoops's.
  function applyBullseyeWallet(next: WalletState) {
    setBullseyeChallenges(next.challenges ?? []);
    applySideWallet(next);
  }

  // Shared by the games with their own challenges: update the balance and announce completions.
  function applySideWallet(next: WalletState) {
    setWallet((current) => (current ? { ...current, balance: next.balance } : next));
    const completed = next.newly_completed ?? [];
    if (completed.length === 1) {
      const challenge = completed[0];
      setBadgeNotice(challenge.name + " challenge complete · +" + challenge.reward_ac);
    } else if (completed.length > 1) {
      const earned = completed.reduce((total, challenge) => total + challenge.reward_ac, 0);
      setBadgeNotice(completed.map((challenge) => challenge.name).join(", ") + " complete · +" + earned);
    }
  }

  async function refreshBullseyeChallenges() {
    if (!sessionTokenRef.current && !guestIdRef.current) {
      return;
    }
    try {
      applyBullseyeWallet(await loadBullseyeChallenges(apiBase, sessionTokenRef.current, guestIdRef.current));
    } catch {
      // Keep the last Bullseye challenges if the request fails.
    }
  }

  function reportBullseyeDart(dart: { score: number; label: string }, gameFinished: boolean, gameScore: number) {
    if (gameFinished) void submitSideScore("bullseye", gameScore);
    void progressQueue.current?.enqueue({
      game: "bullseye",
      data: {
        event_id: newShotEventId(),
        score: dart.score,
        bullseye: dart.label === "Bullseye",
        game_finished: gameFinished,
        game_score: gameScore,
      },
    });
  }

  function applyGalaxyWallet(next: WalletState) {
    setGalaxyChallenges(next.challenges ?? []);
    applySideWallet(next);
  }

  async function refreshGalaxyChallenges() {
    if (!sessionTokenRef.current && !guestIdRef.current) {
      return;
    }
    try {
      applyGalaxyWallet(await loadGalaxyChallenges(apiBase, sessionTokenRef.current, guestIdRef.current));
    } catch {
      // Keep the last Galaxy Blitz challenges if the request fails.
    }
  }

  function reportGalaxyProgress(report: GalaxyReport) {
    if (report.gameFinished) void submitSideScore("galaxy_blitz", report.score);
    void progressQueue.current?.enqueue({
      game: "galaxy",
      data: {
        event_id: newShotEventId(),
        kills: report.kills,
        bosses: report.bosses,
        game_finished: report.gameFinished,
        game_score: report.score,
      },
    });
  }

  function applyTurboWallet(next: WalletState) {
    setTurboChallenges(next.challenges ?? []);
    applySideWallet(next);
  }

  async function refreshTurboChallenges() {
    if (!sessionTokenRef.current && !guestIdRef.current) {
      return;
    }
    try {
      applyTurboWallet(await loadTurboChallenges(apiBase, sessionTokenRef.current, guestIdRef.current));
    } catch {
      // Keep the last Turbo Rush challenges if the request fails.
    }
  }

  function reportTurboProgress(report: TurboReport) {
    if (report.gameFinished) void submitSideScore("turbo_rush", report.score);
    void progressQueue.current?.enqueue({
      game: "turbo",
      data: {
        event_id: newShotEventId(),
        distance: report.distance,
        near_misses: report.nearMisses,
        game_finished: report.gameFinished,
        game_score: report.score,
      },
    });
  }

  function applyBowlingWallet(next: WalletState) {
    setBowlingChallenges(next.challenges ?? []);
    applySideWallet(next);
  }

  async function refreshBowlingChallenges() {
    if (!sessionTokenRef.current && !guestIdRef.current) {
      return;
    }
    try {
      applyBowlingWallet(await loadBowlingChallenges(apiBase, sessionTokenRef.current, guestIdRef.current));
    } catch {
      // Keep the last Strike Zone challenges if the request fails.
    }
  }

  function reportBowlingRoll(report: BowlingReport) {
    void progressQueue.current?.enqueue({
      game: "bowling",
      data: {
        event_id: newShotEventId(),
        pins: report.pins,
        strikes: report.strikes,
        spares: report.spares,
        game_finished: report.gameFinished,
        game_score: report.score,
      },
    });
  }

  async function submitBowlingScore(result: BowlingResult): Promise<string> {
    try {
      await apiRequest(apiBase, "/api/scores", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...currentWalletHeaders() },
        body: JSON.stringify({
          game: "strike_zone",
          player_name: profile?.display_name || savedName || "Guest",
          score: result.score,
          platform: clientPlatform(),
          shots_made: result.marks,
          shots_taken: result.balls,
          max_streak: result.maxStrikeStreak,
        }),
      });
      return "Score saved.";
    } catch {
      return "Could not save score. You can still play again.";
    }
  }

  function onlineMatch(game: GameRoute): OnlineMatch | undefined {
    if (game.screen === "hyperpuck") {
      if (!hyperPuck.matchId || hyperPuck.phase === "searching" || hyperPuck.phase === "idle") return undefined;
      return {
        room: hyperPuck.matchId,
        seat: hyperPuck.seat === 1 ? 0 : 1,
        pause: hyperPuck.pauseState ?? null,
        live: hyperPuck.phase === "playing",
        ended: hyperPuck.phase === "over",
        opponentLeft: hyperPuck.result?.title === "OPPONENT LEFT",
        setPause: setOnlinePause,
        quit: leaveHyperPuck,
      };
    }
    const queue = clubQueues.find(q => q.game === gameId(game.card.slug));
    if (!queue?.room || queue.seat === undefined || pending(queue)) return undefined;
    return {
      room: queue.room,
      seat: queue.seat,
      pause: queue.pauseState ?? null,
      live: queue.phase === "live",
      ended: queue.phase === "end",
      opponentLeft: !!queue.opponentLeft,
      setPause: queue.setPause,
      quit: queue.cancel,
    };
  }

  function gameStatus(game: GameRoute): GameSessionStatus | undefined {
    const match = onlineMatch(game);
    if (match && !match.ended) return { mode: "online", quit: match.quit };
    const queue = clubQueues.find(q => q.game === gameId(game.card.slug));
    if ((queue?.online || queue?.table) && queue.phase !== "end" && !pending(queue)) {
      return { mode: "online", quit: queue.cancel };
    }
    if (game.screen !== "game") return gameStatuses.current.get(game.card.slug);
    const state = practiceRef.current;
    if (state.phase === "ready" || state.phase === "done" || resultOpen) return undefined;
    return {
      mode: "solo",
      summarize: () => `${state.makes} made · Shot ${state.shotIndex + 1} of ${SHOTS_PER_SESSION}`,
    };
  }

  function savePausedGame(game: GameRoute, status: GameSessionStatus, online?: OnlineMatch) {
    const id = game.card.slug;
    if (availableGames?.[id] !== "active") return;
    const summary = online ? "Online match paused" : status.summarize?.() ?? "";
    setParked(previous => [
      { id, title: game.card.title, image: game.card.thumb, summary, onlineRoom: online?.room },
      ...previous.filter(saved => saved.id !== id),
    ]);
    if (!online) {
      const queue = clubQueues.find(q => q.game === gameId(id) && pending(q));
      queue?.cancel();
    }
  }

  // A pairing can finish while the player is browsing or playing another game.
  function parkForIncoming(game: GameRoute, room: string | undefined) {
    if (!isPlayableGame(availableGames?.[game.card.slug])) return "cancel";
    const saved = parked.find(session => session.id === game.card.slug);
    if (saved) return room && room === saved.onlineRoom ? "keep" : "cancel";
    if (currentGame && currentGame !== game) {
      const status = gameStatus(currentGame);
      if (status?.mode === "online") return "cancel";
      if (status?.mode === "solo") savePausedGame(currentGame, status);
    }
    return "show";
  }

  function requestNavigation(navigate: () => void) {
    if (leaveRequest || requestedPause.current) return;
    setMenuOpen(false);
    setPauseError("");
    const status = currentGame && gameStatus(currentGame);
    if (currentGame && status && status.mode !== "idle") {
      setLeaveRequest({ game: currentGame, status, online: onlineMatch(currentGame), navigate });
    } else {
      navigate();
    }
  }

  async function changeOnlinePause(match: OnlineMatch, action: OnlinePauseAction, then?: () => void) {
    if (requestedPause.current || !match.setPause) return;
    requestedPause.current = true;
    setPauseBusy(true);
    setPauseError("");
    let success = false;
    try {
      await match.setPause(action);
      success = true;
    } catch {
      setPauseError("Could not update the match. Try again.");
    } finally {
      requestedPause.current = false;
      setPauseBusy(false);
    }
    if (success) then?.();
  }

  function finishLeave(keep: boolean) {
    if (!leaveRequest || requestedPause.current) return;
    const { game, status, online, navigate } = leaveRequest;
    function complete() {
      if (keep) savePausedGame(game, status, online);
      else {
        status.quit?.();
        setParked(previous => previous.filter(saved => saved.id !== game.card.slug));
      }
      setLeaveRequest(null);
      navigate();
    }
    if (keep && online) void changeOnlinePause(online, "pause", complete);
    else complete();
  }

  function parkSharedMatch() {
    if (!currentGame || !currentMatch || availableGames?.[currentGame.card.slug] !== "active") return;
    const game = currentGame;
    const match = currentMatch;
    void changeOnlinePause(match, "pause", () => {
      savePausedGame(game, { mode: "online" }, match);
      setScreen("arena");
    });
  }

  function exitSharedMatch() {
    if (!currentMatch || requestedPause.current) return;
    currentMatch.quit();
    setPauseError("");
    setScreen("arena");
  }

  function showGame(game: GameRoute) {
    if (!isPlayableGame(availableGames?.[game.card.slug])) return;
    if (game.screen === "club") setClubIndex(game.index);
    setScreen(game.screen);
  }

  function resumeGame(id: string) {
    const game = GAME_ROUTES.find(route => route.card.slug === id);
    if (!game || currentGame === game || !isPlayableGame(availableGames?.[id])) return;
    requestNavigation(() => {
      const saved = parked.find(session => session.id === id);
      const match = saved?.onlineRoom ? onlineMatch(game) : undefined;
      if (saved?.onlineRoom && (match?.room !== saved.onlineRoom || match.ended)) return;
      setParked(previous => previous.filter(session => session.id !== id));
      showGame(game);
      if (match?.pause) void changeOnlinePause(match, "ready");
    });
  }

  function openCard(title: string): (() => void) | undefined {
    const game = GAME_ROUTES.find(route => route.card.title === title);
    if (!game || availableGames?.[game.card.slug] !== "active") return undefined;
    return () => {
      setUnavailableGame(null);
      if (parked.some(saved => saved.id === game.card.slug)) resumeGame(game.card.slug);
      else if (game.screen === "game") openFastHoops();
      else showGame(game);
    };
  }

  function challengeResetLabel(challenge: DailyChallenge): string {
    const reset = new Date(challenge.resets_at);
    if (Number.isNaN(reset.getTime())) {
      return "Resets daily at midnight Pacific time.";
    }
    const time = reset.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return `Resets daily at midnight Pacific time (next reset ${time} your time). New challenges are picked each day.`;
  }

  async function refreshWallet() {
    if (!sessionTokenRef.current && !guestIdRef.current) {
      return;
    }
    try {
      await flushShotQueue();
      applyWallet(await loadWallet(apiBase, sessionTokenRef.current, guestIdRef.current));
    } catch {
      // Keep the last Arena Currency total if the wallet request fails.
    } finally {
      markStartup("wallet-settled");
    }
  }


  function closeLeaderboard() {
    setLeaderboardOpen(false);
  }

  function openLeaderboard() {
    if (isStoryScreen(screen) || screen === "arena" || screen === "cricket" || screen === "penalty" || screen === "hyperpuck" || screen === "hyperpuckv2" || screen === "club") return;
    boardReturn.current = screen;
    setLeaderboard([]);
    setMenuOpen(false);
    setLeaderboardOpen(true);
    void refreshLeaderboard();
  }

  function openChallenges() {
    setBadgesOpen(true);
    void refreshWallet();
    if (screen === "bullseye") void refreshBullseyeChallenges();
    if (screen === "galaxy") void refreshGalaxyChallenges();
    if (screen === "turbo") void refreshTurboChallenges();
    if (screen === "bowling") void refreshBowlingChallenges();
  }

  // Bullseye, Galaxy Blitz and Turbo Rush save each finished game to their own leaderboard.
  async function submitSideScore(game: "bullseye" | "galaxy_blitz" | "turbo_rush", score: number) {
    if (score <= 0) return;
    const playerName = profile?.display_name || savedName;
    try {
      await apiRequest(apiBase, "/api/scores", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...currentWalletHeaders() },
        body: JSON.stringify({
          game,
          player_name: playerNameProblem(playerName) ? "Guest" : cleanPlayerName(playerName),
          score,
          platform: clientPlatform(),
        }),
      });
    } catch {
      // Saving is best effort; the game itself carries on.
    }
  }

  async function refreshLeaderboard() {
    const targetGame = boardReturn.current;
    const request = { id: ++leaderboardRequestRef.current, game: targetGame };
    const isCurrent = () => isCurrentLeaderboardRequest(request, leaderboardRequestRef.current, boardReturn.current);
    const query = "?game=" + LEADERBOARDS[targetGame].key;
    setBoardLoading(true);
    setApiStatus("Checking API…");
    try {
      const entries = await apiRequest<LeaderboardEntry[]>(apiBase, "/api/leaderboard" + query);
      // A late response for an older request or another game must not overwrite the current board.
      if (!isCurrent()) return;
      setApiStatus("API connected");
      setLeaderboard(entries);
      setBoardError(false);
    } catch {
      if (!isCurrent()) return;
      setBoardError(true);
      // A failed board may still have a healthy API. Only probe on this path.
      void checkApi(isCurrent);
    } finally {
      // Only the newest request for the game on screen may clear the loading state.
      if (isCurrent()) setBoardLoading(false);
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
        headers: { "Content-Type": "application/json", ...currentWalletHeaders() },
        body: JSON.stringify({
          player_name: savedName,
          score: makes,
          platform: clientPlatform(),
          shots_made: makes,
          shots_taken: SHOTS_PER_SESSION,
          max_streak: practiceRef.current.maxStreak,
        }),
      });
      await refreshWallet();
      if (sessionToken) {
        try {
          setProfile(await loadProfile(apiBase, sessionToken));
        } catch {
          // Keep the previous profile totals if the refresh fails.
        }
      }
      setSubmitStatus("Score saved.");
      await refreshLeaderboard();
    } catch {
      setSubmitStatus("Could not save score. You can still play again.");
    }
  }

  // Settings: save a guest's name on this device. Accounts change their Gamer ID instead.
  async function saveSettingsName(value: string): Promise<NameSaveResult> {
    const next = cleanPlayerName(value);
    setName(next);
    setSavedName(next);
    setNameError("");
    if (welcomeBackName) {
      setWelcomeBackName(next);
    }
    await savePreferences(next, apiBase.trim());
    return { ok: true, message: "Saved. You are now " + next + "." };
  }

  function rememberName(value: string) {
    setName(value);
    setSavedName(value);
    setNameError("");
    void savePreferences(value, apiBase.trim());
  }

  function handleGamerIdSaved(player: PlayerProfile) {
    setProfile(player);
    setGamerIdEditing(false);
    setName(player.display_name);
    setSavedName(player.display_name);
    if (welcomeBackName) {
      setWelcomeBackName(player.display_name);
    }
    void savePreferences(player.display_name, apiBase.trim());
    void refreshWallet();
    void refreshLeaderboard();
  }

  async function handleAccountDeleted(identity: AccountDataIdentity) {
    if (!sameAccountDataIdentity(identity, accountIdentityRef.current) || sessionTokenRef.current !== identity.sessionToken) return;
    accountIdentityRef.current = { apiBase, ownerKey: "", sessionToken: "" };
    setSettingsOpen(false);
    const clearing = clearSessionToken();
    setSessionToken("");
    sessionTokenRef.current = "";
    setProfile(null);
    setGuestVisit(false);
    setLoginOpen(true);
    setAccountDeletedNotice(true);
    await clearing;
  }

  async function finishLogin(provider: AuthProvider) {
    setLoginBusy(true);
    setLoginError("");
    try {
      const config = (await providerRequests.get(apiBase, () => loadProviders(apiBase)))[provider];
      rememberGameLink(pendingGameLink);
      const result = await signInWithProvider(apiBase, provider, config, guestIdRef.current);
      await saveSessionToken(result.token);
      const storedToken = Platform.OS === "web" ? COOKIE_SESSION : result.token;
      setSessionToken(storedToken);
      sessionTokenRef.current = storedToken;
      setProfile(result.player);
      setName(result.player.display_name);
      setSavedName(result.player.display_name);
      void savePreferences(result.player.display_name, apiBase.trim());
      setGuestVisit(false);
      setLoginOpen(false);
      // Drop the guest wallet shown before sign-in; the account wallet loads from the server.
      setWallet(null);
      setBadgeNotice(guestTransferNotice(result));
      setNameError("");
      setWelcomeBackName(result.new_account ? "" : result.player.display_name);
      setScreen("arena");
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : "Sign-in failed. Try again.");
    } finally {
      setLoginBusy(false);
    }
  }

  function continueAsGuest(guestName: string) {
    if (!guestName) {
      setName("");
      setNameError("");
      setScreen("name");
    }
    setGuestVisit(true);
    setLoginOpen(false);
    setLoginError("");
  }

  function exitDuel() {
    active?.cancel();
    setLeaving(false);
    setScreen("arena");
  }

  function openArena() {
    if (active?.phase === "end") {
      exitDuel();
      return;
    }
    if (active && !currentMatch?.live) {
      setLeaving(true);
      return;
    }
    requestNavigation(() => {
      setNameError("");
      setResultOpen(false);
      setScreen("arena");
    });
  }

  function returnToHyperPuck() {
    if (screen === "hyperpuck" || availableGames?.["hyper-puck"] !== "active") return;
    if (parked.some(saved => saved.id === "hyper-puck")) resumeGame("hyper-puck");
    else requestNavigation(() => setScreen("hyperpuck"));
  }

  function beginPractice(playerName = enteredUsername()) {
    if (!isPlayableGame(availableGames?.basketball)) return;
    const problem = usernameProblem(playerName);
    if (problem) {
      setNameError(problem);
      setScreen("name");
      setResultOpen(false);
      return;
    }
    if (playerName !== savedName) {
      rememberName(playerName);
    }
    submittedRef.current = false;
    handledShotRef.current = -1;
    startPractice(practiceRef.current);
    if (Platform.OS === "web") hoopsRun.current = newGuestUuid();
    setFrame(value => value + 1);
    hoopsBoosts.newRun();
    void recordPlay(apiBase, sessionTokenRef.current, guestIdRef.current)
      .then(applyWallet)
      .catch(() => undefined);
    if (screen !== "game") setCourtLoading(true);
    setScreen("game");
    setResultOpen(false);
    setSubmitStatus("");
  }

  // The lobby can paint before the session request completes. Preserve the first
  // Fast Hoops tap, but never navigate over another game or an account dialog.
  const pendingHoops = useRef(false);
  useEffect(() => {
    if (!pendingHoops.current || !prefsReady || !authReady) return;
    pendingHoops.current = false;
    if (screen === "arena" && !otherDialogOpen && !acInfoOpen) openFastHoops();
  }, [prefsReady, authReady, screen, otherDialogOpen, acInfoOpen]);

  function openFastHoops() {
    if (!isPlayableGame(availableGames?.basketball)) return;
    if (parked.some(saved => saved.id === "basketball")) {
      resumeGame("basketball");
      return;
    }
    if (!prefsReady || !authReady) {
      pendingHoops.current = true;
      return;
    }
    setName(savedName);
    if (savedName) {
      practiceRef.current = createPractice();
      setCourtLoading(true);
      setResultOpen(false);
      setScreen("game");
      return;
    }
    setNameError("");
    setScreen("name");
  }

  function submitName() {
    const nextName = pickingGuestName ? cleanPlayerName(name) : enteredUsername();
    const problem = usernameProblem(nextName);
    if (problem) {
      setNameError(problem);
      return;
    }
    if (pickingGuestName) {
      rememberName(nextName);
      void rememberGuestChoice();
      openArena();
      return;
    }
    beginPractice(nextName);
  }

  function feedbackSourceLabel(source: string | null | undefined): FeedbackSource {
    return source === "arena" ? "arena" : "game";
  }

  useEffect(() => {
    guestFeedbackSession.current = "";
    feedbackRequest.current++;
    setFeedbackItems([]);
    setFeedbackLoading(false);
    setFeedbackLoaded(false);
    setFeedbackMessage("");
    setFeedbackContext({ source: "arena", game: null });
    setFeedbackStatus("");
    setFeedbackOpen(false);
  }, [sessionToken, apiBase, guestVisit, guestId]);

  function feedbackHeaders() {
    if (sessionToken) return currentWalletHeaders();
    guestFeedbackSession.current ||= newGuestUuid();
    return { "X-Feedback-Session": guestFeedbackSession.current };
  }

  async function refreshFeedback() {
    const request = ++feedbackRequest.current;
    // Keep the rows already on screen while refreshing so "My reports" never flashes empty.
    setFeedbackLoading(true);
    setFeedbackListError("");
    try {
      const items = await apiRequest<FeedbackItem[]>(apiBase, "/api/feedback/mine", {
        headers: feedbackHeaders(),
      });
      if (request !== feedbackRequest.current) return;
      setFeedbackItems(items.reverse().map(item => ({
        ...item, source: feedbackSourceLabel(item.source),
      })));
      setFeedbackLoaded(true);
    } catch {
      if (request === feedbackRequest.current) setFeedbackListError("Could not load your reports.");
    } finally {
      if (request === feedbackRequest.current) setFeedbackLoading(false);
    }
  }

  function openFeedback(source: FeedbackSource) {
    setFeedbackOpen(true);
    // Refreshing advances feedbackRequest and would discard the pending send's result.
    if (sendingFeedback) return;
    if (!feedbackMessage.trim()) {
      setFeedbackContext({ source, game: source === "game" ? currentGame?.card.slug ?? null : null });
    }
    setFeedbackStatus("");
    void refreshFeedback();
  }

  async function sendFeedback() {
    const message = feedbackMessage.trim();
    if (!message) {
      setFeedbackStatus(EMPTY_FEEDBACK_MESSAGE);
      feedbackInput.current?.focus();
      return;
    }
    if (sendingFeedback) return;
    const request = feedbackRequest.current;
    setSendingFeedback(true);
    setFeedbackStatus("Sending…");
    try {
      const endpoint = "/api/feedback/private";
      const saved = await apiRequest<FeedbackItem>(apiBase, endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...feedbackHeaders() },
        body: JSON.stringify({
          kind: feedbackKind,
          priority,
          message,
          reporter: enteredUsername() || "Player",
          platform: clientPlatform(),
          source: feedbackContext.source,
          reported_game: feedbackContext.game,
          client_build: clientBuild,
        }),
      });
      if (request !== feedbackRequest.current) return;
      setFeedbackMessage("");
      setFeedbackStatus(`Saved private report #${saved.id} · ${saved.priority ?? priority} · ${feedbackTypes[saved.kind]}`);
      await refreshFeedback();
      if (feedbackContext.source === "arena") {
        await refreshWallet();
      }
    } catch (error) {
      // Never clear feedbackMessage here: the draft stays so the player can retry.
      if (request === feedbackRequest.current) setFeedbackStatus(feedbackSubmitErrorMessage(error));
    } finally {
      setSendingFeedback(false);
    }
  }

  // Web only: the small cookie prompt is showing (no choice yet, or Cookie settings reopened it).
  // It is pinned to the bottom-right corner, where game pages put in-game controls (Cricket Smash's
  // "View from bowler" / "View from batter", Penalty Kings' SHOOT, Turbo Rush's NITRO and touch pads),
  // so it only shows on the lobby and the name screen, never over a game or the leaderboard.
  // Until a choice is made it comes back whenever the player returns to the lobby.
  const cookieSafeScreen = screen === "arena" || screen === "name";
  const cookiePromptOpen =
    Platform.OS === "web" &&
    authReady &&
    cookieChoiceLoaded &&
    (cookieChoice === null || cookieSettingsOpen) &&
    cookieSafeScreen;

  const arenaFeedbackLabel = feedbackMessage.trim() ? "Resume feedback draft" : "Send arena feedback";
  const feedbackGameTitle = ARENA_CARDS.find(card => card.slug === feedbackContext.game)?.title;
  const showCookieLink = Platform.OS === "web" && screen === "arena" && cookieChoiceLoaded && cookieChoice !== null && !cookieSettingsOpen;
  const canEditGuest = guestVisit && Boolean(savedName) && !profile && !sessionToken && !loginOpen && authReady && prefsReady;
  // The narrow web lobby already has two rows. Share the Settings row with
  // sign-in/out so a funded wallet can use the whole first row.
  const narrowLobbyDock = Platform.OS === "web" && screen === "arena" && arenaLayout.stackWallet;
  // A signed-in player always sees their Gamer ID at the top left, with its edit button.
  const accountBadge = profile ? (
    <View
      nativeID="arena-player-badge"
      style={[
        styles.currencyChip,
        styles.gamerChip,
        !compactNav && !narrowLobbyDock && { maxWidth: badgeWidth },
        compactNav && { minHeight: 44 },
      ]}
    >
      <Text nativeID="arena-player-name" numberOfLines={3}
        style={[styles.playerLabel, styles.gamerName, narrowLobbyDock && windowWidth < 360 && playerLabel.length > 12 && styles.gamerNameSmall]}>
        {playerLabel}
      </Text>
      {!profile.needs_gamer_id && (
        <Pressable
          nativeID="arena-gamer-id-edit"
          accessibilityRole="button"
          accessibilityLabel="Edit Gamer ID"
          aria-haspopup="dialog"
          onPress={() => { setMenuOpen(false); setAcInfoOpen(false); setGamerIdEditing(true); }}
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
            styles.gamerEdit, hovered && styles.gamerEditHover, pressed && { opacity: 0.75 },
          ]}
        >
          <PencilIcon />
        </Pressable>
      )}
    </View>
  ) : null;
  const authButton = screen === "arena" && !loginOpen && walletReady ? (
    <Pressable
      accessibilityRole="button"
      nativeID="arena-signin"
      style={[styles.arenaActionButton, narrowLobbyDock && !profile && styles.stackedWalletAuth]}
      disabled={!authReady}
      onPress={() => (profile ? void signOut() : setLoginOpen(true))}
    >
      <Text style={styles.secondaryLabel}>{profile ? "Sign out" : "Sign in"}</Text>
    </Pressable>
  ) : null;
  const showWallet = !loginOpen && (walletReady || prefsReady);
  const walletChip = showWallet ? (
      <Pressable
        nativeID="arena-wallet"
        accessibilityRole="button"
        aria-haspopup="dialog"
        aria-expanded={acInfoOpen}
        aria-controls="arena-ac-dialog"
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
          styles.currencyChip,
          styles.walletButton,
          narrowLobbyDock && styles.stackedWalletChip,
          compactNav && { minHeight: 44, paddingHorizontal: 8 },
          hovered && styles.walletButtonHover,
          pressed && styles.walletButtonPressed,
          acInfoOpen && styles.walletButtonOpen,
        ]}
        accessibilityLabel={(sessionToken ? "Account wallet" : "Guest wallet") + ", " + acBalance + " AC. About Arena Currency"}
        accessibilityHint="Opens details about Arena Currency"
        onPress={() => { setMenuOpen(false); setAcInfoOpen((open) => !open); }}
      >
        <Text nativeID="arena-wallet-owner" style={styles.walletOwnerLabel}>
          {compactNav ? "Wallet" : sessionToken ? "Account wallet" : "Guest wallet"}
        </Text>
        <ArenaCurrencyAmount amount={acBalance} />
        <View nativeID="arena-wallet-info" style={styles.walletInfoDot} pointerEvents="none">
          <Text style={styles.walletInfoGlyph}>i</Text>
        </View>
      </Pressable>
  ) : null;
  const settingsGear = showWallet && screen === "arena" ? (
    <SettingsButton iconOnly={windowWidth < 720} onPress={() => setSettingsOpen(true)} />
  ) : null;
  const playerDock = (
      <View nativeID="arena-player-dock" style={[styles.playerDock, scrollDock && styles.inlineDock]} pointerEvents="box-none">
        {narrowLobbyDock && profile ? (
          // Narrow phones: the name, Sign out and Settings share the top row; the wallet gets its own.
          <View style={styles.accountDock} pointerEvents="box-none">
            <View style={styles.accountRow} pointerEvents="box-none">
              <View style={styles.accountName} pointerEvents="box-none">{accountBadge}</View>
              {authButton}
              {settingsGear}
            </View>
            {walletChip}
          </View>
        ) : (<>
        {profile ? accountBadge : playerLabel && !(Platform.OS === "web" && screen === "arena" && windowWidth < 460) ? (
          <Pressable
            nativeID="arena-player-badge"
            disabled={!canEditGuest}
            accessibilityRole={canEditGuest ? "button" : "text"}
            accessibilityLabel={canEditGuest ? "Edit guest name, " + savedName : playerLabel}
            aria-haspopup={canEditGuest ? "dialog" : undefined}
            onPress={() => {
              setMenuOpen(false);
              setSettingsMode("guestName");
            }}
            style={({ pressed }) => [
              styles.currencyChip,
              { maxWidth: compactNav ? undefined : badgeWidth, flexShrink: 1, minWidth: 0, paddingHorizontal: 10 },
              canEditGuest && { gap: 6, minHeight: compactNav ? 44 : 36 },
              pressed && { opacity: 0.75 },
            ]}
          >
            <Text numberOfLines={compactNav ? 2 : 1} style={[styles.playerLabel, { flexShrink: 1 }]}>
              {playerLabel}
            </Text>
            {canEditGuest && (
              <PencilIcon />
            )}
          </Pressable>
        ) : null}
        {authButton}
        {showWallet ? (
          <View style={[styles.currencyDock, screen === "arena" && arenaLayout.stackWallet && styles.stackedWallet]} pointerEvents="box-none">
            {walletChip}
            {settingsGear}
          </View>
        ) : null}
        </>)}
      </View>
  );

  function renderGameScroll(game?: GameRoute) {
    const visible = game ? game === currentGame : screen === "name";
    const blocked = !visible || paused;
    const originalRoom = game && originalGame(game.screen)
      ? visible ? active?.room : parked.find(saved => saved.id === game.card.slug)?.onlineRoom
      : undefined;
    const clubCard = game?.card ?? ARENA_CARDS[clubIndex];
    const story = game && isStoryScreen(game.screen) ? game.screen : null;
    const Story = story ? STORY_SCREENS[story] : null;
    return (
      <OpponentAction.Provider value={!visible || !original || active ? null : {
        label: entry ? "Cancel queue" : "Find opponent",
        onPress: entry ? entry.cancel : () => join(apiBase, original, currentWalletHeaders()),
      }}>
      <BoostWalletContext.Provider value={boostWallet}>
      <MobileMenuContext.Provider value={visible && compactNav ? { open: menuOpen, setOpen: setMenuOpen, dock: playerDock, syncNotice } : null}>
      <ScrollView
        ref={visible ? gameScroll : undefined}
        key={originalRoom ?? "solo"}
        nativeID={visible ? "game-scroll" : undefined}
        contentContainerStyle={[styles.shell, scrollDock && { paddingHorizontal: 8, paddingTop: 4, gap: 8 }]}
        keyboardShouldPersistTaps="handled"
        style={[styles.arenaScroll, reserveBadgeSpace && !scrollDock ? { marginTop: 36 } : null]}
      >
        {visible && scrollDock && !compactNav && playerDock}
        {game?.screen === "club" && clubCard.club ? (
          <GameGate key={clubCard.club} game={clubCard.club} active={visible} onExit={openArena}>
            {(loading) => (
              <Club kind={clubCard.club!} card={clubCard} blocked={loading || blocked} canStartSolo={authReady && !!owner} apiBase={apiBase}
                name={profile?.display_name || savedName || "Guest"} headers={currentWalletHeaders()}
                reportResult={reportClubResult} progressNotice={syncNotice} onExit={openArena} onSettings={() => setSettingsOpen(true)}
                onFeedback={() => openFeedback("game")} />
            )}
          </GameGate>
        ) : game?.screen === "hyperpuck" ? (
          <GameGate key="hyperpuck" game="hyperpuck" active={visible} onExit={openArena}>
            {(loading) => (
              <HyperPuck
                name={profile?.display_name || savedName || "Guest"}
                blocked={loading || blocked}
                onExit={openArena}
                onSettings={() => setSettingsOpen(true)}
                onFeedback={() => openFeedback("game")}
                onBrowseGames={openArena}
              />
            )}
          </GameGate>
        ) : game?.screen === "hyperpuckv2" ? (
          <GameGate key="hyperpuckv2" game="hyperpuckv2" active={visible} onExit={openArena}>
            {(loading) => (
              <HyperPuckV2
                name={profile?.display_name || savedName || "Guest"}
                blocked={loading || blocked}
                onExit={openArena}
                onSettings={() => setSettingsOpen(true)}
                onFeedback={() => openFeedback("game")}
              />
            )}
          </GameGate>
        ) : game?.screen === "penalty" ? (
          <GameGate key="penalty" game="penalty" active={visible} onExit={openArena}>
            {(loading) => (
              <PenaltyKings
                name={profile?.display_name || savedName || "Guest"}
                blocked={loading || blocked}
                onExit={openArena}
                onFeedback={() => openFeedback("game")}
                onSettings={() => setSettingsOpen(true)}
                onHowToPlay={() => setHowToOpen(true)}
              />
            )}
          </GameGate>
        ) : game?.screen === "cricket" ? (
          <GameGate key="cricket" game="cricket" active={visible} onExit={openArena}>
            {(loading) => (
              <CricketSmash name={profile?.display_name || savedName || "Guest"} blocked={loading || blocked} onExit={openArena} onSettings={() => setSettingsOpen(true)} onFeedback={() => openFeedback("game")} />
            )}
          </GameGate>
        ) : visible && !pickingGuestName ? (
          <GameTabs
            title={gameTitle}
            story={!!story}
            onArena={openArena}
            onLeaderboard={openLeaderboard}
            onFeedback={() => openFeedback("game")}
            onChallenges={openChallenges}
            onSettings={() => setSettingsOpen(true)}
            onHowToPlay={() => setHowToOpen(true)}
          />
        ) : null}

        {story && Story ? (
          <GameGate key={story} game={story} active={visible} onExit={openArena}>
            {(loading) => <Story blocked={loading || blocked || !authReady} saveKey={owner ?? null} />}
          </GameGate>
        ) : null}

        {!game ? (
          <View nativeID="arena-panel" style={styles.card}>
            <Text style={styles.cardTitle}>
              {pickingGuestName ? "Choose your guest name" : "Enter your name"}
            </Text>
            <Text style={styles.copy}>
              {pickingGuestName ? "We’ll remember this name on this device." : "Type a name, then the game starts."}
            </Text>
            <Text style={styles.label}>Name</Text>
            <TextInput
              autoFocus
              onSubmitEditing={submitName}
              returnKeyType="done"
              value={name}
              onChangeText={(value) => {
                setName(value);
                if (nameError) {
                  setNameError("");
                }
              }}
              maxLength={24}
              accessibilityLabel="Name"
              placeholder="Enter a name"
              placeholderTextColor="#8d7564"
              autoCapitalize="none"
              style={styles.input}
            />
            {nameError ? <Text style={styles.error}>{nameError}</Text> : null}
            <Pressable nativeID="arena-primary" accessibilityRole="button" style={styles.primaryButton} onPress={submitName}>
              <Text style={styles.primaryLabel}>
                {pickingGuestName ? "Continue" : "Start game"}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              style={styles.secondaryButton}
              onPress={() => {
                setNameError("");
                setName(savedName);
                if (pickingGuestName) {
                  setGuestVisit(false);
                  setLoginOpen(true);
                }
                setScreen("arena");
              }}
            >
              <Text style={styles.secondaryLabel}>Back</Text>
            </Pressable>
          </View>
        ) : null}

        {game?.screen === "bullseye" ? (
            <GameGate key="bullseye" game="bullseye" active={visible} onExit={openArena}>
              {(loading) => (
                <Bullseye blocked={loading || blocked} onDart={reportBullseyeDart} />
              )}
            </GameGate>
        ) : null}

        {game?.screen === "turbo" ? (
            <GameGate key="turbo" game="turbo" active={visible} onExit={openArena}>
              {(loading) => (
                <TurboRush blocked={loading || blocked} onProgress={reportTurboProgress} />
              )}
            </GameGate>
        ) : null}

        {game?.screen === "bowling" ? (
            <GameGate key="bowling" game="bowling" active={visible} onExit={openArena}>
              {(loading) => (
                <StrikeZone
                  blocked={loading || blocked}
                  onRoll={reportBowlingRoll}
                  onGameOver={submitBowlingScore}
                />
              )}
            </GameGate>
        ) : null}

        {game?.screen === "galaxy" ? (
            <GameGate key="galaxy" game="galaxy" active={visible} onExit={openArena}>
              {(loading) => (
                <GalaxyBlitz blocked={loading || blocked} onProgress={reportGalaxyProgress} />
              )}
            </GameGate>
        ) : null}

        {game?.screen === "game" ? (
          <GameGate key="basketball" game="basketball" active={visible} onExit={openArena} onLoadingChange={loading => { setCourtLoading(loading); if (!loading) hoops?.ready(); }}>
            {() => (
              <GameFrame game="basketball" gap={14}>
                <Court practice={practice} />
                {hoopsReady ? (
                  <Pressable nativeID="hoops-start" accessibilityRole="button" style={styles.shootButton} disabled={courtLoading || blocked} onPress={() => beginPractice()}>
                    <Text style={styles.shootLabel}>Start game</Text>
                  </Pressable>
                ) : resultOpen ? (
                  <View nativeID="arena-panel" style={styles.card}>
                    <Text style={styles.cardTitle}>Game over</Text>
                    <Text style={styles.copy}>{finalScore}</Text>
                    <Text style={styles.status}>{submitStatus}</Text>
                    <Pressable nativeID="arena-primary" accessibilityRole="button" style={styles.primaryButton} onPress={() => beginPractice()}>
                      <Text style={styles.primaryLabel}>Play again</Text>
                    </Pressable>
                  </View>
                ) : (
                  <HoopsControls practice={practice} input={meterInputRef}>
                    <Pressable accessibilityRole="button" style={styles.shootButton} disabled={hoopsHeld || blocked} onPress={() => releaseShot(practiceRef.current)}>
                      <Text style={styles.shootLabel}>{practice.phase === "power" ? "Lock power" : "Shoot"}</Text>
                    </Pressable>
                  </HoopsControls>
                )}
                {!hoops && !resultOpen && practice.phase !== "ready" && practice.phase !== "done" ? (
                  <BoostBar boosts={hoopsBoosts} blocked={blocked} controls={{
                    retry_shot: { ready: canRetryMiss(practice), apply: () => {
                      if (retryMiss(practiceRef.current)) { handledShotRef.current = -1; setFrame(value => value + 1); }
                    } },
                    power_boost: { ready: true, active: practice.hotShots, apply: () => {
                      practiceRef.current.hotShots = HOT_HAND_SHOTS; setFrame(value => value + 1);
                    } },
                  }} />
                ) : null}
              </GameFrame>
            )}
          </GameGate>
        ) : null}
      </ScrollView>
      </MobileMenuContext.Provider>
      </BoostWalletContext.Provider>
      </OpponentAction.Provider>
    );
  }

  return (
    <View nativeID={screen === "arena" ? "arena-screen" : "game-screen"} style={[
      styles.screen,
      screen === "arena" && styles.arenaScreen,
      Platform.OS === "web" && ({
        "--match-bars": bars.height + pillRow + (screen !== "arena" && resumeGames.length ? gameResumeHeight + (scrollDock ? 0 : 48) : 0) + "px",
      } as object),
    ]}>
      <StatusBar style="light" />
      {screen === "arena" ? <WinterArenaBackdrop /> : null}
      {screen !== "name" && !leaderboardOpen ? (
        <LobbyMusic volume={screen === "arena" ? 0.35 : 0.16} />
      ) : null}
      {!scrollDock && playerDock}
      {(active || hasQueue) && (
        <View
          pointerEvents="box-none"
          nativeID="match-bars"
          style={[
            styles.matchBars,
            { height: bars.height },
            bars.beside && { flexDirection: "row", gap: 8 },
            screen === "arena" && { position: "absolute", top: bars.top, left: 0, right: 0 },
          ]}
          onKeyDown={event => event.stopPropagation()}
        >
          {active && <DuelBar
            q={active}
            confirming={leaving}
            onConfirm={next => {
              if (next && currentMatch?.live) openArena();
              else setLeaving(next);
            }}
            exit={exitDuel}
          />}
          {hasQueue && (
            <View pointerEvents="box-none" nativeID="club-queue-badge" style={[styles.queueBar, !bars.beside && { width: "100%" }]}>
              <QueueBadge open={queueOpen} setOpen={setQueueOpen} includesGame={canShowQueue}
                title={game => ARENA_CARDS.find(c => gameId(c.slug) === game)?.title ?? game} />
            </View>
          )}
        </View>
      )}
      {screen === "arena" && availableGames?.["hyper-puck"] === "active" ? (
        <View
          pointerEvents="box-none"
          style={[
            styles.queueDock,
            // Centered above the "Game Arena" title. Phones have no room between the corner
            // controls, so the pill drops just below them, clear of the settings button.
            windowWidth <= 640
              ? { top: 58, left: 52, right: 52 }
              : { top: Math.round(Math.max(16, 20 * arenaLayout.dockScale)), left: 0, right: 0 },
          ]}
        >
          <HyperPuckQueuePill inHyperPuck={false} onReturn={returnToHyperPuck} />
        </View>
      ) : pillRow ? (
        <View pointerEvents="box-none" style={[styles.queueRow, { height: pillRow }]}>
          <HyperPuckQueuePill inHyperPuck={false} onReturn={returnToHyperPuck} />
        </View>
      ) : null}
      <JoinNotice includesGame={canShowQueue} title={game => ARENA_CARDS.find(c => gameId(c.slug) === game)?.title ?? game} />
      {syncNotice && !badgeNotice && !compactNav ? (
        <View style={styles.badgeNoticeDock} pointerEvents="none">
          <Text accessibilityLiveRegion="polite" style={styles.badgeNotice}>{syncNotice}</Text>
        </View>
      ) : null}
      {badgeNotice ? (
        <View nativeID="badge-notice" style={styles.badgeNoticeDock} pointerEvents="none">
          <View style={styles.badgeNoticeRow}>
            <Text style={styles.badgeNotice}>{badgeNotice}</Text>
            <ArenaCoin size={16} />
            <Text style={styles.badgeNotice}>{CURRENCY_CODE}</Text>
          </View>
        </View>
      ) : null}
      {/* Keep the player and queue clearance outside the scrolling game list. */}
      {screen === "arena" ? <WinterArenaTrim /> : null}
      {screen === "arena" ? (
        <View nativeID="arena-lobby" style={[styles.arenaFill, { marginTop: bars.lobbySpace }]}>
          <View
            style={[
              styles.arena,
              styles.arenaContentPad,
              Platform.OS === "web" && { minHeight: arenaLayout.minimumContentHeight },
              {
                paddingHorizontal: arenaLayout.sidePad,
                paddingBottom: arenaLayout.bottomPad,
                gap: arenaLayout.titleGap,
                flex: 1,
              },
            ]}
          >
            <View style={{ height: arenaLayout.welcomeLine, flexShrink: 0 }}>
              {greetingName ? (
                <Text
                  style={[styles.welcomeBack, { fontSize: arenaLayout.welcomeSize, lineHeight: arenaLayout.welcomeLine - 2 }]}
                  numberOfLines={1}
                >
                  {guestVisit ? "Welcome, Guest " : "Welcome back, "}{greetingName}
                </Text>
              ) : null}
            </View>
            <View style={styles.arenaTitleRow}>
              <View nativeID="arena-title" style={styles.arenaTitleCenter}>
                {liteLobby ? <LiteTitle size={titleSize} /> : (
                  <Image
                    source={mediumLobby ? require("./assets/winter/medium/title.webp") : titleArt}
                    resizeMode="contain"
                    accessibilityRole="header"
                    accessibilityLabel="Game Arena"
                    style={{ height: titleSize, width: titleSize * TITLE_RATIO }}
                  />
                )}
              </View>
            </View>
            <Pressable
              nativeID="arena-shop-open"
              accessibilityRole="button"
              accessibilityLabel="Arena Shop"
              accessibilityHint="Browse the shop and your inventory"
              aria-haspopup="dialog"
              disabled={!authReady || !walletReady || !shopOwner || shopBlocked}
              onPress={openShop}
              style={({ pressed }) => [styles.arenaShopButton, pressed && { opacity: 0.8 },
                (!authReady || !walletReady || !shopOwner || shopBlocked) && { opacity: 0.55 }]}
            >
              <ArenaCoin size={19} />
              <Text style={styles.arenaShopLabel}>Shop &amp; Inventory</Text>
            </Pressable>
            {unavailableGame ? (
              <View nativeID="arena-unavailable-game" style={styles.card}>
                <Text accessibilityRole="alert" style={styles.cardTitle}>{unavailableGame} is unavailable.</Text>
                <Pressable accessibilityRole="button" style={styles.secondaryButton} onPress={() => setUnavailableGame(null)}>
                  <Text style={styles.secondaryLabel}>Dismiss</Text>
                </Pressable>
              </View>
            ) : null}
            {!availableGames || !visibleCards.length ? (
              <View style={styles.card}>
                <Text accessibilityLiveRegion="polite" style={styles.copy}>{availableGames ? "No games are currently listed." : availabilityError ? "Game availability could not be loaded." : "Loading games…"}</Text>
                {!availableGames && availabilityError ? (
                  <Pressable accessibilityRole="button" style={styles.secondaryButton} onPress={() => void refreshAvailability()}>
                    <Text style={styles.secondaryLabel}>Retry</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            <View style={[styles.arenaGrid, { gap: arenaLayout.gridGap, flex: 1 }]}>
              {Array.from({ length: Math.ceil(visibleCards.length / arenaLayout.columns) }, (_, row) => {
                const start = row * arenaLayout.columns;
                return (
                  <View key={start} style={[styles.arenaRow, { gap: arenaLayout.gridGap }]}>
                    {visibleCards.slice(start, start + arenaLayout.columns).map((game) =>
                      renderArenaCard(game, arenaLayout, openCard(game.title), liteLobby, mediumLobby))}
                  </View>
                );
              })}
            </View>
            {/* Out of flow: only lengthens the scroll range, so nothing in the lobby moves. */}
            {tray.clearance ? <View pointerEvents="none" style={[styles.pausedClearance, { height: tray.clearance }]} /> : null}
          </View>
        </View>
      ) : null}
      {screen !== "arena" && resumeGames.length > 0 ? (
        <View style={[styles.gameResumeDock, { width: resumeWidth, marginTop: scrollDock ? 0 : 48 }]}>
          <ResumeGames games={resumeGames} onResume={resumeGame} height={gameResumeHeight} />
        </View>
      ) : null}
      {screen === "name" ? renderGameScroll() : null}
      {visibleGames.map(game => (
        <GameSessionSlot
          key={game.card.slug}
          id={game.card.slug}
          active={game === currentGame}
          online={parked.some(saved => saved.id === game.card.slug && !!saved.onlineRoom)}
          report={reportGame}
        >
          {renderGameScroll(game)}
        </GameSessionSlot>
      ))}

      {leaderboardOpen && (
        <Modal visible transparent animationType="fade" onRequestClose={closeLeaderboard}>
          <View style={styles.modalBackdrop}>
            <PanelBackdrop onClose={closeLeaderboard} />
            <View nativeID="arena-board" style={styles.board}>
              <PanelHeader label="Close leaderboard" onClose={closeLeaderboard}>
                <Text style={styles.cardTitle}>{GAME_TITLES[boardReturn.current]} Leaderboard</Text>
              </PanelHeader>
              <ScrollView contentContainerStyle={styles.boardBody}>
                {boardLoading ? <Text style={styles.copy}>Loading leaderboard…</Text> : null}
                {!boardLoading && boardError ? (
                  <Text style={styles.copy}>Leaderboard unavailable.</Text>
                ) : null}
                {!boardLoading && !boardError && leaderboard.length === 0 ? (
                  <Text style={styles.copy}>No scores yet. Be the first.</Text>
                ) : null}
                {!boardLoading && !boardError
                  ? leaderboard.map((entry) => (
                      <Text key={`${entry.rank}-${entry.player_name}-${entry.created_at}`} nativeID="arena-board-row" style={styles.boardRow}>
                        {entry.rank}. {entry.player_name} — {entry.score} ({entry.platform})
                      </Text>
                    ))
                  : null}
                <Text style={styles.hint}>{apiStatus}</Text>
                <Text style={styles.hint}>Scores come from the FastAPI leaderboard. {board.note}</Text>
                <Pressable accessibilityRole="button" style={styles.secondaryButton} onPress={closeLeaderboard}>
                  <Text style={styles.secondaryLabel}>Back</Text>
                </Pressable>
              </ScrollView>
            </View>
          </View>
        </Modal>
      )}

      {screen === "arena" && resumeGames.length > 0 ? (
        <View
          nativeID="arena-paused-tray"
          pointerEvents="box-none"
          style={[styles.pausedTray, { left: tray.left, bottom: tray.bottom, width: tray.width }]}
        >
          <ResumeGames games={resumeGames} onResume={resumeGame} height={RESUME_ROW_HEIGHT} cardWidth={tray.cardWidth} />
        </View>
      ) : null}

      {screen === "arena" || cookiePromptOpen ? (
        <View
          nativeID="arena-footer"
          onLayout={({ nativeEvent: { layout } }) => setFooterSize(size =>
            size.width === layout.width && size.height === layout.height ? size : { width: layout.width, height: layout.height })}
          style={[
            styles.arenaFooter,
            screen !== "arena" && styles.cookieAnchor,
            windowWidth < 640 && styles.stackedFooter,
          ]}
        >
          {screen === "arena" && (
            <View style={styles.arenaFooterActions}>
              {isDeveloper && <DeveloperButton onPress={() => setDeveloperOpen(true)} />}
              <Pressable
                nativeID="arena-feedback-send"
                accessibilityRole="button"
                style={styles.arenaFeedbackButton}
                onPress={() => openFeedback("arena")}
              >
                <Text style={styles.feedbackButtonLabel}>{arenaFeedbackLabel}</Text>
              </Pressable>
            </View>
          )}
          {cookiePromptOpen ? (
            <View nativeID="arena-cookie" style={styles.cookieMini} accessibilityRole="alert">
              <Text style={styles.cookieMiniText}>Cookies to stay signed in?</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Accept cookies"
                style={styles.cookieMiniAccept}
                onPress={() => void chooseCookies("accepted")}
              >
                <Text style={styles.cookieMiniAcceptText}>Accept</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Decline cookies"
                style={styles.cookieMiniDecline}
                onPress={() => void chooseCookies("declined")}
              >
                <Text style={styles.cookieMiniDeclineText}>Decline</Text>
              </Pressable>
            </View>
          ) : null}
          {showCookieLink && (
            <View nativeID="arena-version-cookies" style={styles.versionCookies}>
              <BuildBadge info={build} compact={windowWidth < 640} open={() => setSettingsOpen(true)} />
              <Pressable accessibilityRole="button" accessibilityLabel="Cookie settings" nativeID="arena-cookie-link"
                style={styles.cookieLink} onPress={() => setCookieSettingsOpen(true)}>
                <Text style={styles.cookieSettingsText}>Cookies</Text>
              </Pressable>
            </View>
          )}
        </View>
      ) : null}

      <Modal
        visible={acInfoOpen && !otherDialogOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setAcInfoOpen(false)}
      >
        <Pressable
          nativeID="arena-ac-backdrop"
          style={styles.modalBackdrop}
          onPress={() => setAcInfoOpen(false)}
          accessible={false}
          // null omits tabindex: Pressable ignores the focusable prop and would add a tab stop.
          tabIndex={null as unknown as undefined}
        >
          <Pressable
            nativeID="arena-ac-dialog"
            role="dialog"
            aria-modal
            aria-labelledby="arena-ac-title"
            accessibilityViewIsModal
            style={[styles.card, styles.feedbackCard, styles.acCard]}
            onPress={(event) => event.stopPropagation()}
          >
            <View style={styles.acHeader}>
              <View style={styles.acHeaderCoin}>
                <ArenaCoin size={34} />
              </View>
              <View style={styles.acHeaderText}>
                <Text nativeID="arena-ac-title" accessibilityRole="header" style={styles.cardTitle}>
                  Arena Currency (AC)
                </Text>
                <View nativeID="arena-ac-status" style={styles.acStatusPill}>
                  <View style={styles.acStatusDot} />
                  <Text style={styles.acStatusLabel}>Still in progress</Text>
                </View>
              </View>
              <PanelClose label="Close arena currency" onClose={() => setAcInfoOpen(false)} />
            </View>
            <View style={styles.acGoldLine} />
            <ScrollView contentContainerStyle={styles.feedbackModalBody}>
              <View nativeID="arena-ac-balance" style={styles.acBalancePanel}>
                <View>
                  <Text style={styles.acBalanceLabel}>Your balance</Text>
                  <Text style={styles.acBalanceOwner}>{sessionToken ? "Account wallet" : "Guest wallet"}</Text>
                </View>
                <ArenaCurrencyAmount amount={acBalance} size={30} textStyle={styles.acBalanceAmount} />
              </View>
              {screen === "arena" && authReady && walletReady && !!shopOwner ? (
                <Pressable accessibilityRole="button" accessibilityLabel="Open Arena Shop"
                  style={styles.secondaryButton} onPress={openShop}>
                  <Text style={styles.secondaryLabel}>Shop &amp; Inventory</Text>
                </Pressable>
              ) : null}
              <View style={styles.acPoints}>
                <View style={styles.acPoint}>
                  <View style={styles.acPointMark}><Text style={styles.acPointGlyph}>1</Text></View>
                  <Text style={[styles.copy, styles.acPointText]}>
                    Spend AC in the Arena Shop on items you keep, or on Arena Boosts in Solo play: retries, extra lives, aim zoom and power.
                  </Text>
                </View>
                <View style={styles.acPoint}>
                  <View style={styles.acPointMark}><Text style={styles.acPointGlyph}>2</Text></View>
                  <Text style={[styles.copy, styles.acPointText]}>
                    Online 1v1 and shared-screen games never offer Arena Boosts, so those matches stay fair.
                  </Text>
                </View>
                <View style={styles.acPoint}>
                  <View style={styles.acPointMark}><Text style={styles.acPointGlyph}>3</Text></View>
                  <Text style={[styles.copy, styles.acPointText]}>
                    The AC you had before Arena Boosts carried over unchanged. No wipe will occur.
                  </Text>
                </View>
              </View>
              {boostHistory.length ? (
                <View nativeID="arena-ac-history" style={styles.acPoints}>
                  <Text style={styles.acTermsTitle}>Recent AC spending</Text>
                  {boostHistory.slice(0, 5).map((spend, index) => (
                    <Text key={index} style={styles.acTermsItem}>{describeSpend(spend)}</Text>
                  ))}
                </View>
              ) : null}
              <View nativeID="arena-ac-terms" style={styles.acTerms}>
                <Pressable
                  nativeID="arena-ac-terms-toggle"
                  accessibilityRole="button"
                  accessibilityState={{ expanded: acTermsOpen }}
                  aria-expanded={acTermsOpen}
                  accessibilityLabel="Currency terms"
                  accessibilityHint="Shows a short summary of the Arena Currency terms"
                  onPress={() => setAcTermsOpen((open) => !open)}
                  style={({ pressed }) => [styles.acTermsToggle, pressed && styles.acTermsTogglePressed]}
                >
                  <View style={styles.acTermsToggleText}>
                    <Text style={styles.acTermsTitle}>Currency terms</Text>
                    <Text style={styles.acTermsHint}>In-game only · No real-money value</Text>
                  </View>
                  <Text style={styles.acTermsChevron} accessibilityElementsHidden importantForAccessibility="no">
                    {acTermsOpen ? "▴" : "▾"}
                  </Text>
                </Pressable>
                {acTermsOpen ? (
                  <View nativeID="arena-ac-terms-body" style={styles.acTermsBody}>
                    <Text style={styles.acTermsItem}>
                      <Text style={styles.acTermsLead}>Earn only by playing. </Text>
                      AC is a virtual in-game reward earned solely through gameplay and challenges.
                    </Text>
                    <Text style={styles.acTermsItem}>
                      <Text style={styles.acTermsLead}>No real-money value. </Text>
                      AC cannot be bought, topped up, cashed out, or redeemed, and it has no monetary value.
                    </Text>
                    <Text style={styles.acTermsItem}>
                      <Text style={styles.acTermsLead}>Guest and Account wallets. </Text>
                      Guest AC moves into an account only once, when you create a new account for the first time. Signing back into an existing account does not transfer it.
                    </Text>
                    <Text style={styles.acTermsItem}>
                      <Text style={styles.acTermsLead}>Not transferable. </Text>
                      AC cannot be sent or traded between players. Balances may be adjusted or reset to fix errors or during maintenance, and Account AC is removed if you delete your account.
                    </Text>
                    <Text style={styles.acTermsNote}>Draft, subject to final legal review before wider commercial launch.</Text>
                  </View>
                ) : null}
              </View>
              <Pressable
                nativeID="arena-modal-close"
                accessibilityRole="button"
                style={styles.secondaryButton}
                onPress={() => setAcInfoOpen(false)}
              >
                <Text style={styles.secondaryLabel}>Close</Text>
              </Pressable>
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      {shopVisible ? (
        <ArenaShop
          key={shopOwner!}
          ownerKey={shopOwner!}
          apiBase={apiBase}
          headers={walletHeaders(sessionToken, guestId)}
          balance={wallet?.balance ?? null}
          purchasesEnabled={availableGames?.["turbo-rush"] === "active"}
          onBalance={(balance) => setWallet(current => current ? { ...current, balance } : current)}
          onClose={closeShop}
        />
      ) : null}

      <Modal
        visible={authReady && loginOpen && !feedbackOpen && !accountDeletedNotice}
        transparent
        accessibilityLabel="Sign in to Game Arena"
        animationType="fade"
        onRequestClose={() => { if (guestVisit) setLoginOpen(false); }}
      >
        <View style={styles.modalBackdrop}>
          {guestVisit && <PanelBackdrop onClose={() => setLoginOpen(false)} />}
          <View nativeID="arena-modal" style={[styles.card, styles.feedbackCard]}>
            {guestVisit ? (
              <PanelHeader label="Close sign in" onClose={() => setLoginOpen(false)}>
                <Text style={styles.cardTitle}>Sign in to Game Arena</Text>
              </PanelHeader>
            ) : (
              <Text style={styles.cardTitle}>Sign in to Game Arena</Text>
            )}
            <ScrollView contentContainerStyle={styles.feedbackModalBody}>
              <Text style={styles.copy}>
                Sign in to restore games from a previous visit, or continue as a guest.
              </Text>
              <View nativeID="arena-wallet-explainer" style={styles.walletExplainer}>
                <Text style={styles.walletExplainerTitle}>
                  {sessionToken ? "Active: Account wallet" : guestVisit ? "Active: Guest wallet" : "Guest wallet vs. Account wallet"}
                </Text>
                <Text style={styles.copy}>
                  Guest AC belongs to a Guest wallet tied to a guest ID saved on this device. Signing in switches you to your account&apos;s Account wallet, so the displayed balance can change.
                </Text>
                <Text style={styles.copy}>
                  Guest AC transfers only when you create a new account for the first time. If you already have an account and sign back in, your guest AC does not transfer and your account keeps its own saved AC. Account AC stays with your account when you sign out.
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                nativeID="arena-provider-google" style={[styles.providerButton, styles.googleButton]}
                disabled={loginBusy}
                onPress={() => void finishLogin("google")}
              >
                <View style={styles.providerContent}><View style={styles.providerIcon}><GoogleMark /></View><Text style={[styles.googleLabel, styles.providerLabel]}>Continue with Google</Text></View>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                nativeID="arena-provider-facebook" style={[styles.providerButton, styles.facebookButton]}
                disabled={loginBusy}
                onPress={() => void finishLogin("facebook")}
              >
                <View style={styles.providerContent}><View style={styles.providerIcon}><FacebookMark /></View><Text style={[styles.facebookLabel, styles.providerLabel]}>Continue with Facebook</Text></View>
              </Pressable>
              {loginError ? <Text style={styles.error}>{loginError}</Text> : null}
              {loginBusy ? <Text style={styles.status}>Signing in…</Text> : null}
              <Pressable
                accessibilityRole="button"
                nativeID="arena-guest-continue"
                disabled={loginBusy}
                onPress={() => continueAsGuest(savedName)}
                style={styles.guestContinue}
              >
                <Text style={styles.link}>Continue as guest</Text>
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </Modal>

      <Modal visible={howToOpen} transparent animationType="fade" onRequestClose={() => setHowToOpen(false)}>
        <View style={styles.modalBackdrop}>
          <PanelBackdrop onClose={() => setHowToOpen(false)} />
          <View nativeID="arena-modal" style={[styles.card, styles.feedbackCard]}>
            <PanelHeader label="Close how to play" onClose={() => setHowToOpen(false)}>
              <Text style={styles.cardTitle}>How to play {gameTitle}</Text>
            </PanelHeader>
            <ScrollView contentContainerStyle={styles.feedbackModalBody}>
              {howTo.map((line) => (
                <Text key={line} style={styles.copy}>
                  • {line}
                </Text>
              ))}
              <Pressable nativeID="arena-modal-close" accessibilityRole="button" style={styles.secondaryButton} onPress={() => setHowToOpen(false)}>
                <Text style={styles.secondaryLabel}>Close</Text>
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </Modal>

      <Modal visible={badgesOpen} transparent animationType="fade" onRequestClose={() => setBadgesOpen(false)}>
        <View style={styles.modalBackdrop}>
          <PanelBackdrop onClose={() => setBadgesOpen(false)} />
          <View nativeID="arena-modal" style={[styles.card, styles.feedbackCard]}>
            <PanelHeader label="Close challenges" onClose={() => setBadgesOpen(false)}>
              <Text style={styles.cardTitle}>{ownChallenges ? `Today's ${ownName} Challenges` : "Today's Challenges"}</Text>
            </PanelHeader>
            <ScrollView contentContainerStyle={styles.feedbackModalBody}>
              <View style={styles.badgeCopyRow}>
                <ArenaCoin size={18} />
                <Text style={[styles.copy, styles.badgeCopyText]}>
                  {ownChallenges
                    ? "Complete today's " + ownName + " challenges to earn " + CURRENCY_NAME + " (" + CURRENCY_CODE + "). Progress counts across your " + ownName + " games today."
                    : "Complete today's challenges to earn " + CURRENCY_NAME + " (" + CURRENCY_CODE + "). Progress counts across all your games today."}
                </Text>
              </View>
              {(ownChallenges ? ownChallenges.length > 0 : Boolean(wallet?.challenge)) ? (
                <>
                  {(ownChallenges
                    ? ownChallenges
                    : wallet!.challenges && wallet!.challenges.length > 0
                      ? wallet!.challenges
                      : [wallet!.challenge!]
                  ).map(
                    (challenge) => (
                      <View key={challenge.id} style={styles.feedbackItem}>
                        <Text style={styles.feedbackItemMeta}>Today&apos;s challenge</Text>
                        <View style={styles.badgeCopyRow}>
                          <Text style={styles.feedbackItemMeta}>
                            {challenge.name} ·{" "}
                            {challenge.claimed ? "Completed" : `${challenge.progress} / ${challenge.target}`} ·{" "}
                            {challenge.claimed ? "Earned" : "Reward"} +{challenge.reward_ac}
                          </Text>
                          <ArenaCoin size={16} />
                          <Text style={styles.feedbackItemMeta}>{CURRENCY_CODE}</Text>
                        </View>
                        <Text style={styles.copy}>{challenge.description}</Text>
                        <View style={styles.challengeTrack}>
                          <View
                            style={[
                              styles.challengeFill,
                              {
                                width: `${Math.min(
                                  100,
                                  Math.round((challenge.progress / Math.max(1, challenge.target)) * 100),
                                )}%`,
                              },
                            ]}
                          />
                        </View>
                      </View>
                    ),
                  )}
                  {ownChallenges ? (
                    <Text style={styles.copy}>{challengeResetLabel(ownChallenges[0])}</Text>
                  ) : (
                    <Text style={styles.copy}>{challengeResetLabel(wallet!.challenge!)}</Text>
                  )}
                </>
              ) : (
                <Text style={styles.copy}>Today&apos;s challenges load when you are signed in or playing as a guest.</Text>
              )}
              <Pressable nativeID="arena-modal-close" accessibilityRole="button" style={styles.secondaryButton} onPress={() => setBadgesOpen(false)}>
                <Text style={styles.secondaryLabel}>Close</Text>
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </Modal>

      <SettingsPanel
        visible={settingsOpen}
        nameOnly={settingsMode === "guestName"}
        gamePaused={settingsOpen && !!currentGame && gameStatus(currentGame)?.mode === "solo"}
        onClose={() => setSettingsOpen(false)}
        currentName={savedName}
        signedIn={Boolean(sessionToken && profile)}
        onEditGamerId={() => { setSettingsOpen(false); setGamerIdEditing(true); }}
        buildDetails={<><BuildDetails info={build} guest={!sessionToken} /><FeedbackPrivacy /></>}
        onSaveName={saveSettingsName}
        apiBase={apiBase}
        sessionToken={sessionToken}
        accountOwnerKey={profile?.progress_scope}
        onAccountDeleted={(identity) => void handleAccountDeleted(identity)}
      />

      {gamerIdMode && profile ? (
        <GamerIdDialog
          key={gamerIdMode}
          mode={gamerIdMode}
          profile={profile}
          apiBase={apiBase}
          token={sessionToken}
          onSaved={handleGamerIdSaved}
          onClose={() => setGamerIdEditing(false)}
          onSignOut={() => void signOut()}
        />
      ) : null}

      <Modal visible={accountDeletedNotice} transparent animationType="fade" onRequestClose={() => setAccountDeletedNotice(false)}>
        <View style={styles.modalBackdrop}>
          <PanelBackdrop onClose={() => setAccountDeletedNotice(false)} />
          <View nativeID="account-deleted-notice" style={[styles.card, styles.feedbackCard]}>
            <PanelHeader label="Close account deleted notice" onClose={() => setAccountDeletedNotice(false)}>
              <Text style={styles.cardTitle} accessibilityLiveRegion="polite">Account deleted</Text>
            </PanelHeader>
            <Text style={styles.copy}>
              Your Game Arena account was deleted. You are signed out, and that account can no longer be used.
            </Text>
            <Pressable
              nativeID="account-deleted-close"
              accessibilityRole="button"
              accessibilityLabel="Close account deleted confirmation"
              style={styles.secondaryButton}
              onPress={() => setAccountDeletedNotice(false)}
            >
              <Text style={styles.secondaryLabel}>Close</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Live presence for Developer > Active Players Online: a leaf that renders nothing. */}
      {presence.PresenceHeartbeat ? (
        <presence.PresenceHeartbeat
          apiBase={apiBase}
          shell={{
            screen: leaderboardOpen ? "leaderboard" : screen,
            developerOpen,
            settingsOpen,
            feedbackOpen,
            loginOpen,
            hoopsFinished: resultOpen,
            hoopsOnline: !!hoops,
          }}
          identity={{ displayName: profile?.display_name || savedName || "", token: sessionToken, guestId: guestVisit ? guestId : undefined }}
          enabled={authReady && backgroundStartup}
          getPlaySession={observedPlaySession}
          club={screen === "club" ? { slug: clubCard.slug.replace(/-/g, "_"), title: clubCard.title } : null}
        />
      ) : null}

      {isDeveloper && developerOpen && (
        <DeveloperTools apiBase={apiBase} token={sessionToken} canReloadAc={Boolean(profile?.can_reload_ac)}
          onOwnBalanceChange={() => void refreshWallet()} onGameStatusChange={onGameStatusChange} onClose={() => setDeveloperOpen(false)} />
      )}

      <Modal visible={feedbackOpen} transparent animationType="fade" accessibilityLabel="Send feedback" onRequestClose={() => setFeedbackOpen(false)}>
        <View style={styles.modalBackdrop}>
          <PanelBackdrop onClose={() => setFeedbackOpen(false)} />
          <View nativeID="arena-modal" style={[styles.card, styles.feedbackCard]}>
            <PanelHeader nativeID="feedback-close" label="Close feedback" onClose={() => setFeedbackOpen(false)}>
              <Text style={styles.cardTitle}>Send feedback</Text>
            </PanelHeader>
            <ScrollView contentContainerStyle={styles.feedbackModalBody}>
              {feedbackGameTitle ? <Text style={styles.label}>Game: {feedbackGameTitle}</Text> : null}
              <Text style={styles.label}>Type</Text>
              <View style={styles.kindRow}>
                {(Object.keys(feedbackTypes) as FeedbackKind[]).map(kind => (
                  <Pressable key={kind} accessibilityRole="button" disabled={sendingFeedback}
                    nativeID="arena-kind"
                    accessibilityState={{ selected: feedbackKind === kind }}
                    aria-pressed={feedbackKind === kind}
                    style={[styles.kindButton, feedbackKind === kind && styles.kindSelected]}
                    onPress={() => setFeedbackKind(kind)}>
                    <Text style={styles.kindLabel}>{feedbackTypes[kind]}</Text>
                  </Pressable>
                ))}
              </View>
              <Text style={styles.label}>Priority</Text>
              <View style={styles.kindRow}>
                {(Object.keys(priorities) as FeedbackPriority[]).map(level => (
                  <Pressable key={level} accessibilityRole="button" disabled={sendingFeedback}
                    nativeID="arena-kind"
                    accessibilityState={{ selected: priority === level }}
                    aria-pressed={priority === level}
                    style={[styles.kindButton, styles.priorityButton, priority === level && styles.kindSelected]}
                    onPress={() => setPriority(level)}>
                    <Text style={styles.kindLabel}>{level}</Text>
                    <Text style={styles.hint}>{priorities[level]}</Text>
                  </Pressable>
                ))}
              </View>
              <FeedbackPrivacy />
              <Text style={styles.copy}>Private to you and authorized reviewers. Never include passwords or tokens.</Text>
              {!profile && <Text style={styles.hint}>You can check guest reports until you refresh or leave this session. Sign in before submitting to keep access.</Text>}
              <Text style={styles.label}>Message</Text>
              <TextInput
                ref={feedbackInput}
                editable={!sendingFeedback}
                accessibilityLabel="Message"
                value={feedbackMessage}
                onChangeText={(value) => {
                  setFeedbackMessage(value);
                  if (feedbackStatus === EMPTY_FEEDBACK_MESSAGE && value.trim()) {
                    setFeedbackStatus("");
                  }
                }}
                maxLength={1000}
                multiline
                placeholder="What happened, or what should we add?"
                placeholderTextColor="#8d7564"
                style={[styles.input, styles.textarea]}
              />
              <Text
                nativeID="feedback-character-count"
                accessibilityLiveRegion="polite"
                accessibilityLabel={feedbackCharacterCount(feedbackMessage).label + " characters"}
                style={[styles.hint, feedbackCharacterCount(feedbackMessage).atLimit && styles.error]}
              >
                {feedbackCharacterCount(feedbackMessage).label}
                {feedbackCharacterCount(feedbackMessage).warning ? "  " + feedbackCharacterCount(feedbackMessage).warning : ""}
              </Text>
              <Text
                accessibilityLiveRegion="polite"
                style={[styles.status, feedbackStatus === EMPTY_FEEDBACK_MESSAGE && styles.error]}
              >
                {feedbackStatus}
              </Text>
              <View style={styles.feedbackActions}>
                <Pressable accessibilityRole="button" style={styles.secondaryButton} onPress={() => setFeedbackOpen(false)}>
                  <Text style={styles.secondaryLabel}>Cancel</Text>
                </Pressable>
                <Pressable nativeID="arena-primary" accessibilityRole="button" disabled={sendingFeedback} style={styles.primaryButton} onPress={() => void sendFeedback()}>
                  <Text style={styles.primaryLabel}>Send</Text>
                </Pressable>
              </View>
              <Text style={styles.cardTitle}>My reports</Text>
              {feedbackListError ? <Text style={styles.error}>{feedbackListError}</Text> : null}
              {feedbackLoading && feedbackItems.length === 0 && !feedbackListError ? (
                <Text accessibilityLiveRegion="polite" style={styles.copy}>Loading your reports…</Text>
              ) : null}
              {!feedbackLoading && feedbackLoaded && feedbackItems.length === 0 && !feedbackListError ? (
                <Text style={styles.copy}>You haven’t submitted any reports yet.</Text>
              ) : null}
              {feedbackItems.map((item) => (
                <View key={item.id} style={styles.feedbackItem}>
                  <Text style={styles.feedbackItemMeta}>
                    #{item.id} · {item.priority ?? "P2"} · {feedbackTypes[item.kind] ?? item.kind} · {feedbackStates[item.status]}
                  </Text>
                  {item.reported_game ? <Text style={styles.hint}>
                    Game: {ARENA_CARDS.find(card => card.slug === item.reported_game)?.title ?? item.reported_game}
                  </Text> : null}
                  <Text style={styles.copy}>{item.message}</Text>
                  {item.pr_details ? <Text selectable style={styles.hint}>{item.pr_details}</Text> : null}
                  {item.implementation ? <Text style={styles.hint}>{item.implementation}</Text> : null}
                </View>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
      {leaveRequest ? (
        <LeaveGameDialog
          title={leaveRequest.game.card.title}
          canPause={availableGames?.[leaveRequest.game.card.slug] === "active" &&
            (leaveRequest.status.mode === "solo" || !!(leaveRequest.online?.live && leaveRequest.online.setPause))}
          online={leaveRequest.status.mode === "online"}
          busy={pauseBusy}
          error={pauseError}
          onStay={() => { if (!requestedPause.current) setLeaveRequest(null); }}
          onPause={() => finishLeave(true)}
          onQuit={() => finishLeave(false)}
        />
      ) : null}
      {activeSharedPause && currentMatch && !otherDialogOpen && !leaving ? (
        <OnlinePauseDialog
          mine={activeSharedPause.by === currentMatch.seat}
          ready={activeSharedPause.ready[currentMatch.seat]}
          busy={pauseBusy}
          error={pauseError}
          onWait={() => void changeOnlinePause(currentMatch, "ready")}
          onPark={currentGame && availableGames?.[currentGame.card.slug] === "active" ? parkSharedMatch : undefined}
          onExit={exitSharedMatch}
        />
      ) : null}
      {parkedResult ? <ParkedMatchNotice {...parkedResult} onClose={() => setParkedResult(null)} /> : null}
      {canShowQueue("hyper_puck") ? <HyperPuckQueueOverlay
        inHyperPuck={screen === "hyperpuck"}
        onReturn={() => {
          // A pairing that completes while browsing can preserve a different solo game.
          const game = GAME_ROUTES.find(route => route.screen === "hyperpuck");
          if (!game) return;
          const transition = parkForIncoming(game, getOnlineSession().matchId || undefined);
          if (transition === "cancel") leaveHyperPuck();
          if (transition !== "show") return;
          showGame(game);
          setLeaveRequest(null);
          setLeaderboardOpen(false);
          setQueueOpen(false);
          setMenuOpen(false);
          setSettingsOpen(false);
          setFeedbackOpen(false);
          setHowToOpen(false);
          setBadgesOpen(false);
          setLoginOpen(false);
          setCookieSettingsOpen(false);
        }}
      /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#0b0f1c" },
  arenaScreen: { backgroundColor: "#2a160c" },
  arenaFill: { flex: 1, overflow: "hidden" },
  matchBars: { zIndex: 1200, justifyContent: "center", alignItems: "center", gap: 4 },
  queueBar: { alignItems: "center", zIndex: 1 },
  queueDock: { position: "absolute", zIndex: 31, alignItems: "center" },
  queueRow: { zIndex: 31, alignItems: "center", justifyContent: "center", paddingHorizontal: 8 },
  playerDock: {
    position: "absolute",
    top: 12,
    left: 12,
    right: 12,
    zIndex: 30,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  inlineDock: { position: "relative", top: 0, left: 0, right: 0, alignItems: "center" },
  currencyDock: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 12 },
  stackedWallet: { flexDirection: "column", alignItems: "flex-end", gap: 10 },
  stackedWalletAuth: { position: "absolute", left: 0, bottom: 0 },
  stackedWalletChip: { paddingHorizontal: 8 },
  accountDock: { flex: 1, minWidth: 0, alignItems: "flex-end", gap: 10 },
  accountRow: { alignSelf: "stretch", flexDirection: "row", alignItems: "flex-start", gap: 8 },
  accountName: { flex: 1, minWidth: 0, alignItems: "flex-start" },
  gamerChip: { gap: 4, minHeight: 36, minWidth: 0, maxWidth: "100%", flexShrink: 1, paddingVertical: 2, paddingLeft: 12, paddingRight: 3 },
  gamerName: { flexShrink: 1, minWidth: 0 },
  gamerNameSmall: { fontSize: 11, lineHeight: 14 },
  gamerEdit: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "rgba(255, 214, 140, 0.45)", backgroundColor: "rgba(255, 210, 122, 0.12)" },
  gamerEditHover: { borderColor: "#ffe9b8", backgroundColor: "rgba(255, 210, 122, 0.3)" },
  playerLabel: { color: "#ffe2a8", fontSize: 13, lineHeight: 17, fontWeight: "700" },
  walletOwnerLabel: { color: "#ffe2a8", fontSize: 11, lineHeight: 14, fontWeight: "700", letterSpacing: 0.3, marginRight: 8 },
  walletButton: { cursor: "pointer" },
  walletButtonHover: { borderColor: "#ffe2a8" },
  walletButtonPressed: { opacity: 0.92 },
  walletButtonOpen: { borderColor: "#ffe2a8" },
  walletInfoDot: {
    width: 16,
    height: 16,
    borderRadius: 8,
    marginLeft: 8,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "rgba(255, 226, 168, 0.75)",
    backgroundColor: "rgba(255, 210, 122, 0.14)",
  },
  walletInfoGlyph: { color: "#ffe2a8", fontSize: 11, lineHeight: 13, fontWeight: "900", fontStyle: "italic" },
  acCard: { gap: 14, paddingTop: 22 },
  acHeader: { flexDirection: "row", alignItems: "center", gap: 12 },
  acHeaderCoin: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255, 196, 100, 0.10)",
    borderWidth: 1,
    borderColor: "rgba(240, 195, 106, 0.45)",
  },
  acHeaderText: { flex: 1, gap: 6, alignItems: "flex-start" },
  acStatusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 3,
    paddingHorizontal: 9,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(240, 195, 106, 0.5)",
    backgroundColor: "rgba(255, 196, 100, 0.10)",
  },
  acStatusDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "#ffb45e" },
  acStatusLabel: { color: "#ffd98a", fontSize: 11, lineHeight: 14, fontWeight: "800", letterSpacing: 0.6, textTransform: "uppercase" },
  acGoldLine: { height: 1, backgroundColor: "rgba(240, 195, 106, 0.28)" },
  acBalancePanel: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(242, 200, 116, 0.55)",
    backgroundColor: "rgba(78, 48, 24, 0.45)",
  },
  acBalanceLabel: { color: "#ffe2a8", fontSize: 14, lineHeight: 18, fontWeight: "800" },
  acBalanceOwner: { color: "#cbb8a4", fontSize: 12, lineHeight: 16, fontWeight: "600", marginTop: 2 },
  acBalanceAmount: { fontSize: 24, lineHeight: 30, color: "#ffd98a" },
  acPoints: { gap: 10 },
  acPoint: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  acPointMark: {
    width: 22,
    height: 22,
    borderRadius: 11,
    marginTop: 0,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255, 196, 100, 0.14)",
    borderWidth: 1,
    borderColor: "rgba(240, 195, 106, 0.55)",
  },
  acPointGlyph: { color: "#ffd98a", fontSize: 11, lineHeight: 14, fontWeight: "900" },
  acPointText: { flex: 1, color: "#e8dccb" },
  acTerms: {
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(240, 195, 106, 0.42)",
    backgroundColor: "rgba(30, 17, 9, 0.55)",
    overflow: "hidden",
  },
  acTermsToggle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 48,
    paddingVertical: 9,
    paddingHorizontal: 14,
    cursor: "pointer",
  },
  acTermsTogglePressed: { backgroundColor: "rgba(255, 196, 100, 0.10)" },
  acTermsToggleText: { flex: 1, gap: 2 },
  acTermsTitle: { color: "#ffe2a8", fontSize: 14, lineHeight: 18, fontWeight: "800", letterSpacing: 0.2 },
  acTermsHint: { color: "#cbb8a4", fontSize: 12, lineHeight: 16, fontWeight: "600" },
  acTermsChevron: { color: "#ffd98a", fontSize: 16, lineHeight: 20, fontWeight: "900", width: 18, textAlign: "center" },
  acTermsBody: {
    gap: 8,
    paddingTop: 10,
    paddingBottom: 12,
    paddingHorizontal: 14,
    borderTopWidth: 1,
    borderTopColor: "rgba(240, 195, 106, 0.24)",
  },
  acTermsItem: { color: "#e8dccb", fontSize: 13, lineHeight: 18 },
  acTermsLead: { color: "#ffd98a", fontWeight: "800" },
  acTermsNote: { color: "#cbb8a4", fontSize: 11.5, lineHeight: 16, fontStyle: "italic", marginTop: 2 },
  walletExplainer: {
    borderColor: "rgba(240, 195, 106, 0.45)",
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    gap: 6,
    backgroundColor: "rgba(30, 17, 9, 0.55)",
  },
  walletExplainerTitle: { color: "#ffd27a", fontSize: 13, lineHeight: 17, fontWeight: "800" },
  currencyChip: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(30, 17, 9, 0.92)",
    borderColor: "#f0c36a",
    borderWidth: 1.5,
    borderRadius: 999,
    paddingVertical: 6,
    paddingHorizontal: 12,
    shadowColor: "#000",
    shadowOpacity: 0.5,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
  badgeNoticeDock: {
    position: "absolute",
    top: 56,
    left: 16,
    right: 16,
    zIndex: 30,
    alignItems: "center",
  },
  badgeNoticeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(27, 18, 12, 0.88)",
    borderRadius: 10,
    paddingVertical: 6,
    paddingHorizontal: 10,
  },
  badgeNotice: {
    color: "#f6efe6",
  },
  badgeCopyRow: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  badgeCopyText: { flex: 1 },
  challengeTrack: {
    height: 10,
    borderRadius: 5,
    backgroundColor: "rgba(255,255,255,0.18)",
    overflow: "hidden",
    marginVertical: 6,
  },
  challengeFill: { height: 10, borderRadius: 5, backgroundColor: "#f5b942" },
  arenaScroll: { backgroundColor: "transparent" },
  shell: { padding: 20, gap: 14, maxWidth: 980, width: "100%", alignSelf: "center" },
  topActions: { flexDirection: "row", alignItems: "center", gap: 10 },
  arenaShell: { maxWidth: "100%", paddingTop: 0, paddingHorizontal: 0, paddingBottom: 28, gap: 0 },
  arenaContentPad: { paddingHorizontal: 20, maxWidth: "100%", width: "100%", alignSelf: "center", zIndex: 2 },
  arena: { alignItems: "center", gap: 12, width: "100%", flex: 1 },
  cookieCard: { gap: 12 },
  cookieBanner: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 16,
    zIndex: 60,
    width: "auto",
    maxWidth: 760,
    alignSelf: "center",
    backgroundColor: "#2a1b13",
    borderColor: "#f0c36a",
    borderWidth: 2,
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 16,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 12,
    shadowColor: "#000",
    shadowOpacity: 0.45,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  cookieCopy: { flexGrow: 1, flexShrink: 1, flexBasis: 320, gap: 4 },
  cookieTitle: { color: "#ffe2a8", fontSize: 17, fontWeight: "700" },
  cookieText: { color: "#f6efe6", lineHeight: 20 },
  cookieButtons: { flexDirection: "row", gap: 10, alignItems: "center" },
  cookieButton: { paddingVertical: 10, paddingHorizontal: 16 },
  cookieDecline: { borderColor: "#d4a24a", borderWidth: 1 },
  arenaFooter: {
    alignSelf: "flex-end", flexDirection: "row", alignItems: "center", flexShrink: 0,
    maxWidth: "100%", paddingHorizontal: 12, paddingVertical: 6, gap: 12, zIndex: 100,
  },
  stackedFooter: { flexDirection: "column", alignItems: "flex-end", gap: 4 },
  cookieAnchor: { position: "absolute", right: 0, bottom: 0 },
  cookieMini: {
    maxWidth: "100%",
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingVertical: 5,
    paddingHorizontal: 9,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#d4a24a",
    backgroundColor: "rgba(42, 27, 19, 0.9)",
  },
  cookieMiniText: { color: "#ffd7a1", fontSize: 13, fontWeight: "700" },
  cookieMiniAccept: { backgroundColor: "#e8772e", borderRadius: 6, paddingVertical: 4, paddingHorizontal: 10, minHeight: 32, justifyContent: "center" },
  cookieMiniAcceptText: { color: "#1b120c", fontSize: 13, fontWeight: "700" },
  cookieMiniDecline: { borderRadius: 6, borderWidth: 1, borderColor: "#5a3a28", paddingVertical: 3, paddingHorizontal: 9, minHeight: 32, justifyContent: "center" },
  cookieMiniDeclineText: { color: "#f6efe6", fontSize: 13, fontWeight: "700" },
  versionCookies: {
    flexDirection: "row", alignItems: "center", maxWidth: "100%", gap: 12,
    paddingHorizontal: 8, borderRadius: 6, backgroundColor: "rgba(42, 27, 19, 0.6)",
  },
  cookieLink: { minHeight: 36, justifyContent: "center" },
  cookieSettingsText: { color: "#ffd7a1", fontSize: 13, fontWeight: "700", textDecorationLine: "underline" },
  welcomeBack: { color: "#ffe2a8", fontSize: 22, fontWeight: "700", textAlign: "center", marginBottom: 2 },
  arenaTitleRow: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    flexWrap: "wrap",
  },
  arenaTitleCenter: { width: "100%", alignItems: "center" },
  arenaShopButton: {
    height: 44, flexShrink: 0, flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 8, paddingHorizontal: 18, borderRadius: 12, borderWidth: 1.5,
    borderColor: "#f0c36a", backgroundColor: "#3a2418",
  },
  arenaShopLabel: { color: "#ffe2a8", fontWeight: "800", fontSize: 14 },
  gameResumeDock: { alignSelf: "flex-end", marginRight: 12 },
  // Lobby paused games float over the tiles as a wood-and-gold tray.
  pausedTray: {
    position: "absolute", zIndex: 90, padding: PAUSED_TRAY_PADDING,
    borderRadius: 14, borderWidth: 1, borderColor: "#d4a24a", backgroundColor: "rgba(42, 22, 12, 0.88)",
    ...Platform.select({
      web: { boxShadow: "0 10px 28px rgba(0, 0, 0, 0.5), inset 0 1px 0 rgba(255, 226, 168, 0.28)" },
      default: { elevation: 10 },
    }),
  },
  pausedClearance: { position: "absolute", top: "100%", left: 0, width: 1 },
  arenaActionButton: {
    backgroundColor: "#3a2418",
    borderColor: "#f0c36a",
    borderWidth: 1.5,
    borderRadius: 12,
    paddingVertical: 7,
    paddingHorizontal: 14,
    shadowColor: "#000",
    shadowOpacity: 0.45,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  arenaGrid: { width: "100%", gap: 16, justifyContent: "center" },
  arenaRow: { flexDirection: "row", flexWrap: "nowrap", gap: 16, width: "100%", alignItems: "center", justifyContent: "center" },
  arenaCard: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
    justifyContent: "flex-end",
    backgroundColor: "#0c1022",
    borderColor: "#e9b95c",
    shadowColor: "#02030a",
    shadowOpacity: 0.6,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
  },
  arenaArt: { ...StyleSheet.absoluteFill },
  arenaCardImage: { ...StyleSheet.absoluteFill, width: "100%", height: "100%" },
  arenaCardPlate: { width: "100%", paddingHorizontal: 6, alignItems: "center", backgroundColor: Platform.OS === "web" ? "transparent" : "rgba(8, 11, 26, 0.82)" },
  arenaTagText: { color: "#ffd98a", fontWeight: "800", letterSpacing: 2.2, textAlign: "center" },
  arenaTitleText: { width: "100%", color: "#ffffff", fontSize: 17, fontWeight: "900", textAlign: "center" },
  arenaBadge: {
    position: "absolute",
    zIndex: 3,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: "rgba(10, 14, 32, 0.66)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.45)",
  },
  arenaBadgeText: { color: "#ffffff", fontWeight: "900", letterSpacing: 1.2 },
  arenaFeedbackWidget: {
    width: "100%",
    maxWidth: 440,
    backgroundColor: "#2a1b13",
    borderColor: "#5a3a28",
    borderWidth: 1,
    borderRadius: 16,
    padding: 18,
    gap: 10,
  },
  arenaFooterActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  arenaFeedbackButton: {
    minHeight: 36, justifyContent: "center", alignItems: "center", paddingHorizontal: 12,
    backgroundColor: "#e8772e", borderColor: "#ffd18a", borderWidth: 1.5, borderRadius: 10,
  },
  feedbackButtonLabel: { color: "#1b0f06", fontSize: 13, fontWeight: "800" },
  link: { color: "#e8772e", fontWeight: "700", textDecorationLine: "underline" },
  // "Continue as guest" keeps its text link look but gets a comfortable 36px tall hit target (WCAG 2.5.8).
  guestContinue: { minHeight: 36, paddingVertical: 8, paddingHorizontal: 12, alignSelf: "center", alignItems: "center", justifyContent: "center" },
  status: { color: "#cbb8a4" },
  copy: { color: "#cbb8a4", lineHeight: 20 },
  hint: { color: "#cbb8a4", marginTop: 8 },
  error: { color: "#f0a8a0" },
  label: { color: "#f6efe6", marginTop: 4 },
  card: {
    backgroundColor: "#1f130c",
    borderColor: "rgba(240, 195, 106, 0.75)",
    borderWidth: 1.5,
    borderRadius: 20,
    padding: 20,
    gap: 10,
    shadowColor: "#000",
    shadowOpacity: 0.55,
    shadowRadius: 28,
    shadowOffset: { width: 0, height: 14 },
  },
  cardTitle: { color: "#ffe2a8", fontSize: 23, fontWeight: "900", letterSpacing: 0.3 },
  input: {
    borderColor: "rgba(240, 195, 106, 0.45)",
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: "#f6efe6",
    backgroundColor: "rgba(8, 5, 3, 0.6)",
  },
  textarea: { minHeight: 110, textAlignVertical: "top" },
  primaryButton: {
    backgroundColor: "#e8772e",
    borderColor: "#ffd18a",
    borderWidth: 1.5,
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 18,
    alignItems: "center",
  },
  primaryLabel: { color: "#1b0f06", fontWeight: "900", letterSpacing: 0.2 },
  secondaryButton: {
    backgroundColor: "#33200f",
    borderColor: "rgba(240, 195, 106, 0.7)",
    borderWidth: 1.5,
    borderRadius: 999,
    paddingVertical: 9,
    paddingHorizontal: 16,
    alignItems: "center",
    shadowColor: "#000",
    shadowOpacity: 0.4,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
  },
  secondaryLabel: { color: "#fff1d6", fontWeight: "800", letterSpacing: 0.2 },
  shootButton: { backgroundColor: "#f08232", borderColor: "#ffd18a", borderWidth: 2, borderRadius: 14, minHeight: 56, alignItems: "center", justifyContent: "center" },
  shootLabel: { color: "#1b0f06", fontWeight: "900", fontSize: 20, letterSpacing: 0.5 },
  boardBody: { gap: 8 },
  board: {
    width: "100%", maxWidth: 980, maxHeight: "90%",
    backgroundColor: "#1f130c",
    borderColor: "rgba(240, 195, 106, 0.75)",
    borderWidth: 1.5,
    borderRadius: 20,
    padding: 20,
    gap: 8,
    shadowColor: "#000",
    shadowOpacity: 0.55,
    shadowRadius: 28,
    shadowOffset: { width: 0, height: 14 },
  },
  boardRow: { color: "#f6efe6" },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(10, 5, 3, 0.76)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  feedbackCard: { width: "100%", maxWidth: 440, maxHeight: "90%" },
  feedbackModalBody: { gap: 10 },
  kindRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  priorityButton: { flexGrow: 1, alignItems: "center", paddingHorizontal: 5 },
  kindButton: {
    minHeight: 44,
    justifyContent: "center",
    borderColor: "rgba(240, 195, 106, 0.45)",
    borderWidth: 1.5,
    borderRadius: 999,
    paddingVertical: 9,
    paddingHorizontal: 16,
    backgroundColor: "rgba(51, 32, 15, 0.8)",
  },
  kindSelected: { backgroundColor: "#5a3416", borderColor: "#ffd98a" },
  kindLabel: { color: "#f6efe6", fontWeight: "700" },
  feedbackActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  feedbackItem: { gap: 4, paddingVertical: 8, borderTopColor: "rgba(240, 195, 106, 0.28)", borderTopWidth: 1 },
  feedbackItemMeta: { color: "#f0c36a", fontWeight: "800" },
  providerButton: {
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  providerContent: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  providerIcon: {
    width: 22,
    height: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  providerLabel: {
    minWidth: 168,
    fontSize: 15,
    letterSpacing: 0.2,
  },
  googleButton: { backgroundColor: "#ffffff" },
  googleLabel: { color: "#1b120c", fontWeight: "700" },
  facebookButton: { backgroundColor: "#1877f2" },
  facebookLabel: { color: "#ffffff", fontWeight: "700" },
});

function FeedbackPrivacy() {
  const [expanded, setExpanded] = useState(false);
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
        onPress={() => setExpanded(value => !value)} style={{ minHeight: 44, justifyContent: "center" }}>
        <Text style={styles.link}>{expanded ? "Hide feedback privacy notice" : "Feedback privacy notice"}</Text>
      </Pressable>
      {expanded ? (
        <View style={{ gap: 8 }}>
          <Text style={styles.copy}>When you send a report, Game Arena stores your message, player name, category, priority, screen, platform, time and app and server versions to investigate issues. We also record your network address when available to limit repeated submissions.</Text>
          <Text style={styles.copy}>Reports are private to you and authorized reviewers. Signed-in reports link to your account. Guest access uses a temporary session. Refreshing ends guest access but does not delete the report.</Text>
          <Text style={styles.copy}>Closed reports stay for 90 days after closure unless a retention hold is set. Open, in-progress, fixed, and deployed reports stay until they are closed. Signed-in players can download or delete account data in Settings → Player. To contact reviewers about your data, choose Privacy in Send feedback and include the report number if known. Leave out sensitive details.</Text>
        </View>
      ) : null}
    </View>
  );
}
