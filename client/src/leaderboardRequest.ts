// Leaderboard responses are shared across games, so a slow response for one game must never
// land on another game's board (or on a newer request for the same game).
export type LeaderboardRequest = { id: number; game: string };

// True only when this response belongs to the newest request and the board still shows that game.
export function isCurrentLeaderboardRequest(
  request: LeaderboardRequest,
  latestId: number,
  activeGame: string,
): boolean {
  return request.id === latestId && request.game === activeGame;
}
