from typing import Literal

from pydantic import BaseModel, Field, field_validator


Platform = Literal["web", "android", "ios"]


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
    score: int = Field(ge=0, le=300)
    platform: Platform
    shots_made: int = Field(ge=0, le=200)
    shots_taken: int = Field(ge=0, le=200)
    max_streak: int = Field(default=0, ge=0, le=200)

    @field_validator("player_name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        return clean_player_name(value)

    @field_validator("shots_taken")
    @classmethod
    def shots_consistent(cls, shots_taken: int, info) -> int:
        shots_made = info.data.get("shots_made")
        if shots_made is not None and shots_made > shots_taken:
            raise ValueError("shots_made cannot exceed shots_taken")
        return shots_taken

    @field_validator("max_streak")
    @classmethod
    def streak_consistent(cls, max_streak: int, info) -> int:
        shots_made = info.data.get("shots_made")
        if shots_made is not None and max_streak > shots_made:
            raise ValueError("max_streak cannot exceed shots_made")
        return max_streak


class ScoreOut(BaseModel):
    id: int
    player_name: str
    score: int
    platform: Platform
    shots_made: int
    shots_taken: int
    created_at: str


class LeaderboardEntry(BaseModel):
    rank: int
    player_name: str
    score: int
    platform: Platform
    created_at: str


class StatsOut(BaseModel):
    games_played: int
    best_score: int
    average_score: float
