# Mini Basketball

Free-throw practice for web, Android, and iOS. A FastAPI backend stores scores, the leaderboard, and feedback in Postgres. One Expo React Native TypeScript app is the game on all three clients.

## Play

- The Game Arena home page plays soft hotel-style lobby music, with a Music on/off button. The court plays that same soft music more quietly during a game, with the same on/off button.
- Stand at the free-throw line. There is no movement and no defender.
- The court is a smooth 3D scene with a camera, lights, and Blender glTF models for the maple floor, classic game ball, orange rim with a white diamond net, and glass backboard. The web game draws that scene with React Three Fiber. Android and iOS use the same React Three Fiber scene through Expo GL. A make swishes the net, then the hoop slides to a new spot in the lane.
- On the web, aim with A/D or the left/right arrow keys. Hold a key to keep aiming.
- The power meter moves on its own. Press Shoot when it is in the green. That lock stops the power meter.
- Then the accuracy needle moves. Press Shoot again when it is in the green. The ball launches only after that second lock, along a 3D arc.
- The rim and backboard are larger so the hoop is easier to see, and the rim stays attached to the backboard. The floor has a three-point line. A make is judged from the ball and the hoop: the ball has to come down through the rim. After a make, the ball falls fully through the hoop, bounces briefly on the floor, and only then does the next free throw start.
- Stands and a cheering crowd wrap around all four sides of the maple court, under a roof with beams and lights. On a make, the crowd raises its arms, and tumbling confetti falls across the screen and from the stands onto the court. A miss does not celebrate. The crowd and court confetti are drawn as instanced meshes so the larger crowd stays smooth. The court is shown in first person, with the player's arms holding and releasing the ball. After three makes in a row, the ball picks up a small fire glow that grows a little with each further make and goes out after a miss.
- After each free throw, the hoop moves to a new random spot inside the free-throw lane. The next shot needs a new aim.
- On the web, Space also locks power and then accuracy.
- Each shot draws its arc, then shows MAKE or MISS.
- On a first visit, a login popup titled Sign in to Game Arena offers Google, Facebook, Apple, or Continue as guest.
- A signed-in visit restores the saved name and score history. Guest play still works without an account.
- The home screen is Game Arena: two rows of four cards. The first card opens Mini Basketball directly. Bullseye is a dart-throwing game. The other six cards say Coming soon.
- In Bullseye, you aim with the mouse and the hand sways slightly. Click the board, press Throw dart, or press Space to throw. You get 9 darts. The bullseye is 50, the outer bull is 25, and the rings score doubles and triples.
- Game Arena has a winter look: Blender-rendered cabin wood walls, icicles, a garland with colored lights, hollow glass ornaments in red, blue, and green with light inside, and falling snowflakes. The decorations hang from the top of the arena home and stay off the cards. The title, all eight cards, and the feedback control fit on one screen with no scrolling. Mini Basketball play is unchanged.
- Game Arena has Sign in or Sign out, plus a Feedback widget. Mini Basketball has Game Arena, Leaderboard, Feedback, and Challenges at the top. Opening a panel pauses practice.
- Saved feedback records the screen it came from: `arena` or `game`. Older rows with no source show as `game`.
- Guests enter a name once before playing. The app remembers it on this device and starts practice immediately on later visits. Change name is below the court.
- A session will not start without a name.
- A session is 10 free throws. Score is the number of makes.
- The leaderboard shows scores from the FastAPI API.
- Use Feedback to send a bug report or a new feature request. The saved list shows whether the item came from the arena or the game.
- Game Arena uses Arena Currency, shown as AC. A gold AC coin appears with the balance and anywhere AC is shown. Signed-in players and guests start at 0 AC. The current AC total sits at the top right of the one-screen Game Arena home without covering the cards, and at the top right of Mini Basketball.
- Daily Challenges award AC when completed. Each day (midnight to midnight Pacific time) offers four quests. The main quest comes from a rotation: Take 20 Shots (shoot 20 balls in total, 20 AC), Make 10 (15 AC), Hot Streak (make 4 in a row, 20 AC), Two Games (finish 2 games, 15 AC), and Sharpshooter (make 15 shots, 25 AC). Three more quests are picked from a second rotation: Warm-Up (shoot 10 balls, 10 AC), Find the Rim (make 5 shots, 10 AC), Back-to-Back (make 2 in a row, 10 AC), Full Game (finish 1 game, 10 AC), and Keep Shooting (shoot 15 balls, 15 AC). Progress counts across games during the day and is stored in Postgres. Each quest's AC reward is added once per wallet per day. Open Challenges next to Feedback in Mini Basketball. There is no spend or shop flow yet.
- Guest AC and challenge progress stay with a saved guest identity. Signed-in AC and challenge progress stay with the player account. Both are stored in Postgres.

## Run

```bash
npm install
export DATABASE_URL=postgres://mini:mini@127.0.0.1:5432/minibasketball
npm start
```

The API and web game are then at [http://127.0.0.1:8000](http://127.0.0.1:8000). Scores, leaderboard data, score-submission limits, feedback, signed-in player accounts, Arena Currency, and daily challenge progress are stored in Postgres through `DATABASE_URL`.

Google, Facebook, and Apple sign-in need these environment variables on the API:

| Variable | Purpose |
| --- | --- |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `FACEBOOK_APP_ID` | Facebook app ID |
| `FACEBOOK_APP_SECRET` | Facebook app secret, kept on the server |
| `APPLE_CLIENT_ID` | Apple Services ID |

If a provider is not configured, its button stays on the login popup and reports that sign-in is not set up yet. Guest play does not need these values.

## Docker

```bash
docker compose up --build
```

That starts Postgres and the FastAPI backend with the Expo web game on [http://127.0.0.1:8000](http://127.0.0.1:8000). Compose sets `DATABASE_URL` for the app container.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Service health |
| `POST` | `/api/scores` | Save a finished session |
| `GET` | `/api/leaderboard?limit=10` | Top scores |
| `GET` | `/api/stats` | Sessions played, best score, average |
| `GET` | `/api/scores/{id}` | One saved score |
| `GET` | `/api/auth/providers` | Which Google, Facebook, and Apple logins are configured |
| `POST` | `/api/auth/login` | Sign in and restore a returning player |
| `GET` | `/api/me` | Signed-in name, best score, and games played |
| `POST` | `/api/me/name` | Change the signed-in display name |
| `POST` | `/api/auth/logout` | End the current session |
| `GET` | `/api/wallet` | Arena Currency balance and today's challenges for the signed-in player or guest |
| `POST` | `/api/wallet/play` | Return the wallet and today's challenges when a game starts |
| `POST` | `/api/wallet/streak` | Return the wallet (kept for older clients; no longer awards badges) |
| `POST` | `/api/wallet/shot` | Record one finished shot (`event_id`, `made`, `session_finished`) toward today's challenges |

```json
{
  "player_name": "Jayesh",
  "score": 8,
  "platform": "web",
  "shots_made": 8,
  "shots_taken": 10
}
```

`platform` is `web`, `android`, or `ios`.

## Backend tools

Server tools live in `backend/tools/`. The first tool is feedback.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/feedback` | Save a bug report or feature request |
| `GET` | `/api/feedback` | List saved feedback |
| `POST` | `/api/feedback/{id}/close` | Close one feedback item and record the pull request details |

```json
{
  "kind": "bug",
  "message": "The shot meter froze after the third free throw.",
  "player_name": "Jayesh",
  "platform": "web",
  "source": "game"
}
```

`kind` is `bug` or `feature`. `source` is `arena` or `game` and records which screen sent the item. If `source` is omitted, it is stored as `game`. New feedback starts with `status` `open` and empty `pr_details` and `implementation` values. Feedback is stored in Postgres. `GET /api/feedback` returns `source`. The Expo client has a Feedback widget on Game Arena and a Feedback button on Mini Basketball, on web, Android, and iOS. Both open a saved-feedback list that shows the source screen.

Close payload:

```json
{
  "status": "closed",
  "pr_details": "https://github.com/Jayesh-Gaming-World/Mini-Basketball/pull/6",
  "implementation": "Arrow keys now set power and direction."
}
```

`implementation` is optional and may be at most 5 sentences. `GET /api/feedback` returns it.

## Tests

```bash
export DATABASE_URL=postgres://mini:mini@127.0.0.1:5432/minibasketball
npm test
```

## Android

```bash
export ANDROID_HOME="$HOME/android-sdk"
npm run build:android
```

The release APK is `client/android/app/build/outputs/apk/release/app-release.apk`. It includes the Expo game bundle. On the emulator, keep the API URL at `http://10.0.2.2:8000` and run the backend on the development machine.

## iOS

The Expo iOS project is `client/ios/`. It is separate from the Swift app.

```bash
npm install
npm run build:ios
```

Building and running the app needs macOS and Xcode:

```bash
cd client
npm run ios
```

The simulator API URL defaults to `http://127.0.0.1:8000`. On a physical device, set the API URL to the development machine.

## Tools

| Command | What it does |
| --- | --- |
| `npm start` | Export the Expo web game and start the FastAPI server |
| `npm test` | Run FastAPI tests against Postgres |
| `npm run build` | Export the Expo TypeScript game for the browser |
| `npm run build:android` | Generate the Expo Android project if needed and build a release APK |
| `npm run build:ios` | Generate the Expo iOS project at `client/ios` |
| `docker compose up --build` | Build and run Postgres, the FastAPI backend, and the web game |
