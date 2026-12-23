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

The iOS app is a SwiftUI court with on-screen move, jump, and shoot controls. It also accepts a hardware keyboard.

1. Start the backend on the development machine.
2. Open `ios/MiniBasketball.xcodeproj` in Xcode.
3. In the app, set the API URL:
   - Simulator: `http://127.0.0.1:8000`
   - Device on the same network: `http://<computer-ip>:8000`
4. Run the MiniBasketball scheme on an iOS 17+ simulator or device.

To test the shared game engine and build for the simulator from the command line on macOS:

```bash
./tools/build-ios.sh
```

The engine tests can also run with Swift Package Manager:

```bash
cd ios/Engine
swift test
```

## Tools

| Script | What it does |
| --- | --- |
| `tools/run-backend.sh` | Install API dependencies and start FastAPI |
| `tools/test-backend.sh` | Run backend tests |
| `tools/serve-web.sh` | Serve the web files on port 5173 |
| `tools/build-android.sh` | Build the Android debug APK |
| `tools/build-ios.sh` | Test the iOS game engine and build the simulator app |
