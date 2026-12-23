import Foundation
import MiniBasketballEngine
import SwiftUI

@MainActor
final class GameSession: ObservableObject {
    @Published var playerName: String
    @Published var apiBase: String
    @Published var status = "Ready"
    @Published var leaderboard: [LeaderboardRow] = []
    @Published var snapshot: CourtSnapshot
    @Published var input = GameInput()

    let engine = MiniGameEngine()
    private let api = ScoreAPI()
    private var lastTick: Date?
    private var submitted = false
    private let defaults = UserDefaults.standard

    init() {
        playerName = defaults.string(forKey: "player_name") ?? ""
        apiBase = defaults.string(forKey: "api_base") ?? PlayerProfile.defaultAPIBase
        snapshot = engine.snapshot
    }

    func persistProfile() {
        defaults.set(PlayerProfile.sanitizedName(playerName), forKey: "player_name")
        defaults.set(PlayerProfile.normalizedAPIBase(apiBase), forKey: "api_base")
        playerName = defaults.string(forKey: "player_name") ?? "Player"
        apiBase = defaults.string(forKey: "api_base") ?? PlayerProfile.defaultAPIBase
    }

    func startGame() {
        persistProfile()
        submitted = false
        engine.input = GameInput()
        input = GameInput()
        engine.startGame()
        snapshot = engine.snapshot
        lastTick = nil
        status = "Game on"
    }

    func setHold(_ keyPath: WritableKeyPath<GameInput, Bool>, pressed: Bool) {
        input[keyPath: keyPath] = pressed
        engine.input = input
    }

    func tick(now: Date) {
        let dt: Double
        if let lastTick {
            dt = min(0.033, now.timeIntervalSince(lastTick))
        } else {
            dt = 0.016
        }
        lastTick = now
        engine.input = input
        let finished = engine.update(dt: dt, nowMs: now.timeIntervalSinceReferenceDate * 1000)
        snapshot = engine.snapshot
        if let finished, !submitted {
            submitted = true
            status = "Saving score \(finished.score)…"
            Task { await submit(finished) }
        }
    }

    func refreshBoard() async {
        do {
            try await api.health(baseURL: apiBase)
            leaderboard = try await api.leaderboard(baseURL: apiBase)
            if status == "Ready" || status.hasPrefix("API") {
                status = "API connected"
            }
        } catch {
            leaderboard = []
            if status == "Ready" || status.hasPrefix("API") {
                status = "API offline — local play only"
            }
        }
    }

    private func submit(_ result: GameResult) async {
        do {
            try await api.submitScore(
                baseURL: apiBase,
                name: PlayerProfile.sanitizedName(playerName),
                result: result
            )
            status = "Score saved: \(result.score)"
            await refreshBoard()
        } catch {
            status = "Could not save score. Check the API URL."
        }
    }
}
