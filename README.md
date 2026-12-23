# Mini Basketball

Free-throw practice for web, Android, and iOS. A FastAPI backend stores scores, the leaderboard, and feedback in Postgres. One Expo React Native TypeScript app is the game on all three clients.

## Play

- Stand at the free-throw line. There is no movement and no defender.
- The court is a smooth 3D scene with a camera, lights, and Blender glTF models for the maple floor, classic game ball, orange rim with a white diamond net, and glass backboard. The web game draws that scene with React Three Fiber. Android and iOS use the same React Three Fiber scene through Expo GL. A make swishes the net, then the hoop slides to a new spot in the lane.
- Left and right aim the shot. Hold a key to keep aiming.
- The power meter moves on its own. Press Shoot when it is in the green. That lock stops the power meter.
- Then the accuracy needle moves. Press Shoot again when it is in the green. The ball launches only after that second lock, along a 3D arc.
- A make is judged from the ball and the hoop: the ball has to come down through the rim. After a make, the ball falls fully through the hoop, bounces briefly on the floor, and only then does the next free throw start.
- Simple stands and a small crowd sit behind the hoop on the maple court. On a make, the crowd raises its arms, confetti falls on the screen, and a few pieces fly from the stands onto the court. A miss does not celebrate.
- After each free throw, the hoop moves to a new random spot inside the free-throw lane. The next shot needs a new aim.
- On the web, Space also locks power and then accuracy.
- Each shot draws its arc, then shows MAKE or MISS.
- When the app launches and you are not signed in, a login popup titled Sign in to Game Arena offers Google, Facebook, Apple, or Continue as guest.
- A signed-in visit restores the saved name and score history. Guest play still works without an account.
- The home screen is Game Arena: two rows of four cards. The first card shows a court screenshot labeled Mini Basketball and opens the existing game. The other seven cards say Coming soon.
- Game Arena has a winter look: Blender-rendered cabin wood walls, icicles, a garland with colored lights, hollow glass ornaments in red, blue, and green with light inside, and falling snowflakes. The decorations hang from the top of the arena home and stay off the cards. The title, all eight cards, and the feedback control fit on one screen with no scrolling. Mini Basketball play is unchanged.
- Game Arena has a Feedback widget. Mini Basketball still has Play, Leaderboard, and Feedback. Leaderboard and Feedback work before a name is entered.
- Saved feedback records the screen it came from: `arena` or `game`. Older rows with no source show as `game`.
- The first guest Play asks for a name, then starts the game. Later guest visits greet the saved name, and Play starts the game. Change name stays on the home screen.
- A session will not start without a name.
- A session is 10 free throws. Score is the number of makes.
- The leaderboard shows scores from the FastAPI API.
- Use Feedback to send a bug report or a new feature request. The saved list shows whether the item came from the arena or the game.
- Game Arena uses Arena Currency, shown as AC. A gold AC coin appears with the balance and anywhere AC is shown. Signed-in players and guests start at 0 AC. The current AC total sits at the top right of the one-screen Game Arena home without covering the cards, and at the top right of Mini Basketball.
- Badges award AC when earned. The first Mini Basketball badge is Three in a Row: make 3 shots in a row. Open Badges from the Game Arena home. Reward amounts live in `BADGE_REWARD_AC` so they can change later. There is no spend or shop flow yet.
- Guest AC and badges stay with a saved guest identity. Signed-in AC and badges stay with the player account. Both are stored in Postgres.

## Run

```bash
npm install
export DATABASE_URL=postgres://mini:mini@127.0.0.1:5432/minibasketball
npm start
```

The API and web game are then at [http://127.0.0.1:8000](http://127.0.0.1:8000). Scores, leaderboard data, score-submission limits, feedback, signed-in player accounts, Arena Currency, and badges are stored in Postgres through `DATABASE_URL`.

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
| `GET` | `/api/wallet` | Arena Currency balance and badges for the signed-in player or guest |
| `POST` | `/api/wallet/play` | Record a Mini Basketball play and award First Play |
| `POST` | `/api/wallet/streak` | Award Three in a Row when the current make streak is at least 3 |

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
