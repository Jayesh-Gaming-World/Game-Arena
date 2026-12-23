# Mini-Basketball

A mini basketball game played with the arrow keys or WASD. This repo includes a FastAPI backend, a web build, an Android build, an iOS build, and scripts for running and packaging them.

## Play

- Move with `WASD` or the arrow keys
- Jump with `W` or `↑`
- Hold `Space` to charge a shot, then release
- Shots from behind the arc score 3, closer shots score 2
- Each game lasts 60 seconds

## Backend API

From the repo root:

```bash
./tools/run-backend.sh
```

The API and web game are then available at [http://127.0.0.1:8000](http://127.0.0.1:8000). Interactive docs are at [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs).

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Service health |
| `POST` | `/api/scores` | Save a finished game |
| `GET` | `/api/leaderboard?limit=10` | Top scores |
| `GET` | `/api/stats` | Games played, best score, average |
| `GET` | `/api/scores/{id}` | One saved score |
| `POST` | `/api/feedback` | Save a bug report or feature request |
| `GET` | `/api/feedback?limit=20` | Recent feedback submissions |

Score payload:

```json
{
  "player_name": "Jayesh",
  "score": 18,
  "platform": "web",
  "shots_made": 7,
  "shots_taken": 11
}
```

`platform` is `web`, `android`, or `ios`.

Run API tests:

```bash
./tools/test-backend.sh
```

## Web

The FastAPI server hosts the web game. To serve only the static files:

```bash
./tools/serve-web.sh
```

That page expects the API on the same origin, so use the backend server for a full game with leaderboard saves. A separate static server is useful for layout checks.

## Android

The Android app is a landscape court with on-screen move, jump, and shoot controls. It also accepts a keyboard or D-pad.

1. Start the backend on the development machine.
2. In the app, set the API URL:
   - Emulator: `http://10.0.2.2:8000`
   - Device on the same network: `http://<computer-ip>:8000`
3. Build a debug APK:

```bash
export ANDROID_HOME="$HOME/android-sdk"
./tools/build-android.sh
```

The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`.

## iOS

The iOS app packages the shared TypeScript free-throw client with Capacitor. A session is 10 free throws. The shot meter sets power and direction, and each shot draws its arc before MAKE or MISS. Scores save through the API with platform `ios`. The same client includes a Feedback widget for bug reports and feature requests. Those submissions go to `/api/feedback` and are stored in Postgres by `backend/tools/feedback.py`.

1. Start the backend on the development machine.
2. Package the shared client and sync the iOS project:

```bash
./tools/package-ios.sh
```

3. Open `ios/App/App.xcodeproj` in Xcode.
4. In the app, set the API URL:
   - Simulator: `http://127.0.0.1:8000`
   - Device on the same network: `http://<computer-ip>:8000`
5. Run the App scheme on an iOS simulator or device.

`tools/package-ios.sh` copies `web/` when that folder already contains the free-throw client. Until then it uses the packaged snapshot in `ios/www`.

Check the packaged client:

```bash
./tools/test-ios-package.sh
```

Build for the simulator on macOS:

```bash
./tools/build-ios.sh
```

## Tools

| Script | What it does |
| --- | --- |
| `tools/run-backend.sh` | Install API dependencies and start FastAPI |
| `tools/test-backend.sh` | Run backend tests |
| `tools/serve-web.sh` | Serve the web files on port 5173 |
| `tools/build-android.sh` | Build the Android debug APK |
| `tools/package-ios.sh` | Package the shared TypeScript client into the iOS Capacitor app |
| `tools/test-ios-package.sh` | Check the packaged iOS free-throw client |
| `tools/build-ios.sh` | Package, sync, and build the iOS simulator app |
