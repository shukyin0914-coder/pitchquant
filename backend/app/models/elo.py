from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple


class EloEngine:
    """
    Dynamic Football Elo rating system with:
    - Home-field advantage adjustment
    - Goal-difference margin scaling (World Football Elo style)
    - Inter-season mean reversion (accounting for squad turnover)
    - Full rating history tracking per team
    """

    def __init__(
        self,
        base_rating: float = 1500.0,
        promoted_rating: float = 1400.0,
        k_factor: float = 24.0,
        home_advantage: float = 65.0,
        season_regression: float = 0.22,
    ) -> None:
        self.base_rating = base_rating
        self.promoted_rating = promoted_rating
        self.k_factor = k_factor
        self.home_advantage = home_advantage
        self.season_regression = season_regression

        self.ratings: Dict[str, float] = {}
        self.history: Dict[str, List[Dict[str, Any]]] = {}
        self.current_season: Optional[str] = None
        self.matches_played: Dict[str, int] = {}

    def get_rating(self, team: str) -> float:
        if team not in self.ratings:
            # First-time teams after initial season start slightly below average (promoted)
            init_r = self.base_rating if len(self.ratings) < 22 else self.promoted_rating
            self.ratings[team] = init_r
            self.history[team] = []
            self.matches_played[team] = 0
        return self.ratings[team]

    def _apply_season_regression(self) -> None:
        if not self.ratings:
            return
        mean_r = sum(self.ratings.values()) / len(self.ratings)
        for team in list(self.ratings.keys()):
            r = self.ratings[team]
            self.ratings[team] = r + self.season_regression * (mean_r - r)

    def expected_score(self, home_team: str, away_team: str) -> float:
        r_h = self.get_rating(home_team) + self.home_advantage
        r_a = self.get_rating(away_team)
        return 1.0 / (1.0 + 10.0 ** ((r_a - r_h) / 400.0))

    def predict_1x2(self, home_team: str, away_team: str) -> Tuple[float, float, float]:
        """
        Convert Elo rating difference into calibrated (P_home, P_draw, P_away).
        Draw probability peaks around ~0.28 when teams are evenly matched and decays
        as rating gap widens.
        """
        r_h = self.get_rating(home_team) + self.home_advantage
        r_a = self.get_rating(away_team)
        diff = r_h - r_a
        exp_h = 1.0 / (1.0 + 10.0 ** (-diff / 400.0))

        # Calibrated draw probability curve for top European football leagues
        p_draw = 0.285 * math.exp(-((diff / 310.0) ** 2))
        p_draw = max(0.08, min(0.32, p_draw))

        # Solve: p_home + 0.5 * p_draw = exp_h  =>  p_home = exp_h - 0.5 * p_draw
        p_home = max(0.02, min(0.95, exp_h - 0.5 * p_draw))
        p_away = max(0.02, 1.0 - p_home - p_draw)

        total = p_home + p_draw + p_away
        return p_home / total, p_draw / total, p_away / total

    def update(
        self,
        home_team: str,
        away_team: str,
        fthg: int,
        ftag: int,
        match_date: str,
        season: str,
    ) -> Tuple[float, float]:
        if self.current_season is not None and season != self.current_season:
            self._apply_season_regression()
        self.current_season = season

        r_h_before = self.get_rating(home_team)
        r_a_before = self.get_rating(away_team)

        exp_h = self.expected_score(home_team, away_team)
        actual_h = 1.0 if fthg > ftag else (0.5 if fthg == ftag else 0.0)

        gd = abs(fthg - ftag)
        if gd <= 1:
            g_mult = 1.0
        elif gd == 2:
            g_mult = 1.5
        else:
            g_mult = (11.0 + gd) / 8.0

        delta = self.k_factor * g_mult * (actual_h - exp_h)
        self.ratings[home_team] = r_h_before + delta
        self.ratings[away_team] = r_a_before - delta

        self.matches_played[home_team] = self.matches_played.get(home_team, 0) + 1
        self.matches_played[away_team] = self.matches_played.get(away_team, 0) + 1

        self.history[home_team].append(
            {
                "date": match_date,
                "season": season,
                "rating": round(self.ratings[home_team], 1),
                "delta": round(delta, 1),
                "opponent": away_team,
                "venue": "H",
                "score": f"{fthg}-{ftag}",
            }
        )
        self.history[away_team].append(
            {
                "date": match_date,
                "season": season,
                "rating": round(self.ratings[away_team], 1),
                "delta": round(-delta, 1),
                "opponent": home_team,
                "venue": "A",
                "score": f"{ftag}-{fthg}",
            }
        )
        return self.ratings[home_team], self.ratings[away_team]

    def fit_matches(self, matches: List[Dict[str, Any]]) -> "EloEngine":
        for m in matches:
            self.update(
                home_team=m["home_team"],
                away_team=m["away_team"],
                fthg=int(m["fthg"]),
                ftag=int(m["ftag"]),
                match_date=m["match_date"],
                season=m["season"],
            )
        return self

    def leaderboard(self, active_teams: Optional[List[str]] = None) -> List[Dict[str, Any]]:
        teams = active_teams if active_teams is not None else list(self.ratings.keys())
        rows = []
        for t in teams:
            if t not in self.ratings:
                continue
            hist = self.history.get(t, [])
            last5_delta = round(sum(h["delta"] for h in hist[-5:]), 1) if hist else 0.0
            rows.append(
                {
                    "team": t,
                    "rating": round(self.ratings[t], 1),
                    "matches": self.matches_played.get(t, 0),
                    "recent_delta_5": last5_delta,
                    "last_date": hist[-1]["date"] if hist else None,
                }
            )
        rows.sort(key=lambda x: x["rating"], reverse=True)
        for idx, row in enumerate(rows, start=1):
            row["rank"] = idx
        return rows
