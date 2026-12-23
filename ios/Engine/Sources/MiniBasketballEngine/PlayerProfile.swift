import Foundation

public enum PlayerProfile {
    public static let maxNameLength = 24
    public static let defaultAPIBase = "http://127.0.0.1:8000"

    public static func sanitizedName(_ raw: String) -> String {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-")
        let filtered = String(raw.unicodeScalars.filter { allowed.contains($0) })
        let collapsed = filtered.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        let clipped = String(collapsed.prefix(maxNameLength))
        return clipped.isEmpty ? "Player" : clipped
    }

    public static func normalizedAPIBase(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let value = trimmed.isEmpty ? defaultAPIBase : trimmed
        return value.hasSuffix("/") ? String(value.dropLast()) : value
    }
}
