"use strict";
(() => {
  // shared/freeThrow.ts
  var SHOTS_PER_SESSION = 10;
  var IDEAL_POWER = 0.62;
  var POWER_WINDOW = 0.1;
  var AIM_WINDOW = 0.12;
  function createPractice() {
    return {
      phase: "ready",
      shotIndex: 0,
      makes: 0,
      meterTime: 0,
      flightTime: 0,
      resultTimer: 0,
      lastShot: null
    };
  }
  function startPractice(state) {
    Object.assign(state, createPractice());
    state.phase = "aiming";
  }
  function readMeter(meterTime) {
    const direction = Math.sin(meterTime * 2.15);
    const power = 0.5 + 0.42 * Math.sin(meterTime * 2.85 + 0.9);
    return {
      power: clamp(power, 0.05, 0.98),
      direction: clamp(direction, -1, 1)
    };
  }
  function isMake(reading) {
    return Math.abs(reading.power - IDEAL_POWER) <= POWER_WINDOW && Math.abs(reading.direction) <= AIM_WINDOW;
  }
  function buildArc(reading, made) {
    const start = { x: 250, y: 300 };
    const hoop = { x: 760, y: 188 };
    const endX = made ? hoop.x : hoop.x + reading.direction * 70 + (reading.power - IDEAL_POWER) * 40;
    const endY = made ? hoop.y + 8 : hoop.y + 36 + Math.abs(reading.direction) * 20;
    const peak = 70 + reading.power * 150;
    const points = [];
    for (let step = 0; step <= 28; step += 1) {
      const t = step / 28;
      const x = start.x + (endX - start.x) * t;
      const y = start.y + (endY - start.y) * t - Math.sin(Math.PI * t) * peak;
      points.push({ x, y });
    }
    return points;
  }
  function releaseShot(state) {
    if (state.phase !== "aiming") {
      return;
    }
    const reading = readMeter(state.meterTime);
    const made = isMake(reading);
    state.lastShot = {
      made,
      power: reading.power,
      direction: reading.direction,
      arc: buildArc(reading, made)
    };
    state.phase = "flying";
    state.flightTime = 0;
  }
  function updatePractice(state, dt) {
    if (state.phase === "aiming") {
      state.meterTime += dt;
      return;
    }
    if (state.phase === "flying") {
      state.flightTime += dt;
      if (state.flightTime >= 0.9) {
        if (state.lastShot?.made) {
          state.makes += 1;
        }
        state.phase = "result";
        state.resultTimer = 1.15;
      }
      return;
    }
    if (state.phase === "result") {
      state.resultTimer -= dt;
      if (state.resultTimer <= 0) {
        state.shotIndex += 1;
        state.lastShot = null;
        if (state.shotIndex >= SHOTS_PER_SESSION) {
          state.phase = "done";
        } else {
          state.phase = "aiming";
          state.meterTime = 0;
        }
      }
    }
  }
  function flightPoint(shot, flightTime) {
    const progress = clamp(flightTime / 0.9, 0, 1);
    const index = Math.min(shot.arc.length - 1, Math.floor(progress * (shot.arc.length - 1)));
    return shot.arc[index];
  }
  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  // web/src/main.ts
  function required(value, name) {
    if (value == null) {
      throw new Error(`Mini-Basketball page is missing ${name}`);
    }
    return value;
  }
  var canvas = required(document.querySelector("#court"), "court");
  var ctx = required(canvas.getContext("2d"), "canvas context");
  var menu = required(document.querySelector("#menu-overlay"), "menu");
  var over = required(document.querySelector("#over-overlay"), "game over");
  var nameInput = required(document.querySelector("#player-name"), "player name");
  var apiInput = required(document.querySelector("#api-base"), "API URL");
  var startButton = required(document.querySelector("#start-button"), "start");
  var againButton = required(document.querySelector("#again-button"), "play again");
  var shootButton = required(document.querySelector("#shoot-button"), "shoot");
  var finalScore = required(document.querySelector("#final-score"), "final score");
  var submitStatus = required(document.querySelector("#submit-status"), "submit status");
  var leaderboardEl = required(document.querySelector("#leaderboard"), "leaderboard");
  var apiStatus = required(document.querySelector("#api-status"), "API status");
  var practice = createPractice();
  var last = performance.now();
  var submitted = false;
  nameInput.value = localStorage.getItem("mini-basketball-name") || "";
  apiInput.value = localStorage.getItem("mini-basketball-api") || defaultApiBase();
  function nativePlatform() {
    const reported = window.Capacitor && typeof window.Capacitor.getPlatform === "function"
      ? window.Capacitor.getPlatform()
      : "";
    if (reported === "ios" || reported === "android" || reported === "web") {
      return reported;
    }
    if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
      return "ios";
    }
    if (window.Capacitor || /Android/i.test(navigator.userAgent)) {
      return "android";
    }
    return "web";
  }
  function defaultApiBase() {
    const platform = nativePlatform();
    if (platform === "android") {
      return "http://10.0.2.2:8000";
    }
    if (platform === "ios") {
      return "http://127.0.0.1:8000";
    }
    return "";
  }
  function apiBase() {
    const value = apiInput.value.trim().replace(/\/$/, "");
    localStorage.setItem("mini-basketball-api", value);
    return value;
  }
  function playerName() {
    const value = (nameInput.value.trim() || "Player").slice(0, 24);
    localStorage.setItem("mini-basketball-name", value);
    return value;
  }
  async function api(path, init) {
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
        item.textContent = `${entry.player_name} \u2014 ${entry.score} (${entry.platform})`;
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
      apiStatus.textContent = "API offline \u2014 local play only";
    }
  }
  async function submitFinalScore() {
    if (submitted) {
      return;
    }
    submitted = true;
    finalScore.textContent = `${practice.makes} of ${SHOTS_PER_SESSION} free throws`;
    submitStatus.textContent = "Saving score\u2026";
    try {
      await api("/api/scores", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          player_name: playerName(),
          score: practice.makes,
          platform: nativePlatform(),
          shots_made: practice.makes,
          shots_taken: SHOTS_PER_SESSION
        })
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
    const markerX = left + (reading.direction + 1) / 2 * width;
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
  function frame(now) {
    const dt = Math.min(0.033, (now - last) / 1e3);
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
  window.__freeThrow = {
    getState() {
      return {
        phase: practice.phase,
        makes: practice.makes,
        shotIndex: practice.shotIndex,
        lastMade: practice.lastShot?.made ?? null,
        hasArc: Boolean(practice.lastShot?.arc.length)
      };
    }
  };
  void checkApi();
  void refreshLeaderboard();
  requestAnimationFrame(frame);
})();
