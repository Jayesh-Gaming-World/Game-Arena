import MiniBasketballEngine
import SwiftUI

struct ContentView: View {
    @StateObject private var session = GameSession()
    @FocusState private var courtFocused: Bool

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 60.0, paused: session.snapshot.phase != .playing)) { timeline in
            GeometryReader { proxy in
                let landscape = proxy.size.width > proxy.size.height
                Group {
                    if landscape {
                        HStack(spacing: 12) {
                            courtColumn
                            sidebar
                                .frame(width: min(280, proxy.size.width * 0.32))
                        }
                    } else {
                        VStack(spacing: 12) {
                            courtColumn
                            sidebar
                        }
                    }
                }
                .padding(12)
                .onChange(of: timeline.date) { _, date in
                    session.tick(now: date)
                }
            }
        }
        .background(CourtTheme.background.ignoresSafeArea())
        .focusable()
        .focused($courtFocused)
        .onAppear {
            courtFocused = true
            Task { await session.refreshBoard() }
        }
        .onKeyPress(phases: [.down, .up]) { press in
            handleKey(press)
        }
    }

    private var courtColumn: some View {
        VStack(spacing: 8) {
            CourtView(snapshot: session.snapshot)
                .aspectRatio(MiniGameEngine.worldWidth / MiniGameEngine.worldHeight, contentMode: .fit)
            HStack(spacing: 8) {
                HoldButton(title: "◀", accessibilityName: "Move left") { session.setHold(\.left, pressed: $0) }
                HoldButton(title: "▶", accessibilityName: "Move right") { session.setHold(\.right, pressed: $0) }
                HoldButton(title: "▲", accessibilityName: "Jump") { session.setHold(\.jump, pressed: $0) }
                HoldButton(title: "Shoot", accessibilityName: "Shoot", wide: true) { session.setHold(\.shoot, pressed: $0) }
            }
        }
    }

    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Mini-Basketball")
                .font(.title2.weight(.bold))
                .foregroundStyle(CourtTheme.ink)
            Text("WASD or arrows to move. Hold Space to charge a shot.")
                .font(.footnote)
                .foregroundStyle(CourtTheme.muted)

            TextField("Player name", text: $session.playerName)
                .textFieldStyle(.roundedBorder)
                .textInputAutocapitalization(.never)
                .disableAutocorrection(true)
            TextField("API base URL", text: $session.apiBase)
                .textFieldStyle(.roundedBorder)
                .textInputAutocapitalization(.never)
                .keyboardType(.URL)
                .disableAutocorrection(true)

            Button(session.snapshot.phase == .over ? "Play again" : "Start 60-second game") {
                session.startGame()
                courtFocused = true
            }
            .buttonStyle(.borderedProminent)
            .tint(CourtTheme.accent)

            Text(session.status)
                .font(.subheadline)
                .foregroundStyle(CourtTheme.ink)

            Text("Leaderboard")
                .font(.headline)
                .foregroundStyle(CourtTheme.accent)

            ScrollView {
                VStack(alignment: .leading, spacing: 6) {
                    if session.leaderboard.isEmpty {
                        Text("No scores yet.")
                            .foregroundStyle(CourtTheme.muted)
                    } else {
                        ForEach(session.leaderboard) { row in
                            Text("\(row.rank). \(row.playerName) — \(row.score) (\(row.platform))")
                                .foregroundStyle(CourtTheme.ink)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(12)
        .background(CourtTheme.panel)
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private func handleKey(_ press: KeyPress) -> KeyPress.Result {
        let pressed = press.phase == .down
        switch press.key {
        case .leftArrow:
            session.setHold(\.left, pressed: pressed)
        case .rightArrow:
            session.setHold(\.right, pressed: pressed)
        case .upArrow:
            session.setHold(\.jump, pressed: pressed)
        case .space:
            session.setHold(\.shoot, pressed: pressed)
        default:
            switch press.characters.lowercased() {
            case "a":
                session.setHold(\.left, pressed: pressed)
            case "d":
                session.setHold(\.right, pressed: pressed)
            case "w":
                session.setHold(\.jump, pressed: pressed)
            default:
                return .ignored
            }
        }
        return .handled
    }
}

#Preview {
    ContentView()
}
