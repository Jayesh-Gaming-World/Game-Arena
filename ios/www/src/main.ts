import {
  SHOTS_PER_SESSION,
  createPractice,
  flightPoint,
  readMeter,
  releaseShot,
  startPractice,
  updatePractice,
} from "../shared/freeThrow.js";

function required<T>(value: T | null | undefined, name: string): T {
  if (value == null) {
    throw new Error(`Mini-Basketball page is missing ${name}`);
  }
  return value;
}

const canvas = required(document.querySelector<HTMLCanvasElement>("#court"), "court");
const ctx = required(canvas.getContext("2d"), "canvas context");
const menu = required(document.querySelector<HTMLElement>("#menu-overlay"), "menu");
const over = required(document.querySelector<HTMLElement>("#over-overlay"), "game over");
const nameInput = required(document.querySelector<HTMLInputElement>("#player-name"), "player name");
const apiInput = required(document.querySelector<HTMLInputElement>("#api-base"), "API URL");
const startButton = required(document.querySelector<HTMLButtonElement>("#start-button"), "start");
const againButton = required(document.querySelector<HTMLButtonElement>("#again-button"), "play again");
const shootButton = required(document.querySelector<HTMLButtonElement>("#shoot-button"), "shoot");
const finalScore = required(document.querySelector<HTMLElement>("#final-score"), "final score");
const submitStatus = required(document.querySelector<HTMLElement>("#submit-status"), "submit status");
const leaderboardEl = required(document.querySelector<HTMLOListElement>("#leaderboard"), "leaderboard");
const apiStatus = required(document.querySelector<HTMLElement>("#api-status"), "API status");

const practice = createPractice();
let last = performance.now();
let submitted = false;

nameInput.value = localStorage.getItem("mini-basketball-name") || "";
apiInput.value = localStorage.getItem("mini-basketball-api") || defaultApiBase();

type NativePlatform = "web" | "android" | "ios";

function nativePlatform(): NativePlatform {
  const capacitor = (window as Window & { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  const reported = capacitor?.getPlatform?.();
  if (reported === "ios" || reported === "android" || reported === "web") {
    return reported;
  }
  if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    return "ios";
  }
  if (capacitor || /Android/i.test(navigator.userAgent)) {
    return "android";
  }
  return "web";
}

function defaultApiBase(): string {
  const platform = nativePlatform();
  if (platform === "android") {
    return "http://10.0.2.2:8000";
  }
  if (platform === "ios") {
    return "http://127.0.0.1:8000";
  }
  return "";
}

function apiBase(): string {
  const value = apiInput.value.trim().replace(/\/$/, "");
  localStorage.setItem("mini-basketball-api", value);
  return value;
}

function playerName(): string {
  const value = (nameInput.value.trim() || "Player").slice(0, 24);
  localStorage.setItem("mini-basketball-name", value);
  return value;
}

async function api(path: string, init?: RequestInit) {
  const response = await fetch(`${apiBase()}${path}`, init);
  if (!response.ok) {
    throw new Error(await response.text());
  }
  return response.json();
}

async function refreshLeaderboard() {
  try {
    const entries = await api("/api/leaderboard");
    leaderboardEl.innerHTML = "";
    if (!entries.length) {
      const empty = document.createElement("li");
      empty.textContent = "No scores yet. Be the first.";
      leaderboardEl.appendChild(empty);
      return;
    }
    for (const entry of entries) {
      const item = document.createElement("li");
      item.textContent = `${entry.player_name} — ${entry.score} (${entry.platform})`;
      leaderboardEl.appendChild(item);
    }
  } catch {
    leaderboardEl.innerHTML = "<li>Leaderboard unavailable.</li>";
  }
}

async function checkApi() {
  try {
    await api("/health");
    apiStatus.textContent = "API connected";
  } catch {
    apiStatus.textContent = "API offline — local play only";
  }
}

async function submitFinalScore() {
  if (submitted) {
    return;
  }
  submitted = true;
  finalScore.textContent = `${practice.makes} of ${SHOTS_PER_SESSION} free throws`;
  submitStatus.textContent = "Saving score…";
  try {
    await api("/api/scores", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        player_name: playerName(),
        score: practice.makes,
        platform: nativePlatform(),
        shots_made: practice.makes,
        shots_taken: SHOTS_PER_SESSION,
      }),
    });
    submitStatus.textContent = "Score saved.";
    await refreshLeaderboard();
  } catch {
    submitStatus.textContent = "Could not save score. You can still practice again.";
  }
}

function beginPractice() {
  playerName();
  apiBase();
  submitted = false;
  startPractice(practice);
  menu.classList.add("hidden");
  over.classList.add("hidden");
}

function shoot() {
  releaseShot(practice);
}

startButton.addEventListener("click", beginPractice);
againButton.addEventListener("click", beginPractice);
shootButton.addEventListener("click", shoot);
window.addEventListener("keydown", (event) => {
  if (event.code === "Space" || event.code === "Enter") {
    event.preventDefault();
    if (practice.phase === "ready" || practice.phase === "done") {
      return;
    }
    shoot();
  }
});

function drawCourt() {
  ctx.fillStyle = "#d0894d";
  ctx.fillRect(0, 0, 960, 540);
  ctx.fillStyle = "#c4783d";
  for (let x = 0; x < 960; x += 48) {
    ctx.fillRect(x, 0, 24, 540);
  }
  ctx.strokeStyle = "#f3e2c8";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(180, 470);
  ctx.lineTo(420, 470);
  ctx.stroke();
  ctx.strokeRect(700, 430, 180, 8);

  ctx.fillStyle = "#f4efe8";
  ctx.fillRect(812, 120, 10, 110);
  ctx.fillStyle = "#d9d3cb";
  ctx.fillRect(778, 132, 44, 58);
  ctx.strokeStyle = "#e25822";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(742, 198);
  ctx.lineTo(798, 198);
  ctx.stroke();

  ctx.fillStyle = "#1f4e79";
  ctx.fillRect(228, 332, 34, 70);
  ctx.fillStyle = "#f0c7a0";
  ctx.beginPath();
  ctx.arc(245, 318, 16, 0, Math.PI * 2);
  ctx.fill();
}

function drawMeter() {
  if (practice.phase !== "aiming") {
    return;
  }
  const reading = readMeter(practice.meterTime);
  const left = 300;
  const top = 455;
  const width = 360;
  const height = 58;
  ctx.fillStyle = "rgba(27, 18, 12, 0.78)";
  ctx.fillRect(left, top, width, height);
  ctx.strokeStyle = "#f6efe6";
  ctx.strokeRect(left, top, width, height);
  ctx.fillStyle = "rgba(125, 206, 130, 0.35)";
  ctx.fillRect(left + width * 0.38, top + height * 0.28, width * 0.24, height * 0.44);
  const markerX = left + ((reading.direction + 1) / 2) * width;
  const markerY = top + (1 - reading.power) * height;
  ctx.fillStyle = "#ffe08a";
  ctx.beginPath();
  ctx.arc(markerX, markerY, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#f6efe6";
  ctx.font = "14px Trebuchet MS, sans-serif";
  ctx.fillText("Shot meter: left/right is direction, up/down is power", left, top - 8);
}

function drawShot() {
  const shot = practice.lastShot;
  if (!shot) {
    ctx.fillStyle = "#e8772e";
    ctx.beginPath();
    ctx.arc(250, 300, 11, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.strokeStyle = "rgba(255, 244, 214, 0.9)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  shot.arc.forEach((point, index) => {
    if (index === 0) {
      ctx.moveTo(point.x, point.y);
    } else {
      ctx.lineTo(point.x, point.y);
    }
  });
  ctx.stroke();
  const ball = practice.phase === "flying" ? flightPoint(shot, practice.flightTime) : shot.arc[shot.arc.length - 1];
  ctx.fillStyle = "#e8772e";
  ctx.beginPath();
  ctx.arc(ball.x, ball.y, 11, 0, Math.PI * 2);
  ctx.fill();
}

function drawHud() {
  ctx.fillStyle = "rgba(27, 18, 12, 0.72)";
  ctx.fillRect(24, 18, 280, 70);
  ctx.fillStyle = "#f6efe6";
  ctx.font = "700 22px Trebuchet MS, sans-serif";
  ctx.fillText(`Makes ${practice.makes}`, 40, 48);
  ctx.font = "16px Trebuchet MS, sans-serif";
  const shotNumber = Math.min(practice.shotIndex + 1, SHOTS_PER_SESSION);
  ctx.fillText(`Free throw ${shotNumber} / ${SHOTS_PER_SESSION}`, 40, 72);

  if (practice.phase === "result" && practice.lastShot) {
    ctx.font = "700 48px Trebuchet MS, sans-serif";
    ctx.fillStyle = practice.lastShot.made ? "#d9ffd4" : "#ffd0c4";
    ctx.fillText(practice.lastShot.made ? "MAKE" : "MISS", 400, 120);
  }
}

function frame(now: number) {
  const dt = Math.min(0.033, (now - last) / 1000);
  last = now;
  updatePractice(practice, dt);
  drawCourt();
  drawShot();
  drawMeter();
  drawHud();
  if (practice.phase === "done" && over.classList.contains("hidden")) {
    over.classList.remove("hidden");
    void submitFinalScore();
  }
  requestAnimationFrame(frame);
}

(window as Window & { __freeThrow?: unknown }).__freeThrow = {
  getState() {
    return {
      phase: practice.phase,
      makes: practice.makes,
      shotIndex: practice.shotIndex,
      lastMade: practice.lastShot?.made ?? null,
      hasArc: Boolean(practice.lastShot?.arc.length),
    };
  },
};

void checkApi();
void refreshLeaderboard();
requestAnimationFrame(frame);
