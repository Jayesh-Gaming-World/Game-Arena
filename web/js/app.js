(() => {
  const canvas = document.getElementById("court");
  const ctx = canvas.getContext("2d");
  const menu = document.getElementById("menu-overlay");
  const over = document.getElementById("over-overlay");
  const nameInput = document.getElementById("player-name");
  const startButton = document.getElementById("start-button");
  const againButton = document.getElementById("again-button");
  const finalScore = document.getElementById("final-score");
  const submitStatus = document.getElementById("submit-status");
  const leaderboardEl = document.getElementById("leaderboard");
  const apiStatus = document.getElementById("api-status");
  const touch = document.getElementById("touch-controls");

  const game = MiniGame.createGame();
  let last = performance.now();
  let submitted = false;

  nameInput.value = localStorage.getItem("mini-basketball-name") || "";

  function playerName() {
    const value = nameInput.value.trim() || "Player";
    localStorage.setItem("mini-basketball-name", value);
    return value.slice(0, 24);
  }

  function setKey(name, pressed) {
    game.keys[name] = pressed;
  }

  const keyMap = {
    ArrowLeft: "left",
    KeyA: "left",
    ArrowRight: "right",
    KeyD: "right",
    ArrowUp: "jump",
    KeyW: "jump",
    Space: "shoot",
  };

  window.addEventListener("keydown", (event) => {
    const action = keyMap[event.code];
    if (!action) {
      return;
    }
    event.preventDefault();
    setKey(action, true);
  });

  window.addEventListener("keyup", (event) => {
    const action = keyMap[event.code];
    if (!action) {
      return;
    }
    event.preventDefault();
    setKey(action, false);
  });

  touch.querySelectorAll("[data-hold]").forEach((button) => {
    const action = button.getAttribute("data-hold");
    const startHold = (event) => {
      event.preventDefault();
      setKey(action, true);
    };
    const endHold = (event) => {
      event.preventDefault();
      setKey(action, false);
    };
    button.addEventListener("pointerdown", startHold);
    button.addEventListener("pointerup", endHold);
    button.addEventListener("pointerleave", endHold);
  });

  if (window.matchMedia("(pointer: coarse)").matches || window.innerWidth < 900) {
    touch.classList.remove("hidden");
  }

  async function refreshLeaderboard() {
    try {
      const entries = await MiniApi.leaderboard();
      leaderboardEl.innerHTML = "";
      if (!entries.length) {
        const empty = document.createElement("li");
        empty.textContent = "No scores yet. Be the first.";
        leaderboardEl.appendChild(empty);
        return;
      }
      entries.forEach((entry) => {
        const item = document.createElement("li");
        item.textContent = `${entry.player_name} — ${entry.score} (${entry.platform})`;
        leaderboardEl.appendChild(item);
      });
    } catch (error) {
      leaderboardEl.innerHTML = "<li>Leaderboard unavailable.</li>";
    }
  }

  async function checkApi() {
    try {
      await MiniApi.health();
      apiStatus.textContent = "API connected";
    } catch (error) {
      apiStatus.textContent = "API offline — local play only";
    }
  }

  async function submitFinalScore() {
    if (submitted) {
      return;
    }
    submitted = true;
    finalScore.textContent = `Score ${game.score} · ${game.shotsMade}/${game.shotsTaken} made`;
    submitStatus.textContent = "Saving score…";
    try {
      await MiniApi.submitScore({
        player_name: playerName(),
        score: game.score,
        platform: "web",
        shots_made: game.shotsMade,
        shots_taken: game.shotsTaken,
      });
      submitStatus.textContent = "Score saved.";
      await refreshLeaderboard();
    } catch (error) {
      submitStatus.textContent = "Could not save score. You can still play again.";
    }
  }

  function beginGame() {
    playerName();
    submitted = false;
    MiniGame.start(game);
    menu.classList.add("hidden");
    over.classList.add("hidden");
  }

  startButton.addEventListener("click", beginGame);
  againButton.addEventListener("click", beginGame);

  function frame(now) {
    const dt = Math.min(0.033, (now - last) / 1000);
    last = now;
    MiniGame.update(game, dt);
    MiniGame.draw(ctx, game);
    if (game.state === "over" && over.classList.contains("hidden")) {
      over.classList.remove("hidden");
      submitFinalScore();
    }
    requestAnimationFrame(frame);
  }

  window.__miniBasketball = {
    getState() {
      return {
        state: game.state,
        score: game.score,
        timeLeft: game.timeLeft,
        shotsTaken: game.shotsTaken,
        playerX: game.player.x,
      };
    },
  };

  checkApi();
  refreshLeaderboard();
  requestAnimationFrame(frame);
})();
