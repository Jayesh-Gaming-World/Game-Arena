const MiniGame = (() => {
  const WIDTH = 960;
  const HEIGHT = 540;
  const GROUND = 468;
  const GRAVITY = 1650;
  const HOOP = { x: 812, y: 214, rim: 28 };
  const THREE_LINE = 430;

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function createGame() {
    return {
      state: "menu",
      timeLeft: 60,
      score: 0,
      shotsMade: 0,
      shotsTaken: 0,
      message: "",
      messageTimer: 0,
      keys: { left: false, right: false, jump: false, shoot: false },
      player: { x: 180, y: GROUND, vx: 0, vy: 0, facing: 1, onGround: true, holding: true },
      ball: { x: 196, y: GROUND - 28, vx: 0, vy: 0, live: false, scored: false },
      charge: 0,
      charging: false,
      hoopFlash: 0,
    };
  }

  function resetBall(game) {
    const player = game.player;
    game.ball.x = player.x + player.facing * 16;
    game.ball.y = player.y - 28;
    game.ball.vx = 0;
    game.ball.vy = 0;
    game.ball.live = false;
    game.ball.scored = false;
    player.holding = true;
  }

  function start(game) {
    const fresh = createGame();
    Object.assign(game, fresh);
    game.state = "playing";
    game.timeLeft = 60;
  }

  function shoot(game) {
    if (!game.player.holding || game.ball.live || game.state !== "playing") {
      return;
    }
    const power = clamp(game.charge, 0.18, 1);
    const player = game.player;
    const ball = game.ball;
    const targetX = HOOP.x;
    const targetY = HOOP.y;
    const dx = targetX - (player.x + 10);
    const distance = Math.abs(dx);
    const ideal = clamp(0.38 + distance / 1400, 0.42, 0.92);
    const error = power - ideal;
    const flight = 0.72 + distance / 900;
    ball.x = player.x + player.facing * 18;
    ball.y = player.y - 46;
    ball.vx = dx / flight + error * 90;
    ball.vy = (targetY - ball.y) / flight - 0.5 * GRAVITY * flight + error * 40;
    ball.live = true;
    ball.scored = false;
    player.holding = false;
    game.shotsTaken += 1;
    game.charging = false;
    game.charge = 0;
  }

  function update(game, dt) {
    if (game.state !== "playing") {
      return;
    }

    game.timeLeft -= dt;
    if (game.timeLeft <= 0) {
      game.timeLeft = 0;
      game.state = "over";
      return;
    }

    if (game.messageTimer > 0) {
      game.messageTimer -= dt;
    }
    if (game.hoopFlash > 0) {
      game.hoopFlash -= dt;
    }

    const player = game.player;
    const move = (game.keys.right ? 1 : 0) - (game.keys.left ? 1 : 0);
    player.vx = move * 280;
    if (move !== 0) {
      player.facing = move;
    }
    if (game.keys.jump && player.onGround) {
      player.vy = -620;
      player.onGround = false;
    }

    player.vy += GRAVITY * dt;
    player.x = clamp(player.x + player.vx * dt, 48, WIDTH - 80);
    player.y += player.vy * dt;
    if (player.y >= GROUND) {
      player.y = GROUND;
      player.vy = 0;
      player.onGround = true;
    }

    if (game.keys.shoot && player.holding) {
      game.charging = true;
      game.charge = (Math.sin(performance.now() / 180) + 1) / 2;
    } else if (game.charging) {
      shoot(game);
    }

    const ball = game.ball;
    if (player.holding) {
      ball.x = player.x + player.facing * 16;
      ball.y = player.y - 28 + Math.sin(performance.now() / 120) * 3;
    } else if (ball.live) {
      const previousY = ball.y;
      ball.vy += GRAVITY * dt;
      ball.x += ball.vx * dt;
      ball.y += ball.vy * dt;

      const rimLeft = HOOP.x - HOOP.rim;
      const rimRight = HOOP.x + HOOP.rim;
      if (
        !ball.scored &&
        ball.vy > 0 &&
        previousY < HOOP.y &&
        ball.y >= HOOP.y &&
        ball.x > rimLeft + 6 &&
        ball.x < rimRight - 6
      ) {
        ball.scored = true;
        const points = player.x < THREE_LINE ? 3 : 2;
        game.score += points;
        game.shotsMade += 1;
        game.hoopFlash = 0.45;
        game.message = points === 3 ? "Three!" : "Bucket!";
        game.messageTimer = 0.8;
      }

      const hitLeftRim = Math.hypot(ball.x - rimLeft, ball.y - HOOP.y) < 12;
      const hitRightRim = Math.hypot(ball.x - rimRight, ball.y - HOOP.y) < 12;
      if ((hitLeftRim || hitRightRim) && !ball.scored) {
        ball.vy = -Math.abs(ball.vy) * 0.45;
        ball.vx *= -0.35;
      }

      if (ball.x > HOOP.x + 18 && ball.x < HOOP.x + 34 && ball.y < HOOP.y + 70 && ball.y > HOOP.y - 80) {
        ball.vx = -Math.abs(ball.vx) * 0.55;
      }

      if (ball.y > GROUND - 10) {
        ball.y = GROUND - 10;
        ball.vy *= -0.45;
        ball.vx *= 0.72;
        if (Math.abs(ball.vy) < 80) {
          ball.live = false;
          setTimeout(() => {
            if (game.state === "playing" && !game.player.holding) {
              resetBall(game);
            }
          }, 280);
        }
      }

      if (ball.x < -20 || ball.x > WIDTH + 20) {
        ball.live = false;
        resetBall(game);
      }
    }
  }

  function drawCourt(ctx) {
    ctx.fillStyle = "#d0894d";
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    ctx.fillStyle = "#c4783d";
    for (let x = 0; x < WIDTH; x += 48) {
      ctx.fillRect(x, 0, 24, HEIGHT);
    }
    ctx.fillStyle = "#b86a32";
    ctx.fillRect(0, GROUND + 18, WIDTH, HEIGHT - GROUND);

    ctx.strokeStyle = "#f3e2c8";
    ctx.lineWidth = 4;
    ctx.strokeRect(36, 70, WIDTH - 72, GROUND - 40);
    ctx.beginPath();
    ctx.arc(WIDTH / 2, GROUND - 10, 70, Math.PI, 0);
    ctx.stroke();

    ctx.strokeStyle = "#f6d7a8";
    ctx.beginPath();
    ctx.arc(HOOP.x - 10, GROUND - 8, 250, Math.PI * 1.05, Math.PI * 1.72);
    ctx.stroke();

    ctx.fillStyle = "#f4efe8";
    ctx.fillRect(HOOP.x + 26, HOOP.y - 78, 10, 96);
    ctx.fillStyle = "#d9d3cb";
    ctx.fillRect(HOOP.x + 8, HOOP.y - 62, 28, 46);
    ctx.strokeStyle = gameFlashColor();
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(HOOP.x - HOOP.rim, HOOP.y);
    ctx.lineTo(HOOP.x + HOOP.rim, HOOP.y);
    ctx.stroke();

    ctx.strokeStyle = "#f2f2f2";
    ctx.lineWidth = 2;
    for (let i = 0; i < 5; i += 1) {
      ctx.beginPath();
      ctx.moveTo(HOOP.x - 18 + i * 8, HOOP.y);
      ctx.lineTo(HOOP.x - 12 + i * 8, HOOP.y + 28);
      ctx.stroke();
    }
  }

  let flashUntilDraw = 0;
  function gameFlashColor() {
    return flashUntilDraw > 0 ? "#ffe08a" : "#e25822";
  }

  function drawPlayer(ctx, game) {
    const { x, y, facing } = game.player;
    ctx.fillStyle = "#1f4e79";
    ctx.fillRect(x - 14, y - 46, 28, 30);
    ctx.fillStyle = "#f0c7a0";
    ctx.beginPath();
    ctx.arc(x, y - 56, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#16324f";
    ctx.fillRect(x - 12, y - 16, 10, 16);
    ctx.fillRect(x + 2, y - 16, 10, 16);
    ctx.fillStyle = "#f0c7a0";
    ctx.fillRect(x + facing * 10, y - 40, facing * 16, 7);
  }

  function drawBall(ctx, ball) {
    ctx.fillStyle = "#e8772e";
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#7a3410";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, 10, 0, Math.PI * 2);
    ctx.moveTo(ball.x - 10, ball.y);
    ctx.lineTo(ball.x + 10, ball.y);
    ctx.moveTo(ball.x, ball.y - 10);
    ctx.lineTo(ball.x, ball.y + 10);
    ctx.stroke();
  }

  function drawHud(ctx, game) {
    ctx.fillStyle = "rgba(27, 18, 12, 0.72)";
    ctx.fillRect(24, 18, 250, 64);
    ctx.fillStyle = "#f6efe6";
    ctx.font = "700 22px Trebuchet MS, sans-serif";
    ctx.fillText(`Score ${game.score}`, 40, 46);
    ctx.font = "16px Trebuchet MS, sans-serif";
    ctx.fillText(`Time ${Math.ceil(game.timeLeft)}s`, 40, 70);

    if (game.charging) {
      ctx.fillStyle = "rgba(27, 18, 12, 0.72)";
      ctx.fillRect(360, 24, 240, 22);
      ctx.fillStyle = "#7dce82";
      ctx.fillRect(360, 24, 240 * game.charge, 22);
      ctx.strokeStyle = "#f6efe6";
      ctx.strokeRect(360, 24, 240, 22);
    }

    if (game.messageTimer > 0) {
      ctx.fillStyle = "#fff4d6";
      ctx.font = "700 36px Trebuchet MS, sans-serif";
      ctx.fillText(game.message, 400, 140);
    }
  }

  function draw(ctx, game) {
    flashUntilDraw = game.hoopFlash;
    drawCourt(ctx);
    drawPlayer(ctx, game);
    drawBall(ctx, game.ball);
    drawHud(ctx, game);
  }

  return { createGame, start, update, draw, WIDTH, HEIGHT };
})();
