# Mini-Basketball

A free-throw practice game. This repo includes a FastAPI backend, the Expo React Native TypeScript client, and scripts for running and packaging them.

## Play

- A session is 10 free throws
- The shot meter sets power and direction
- Each shot draws its arc, then MAKE or MISS
- Score is the number of makes

## Backend API

From the repo root:

```bash
./tools/run-backend.sh
```

The API is then available at [http://127.0.0.1:8000](http://127.0.0.1:8000). Interactive docs are at [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs).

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
  "score": 8,
  "platform": "ios",
  "shots_made": 8,
  "shots_taken": 10
}
```

`platform` is `web`, `android`, or `ios`.

Feedback payload:

```json
{
  "player_name": "Jayesh",
  "kind": "bug",
  "message": "Shot meter jumps on iPhone",
  "platform": "ios"
}
```

`kind` is `bug` or `feature`. Feedback is stored in Postgres by `backend/tools/feedback.py`.

Run API tests:

```bash
./tools/test-backend.sh
```

## Client

The shared Expo TypeScript client lives in `client/`. It runs on web, Android, and iOS.

```bash
cd client
npm install
npm start
```

## iOS

The iOS app packages that Expo client. Scores and feedback save through the API with platform `ios`. The Feedback widget sends bug reports and feature requests to `/api/feedback`.

1. Start the backend on the development machine.
2. Generate the iOS project:

```bash
./tools/package-ios.sh
```

3. Open the Xcode workspace in `client/ios`.
4. In the app, set the API URL:
   - Simulator: `http://127.0.0.1:8000`
   - Device on the same network: `http://<computer-ip>:8000`
5. Run the app on an iOS simulator or device. On a Mac you can also use `cd client && npm run ios`.

Check the packaged Expo iOS client:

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
| `tools/package-ios.sh` | Generate the Expo iOS project from the TypeScript client |
| `tools/test-ios-package.sh` | Check free-throw practice, feedback, and the generated iOS project |
| `tools/build-ios.sh` | Package and build the iOS simulator app |
