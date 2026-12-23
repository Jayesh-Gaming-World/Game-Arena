import Foundation
import MiniBasketballEngine

struct LeaderboardRow: Decodable, Identifiable, Equatable {
    var rank: Int
    var playerName: String
    var score: Int
    var platform: String
    var createdAt: String

    var id: String { "\(rank)-\(playerName)-\(createdAt)" }

    enum CodingKeys: String, CodingKey {
        case rank
        case playerName = "player_name"
        case score
        case platform
        case createdAt = "created_at"
    }
}

struct ScoreSubmission: Encodable {
    var playerName: String
    var score: Int
    var platform: String
    var shotsMade: Int
    var shotsTaken: Int

    enum CodingKeys: String, CodingKey {
        case playerName = "player_name"
        case score
        case platform
        case shotsMade = "shots_made"
        case shotsTaken = "shots_taken"
    }
}

enum ScoreAPIError: LocalizedError {
    case invalidURL
    case badStatus(Int)

    var errorDescription: String? {
        switch self {
        case .invalidURL:
            return "The API URL is invalid."
        case .badStatus(let code):
            return "The API returned status \(code)."
        }
    }
}

final class ScoreAPI {
    private let session: URLSession

    init(session: URLSession = .shared) {
        self.session = session
    }

    func health(baseURL: String) async throws {
        let (_, response) = try await session.data(from: url(baseURL, path: "/health"))
        try validate(response)
    }

    func leaderboard(baseURL: String, limit: Int = 10) async throws -> [LeaderboardRow] {
        let (data, response) = try await session.data(from: url(baseURL, path: "/api/leaderboard?limit=\(limit)"))
        try validate(response)
        return try JSONDecoder().decode([LeaderboardRow].self, from: data)
    }

    func submitScore(baseURL: String, name: String, result: GameResult) async throws {
        var request = URLRequest(url: try url(baseURL, path: "/api/scores"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(
            ScoreSubmission(
                playerName: name,
                score: result.score,
                platform: "ios",
                shotsMade: result.shotsMade,
                shotsTaken: result.shotsTaken
            )
        )
        let (_, response) = try await session.data(for: request)
        try validate(response)
    }

    private func url(_ baseURL: String, path: String) throws -> URL {
        let base = PlayerProfile.normalizedAPIBase(baseURL)
        guard let url = URL(string: base + path) else {
            throw ScoreAPIError.invalidURL
        }
        return url
    }

    private func validate(_ response: URLResponse) throws {
        guard let http = response as? HTTPURLResponse else {
            throw ScoreAPIError.badStatus(-1)
        }
        guard (200..<300).contains(http.statusCode) else {
            throw ScoreAPIError.badStatus(http.statusCode)
        }
    }
}
