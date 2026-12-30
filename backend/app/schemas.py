from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator


Platform = Literal["web", "android", "ios"]

# Each game keeps its own leaderboard. Scores without a game are Fast Hoops.
# Add a new game here (and its score limit) to give it a separate leaderboard, e.g. "penalty".
Game = Literal["basketball", "strike_zone", "cricket", "penalty", "hyper_puck", "hyper_puck_v2", "bullseye", "galaxy_blitz", "turbo_rush", "pool_masters", "spin_clash", "arrow_legends", "mini_golf_paradise"]
GAME_SCORE_LIMITS: dict[str, int] = {"basketball": 300, "strike_zone": 300, "cricket": 1000, "penalty": 4500, "hyper_puck": 10000, "hyper_puck_v2": 2700}
# Five darts at 50 each; the arcade games have no natural ceiling.
GAME_SCORE_LIMITS.update({"bullseye": 250, "galaxy_blitz": 10_000_000, "turbo_rush": 10_000_000})
CLUB_LIMITS = {"pool_masters": 2000, "spin_clash": 15000, "arrow_legends": 120, "mini_golf_paradise": 3600}
GAME_SCORE_LIMITS.update(CLUB_LIMITS)

# Older clients use the original Fast Hoops identifier for scores and leaderboards.
# Game-Arena names the entire project and cannot identify a single leaderboard.
GAME_ALIASES: dict[str, str] = {"strike": "strike_zone", "bowling": "strike_zone", "mini_basketball": "basketball"}


def normalize_game(value: object) -> object:
    if isinstance(value, str):
        cleaned = value.strip().lower()
        return GAME_ALIASES.get(cleaned, cleaned)
    return value


def clean_player_name(value: str) -> str:
    cleaned = " ".join(value.split())
    if not cleaned:
        raise ValueError("player_name is required")
    allowed = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-")
    if any(char not in allowed for char in cleaned):
        raise ValueError("player_name may only contain letters, numbers, spaces, _ and -")
    return cleaned


class ScoreCreate(BaseModel):
    player_name: str = Field(min_length=1, max_length=24)
    # The highest score of any game; check_for_game applies each game's own limit.
    score: int = Field(ge=0, le=10_000_000)
    platform: Platform
    # Fast Hoops requires both shot counts; other games may leave them out.
    shots_made: int | None = Field(default=None, ge=0, le=200)
    shots_taken: int | None = Field(default=None, ge=0, le=200)
    max_streak: int = Field(default=0, ge=0, le=200)
    game: Game = "basketball"

    @field_validator("game", mode="before")
    @classmethod
    def clean_game(cls, value: object) -> object:
        return normalize_game(value)

    @field_validator("player_name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        return clean_player_name(value)

    @model_validator(mode="after")
    def check_for_game(self) -> "ScoreCreate":
        limit = GAME_SCORE_LIMITS[self.game]
        if self.score > limit:
            raise ValueError(f"score cannot exceed {limit} for {self.game}")
        if self.game == "basketball":
            if self.shots_made is None or self.shots_taken is None:
                raise ValueError("shots_made and shots_taken are required")
            if self.shots_made > self.shots_taken:
                raise ValueError("shots_made cannot exceed shots_taken")
            if self.max_streak > self.shots_made:
                raise ValueError("max_streak cannot exceed shots_made")
        return self


class ScoreOut(BaseModel):
    id: int
    player_name: str
    score: int
    platform: Platform
    game: Game = "basketball"
    shots_made: int
    shots_taken: int
    created_at: str


class LeaderboardEntry(BaseModel):
    rank: int
    player_name: str
    score: int
    platform: Platform
    game: Game = "basketball"
    created_at: str


class CricketScoreCreate(BaseModel):
    player_name: str = Field(min_length=1, max_length=24)
    score: int = Field(ge=0, le=1000)
    platform: Platform
    runs: int = Field(default=0, ge=0, le=1000)
    wickets: int = Field(default=0, ge=0, le=20)
    sixes: int = Field(default=0, ge=0, le=200)
    fours: int = Field(default=0, ge=0, le=200)
    overs: Literal[2, 4, 6] | None = None
    result: Literal["won", "lost", "tied"] | None = None
    batted_first: bool | None = None

    @field_validator("player_name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        return clean_player_name(value)


class CricketLeaderboardEntry(LeaderboardEntry):
    overs: int | None = None
    result: str | None = None


class StatsOut(BaseModel):
    games_played: int
    best_score: int
    average_score: float
