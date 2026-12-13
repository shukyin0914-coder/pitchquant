from __future__ import annotations

import math
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from scipy.optimize import minimize
from scipy.stats import poisson


def _parse_day_ordinal(date_str: str) -> float:
    return float(datetime.strptime(date_str, "%Y-%m-%d").toordinal())


def asian_handicap_outcome(fthg: int, ftag: int, line: float, side: str) -> str:
    """
    Exact Asian Handicap settlement for a given scoreline and Home handicap line.
    - `line` is always the Home Team's handicap (e.g., -0.75 means Home -0.75, Away +0.75).
    - `side` is 'H' (Home) or 'A' (Away).
    Returns one of: 'WIN', 'HALF_WIN', 'PUSH', 'HALF_LOSS', 'LOSS'.
    """
    if side == "H":
        effective_line = line
        goal_diff = fthg - ftag
    else:
        effective_line = -line
        goal_diff = ftag - fthg

    # Check if quarter line (e.g. -0.25, +0.25, -0.75, +0.75)
    quarters = round(effective_line * 4)
    if quarters % 2 != 0:
        leg1 = (quarters - 1) / 4.0
        leg2 = (quarters + 1) / 4.0
        legs = [goal_diff + leg1, goal_diff + leg2]
        score = 0.0
        for margin in legs:
            if margin > 1e-9:
                score += 0.5
            elif margin < -1e-9:
                score -= 0.5
        if score > 0.75:
            return "WIN"
        elif score > 0.25:
            return "HALF_WIN"
        elif score < -0.75:
            return "LOSS"
        elif score < -0.25:
            return "HALF_LOSS"
        else:
            return "PUSH"
    else:
        margin = goal_diff + effective_line
        if margin > 1e-9:
            return "WIN"
        elif margin < -1e-9:
            return "LOSS"
        else:
            return "PUSH"


def settle_bet_pnl(outcome: str, stake: float, odds: float) -> float:
    if outcome == "WIN":
        return stake * (odds - 1.0)
    elif outcome == "HALF_WIN":
        return 0.5 * stake * (odds - 1.0)
    elif outcome == "PUSH":
        return 0.0
    elif outcome == "HALF_LOSS":
        return -0.5 * stake
    else:
        return -stake


class DixonColesModel:
    """
    Time-Decayed Dixon-Coles Bivariate Poisson Football Model.
    Vectorized log-likelihood with exact analytical gradients + L2 regularization,
    enabling sub-100ms MLE fitting and warm-started multi-year walk-forward backtests.

    Model parameterization:
        log(lambda_home) = mu + gamma + attack[home] + defense[away]
        log(lambda_away) = mu + attack[away] + defense[home]
    where higher attack = stronger scoring, higher defense = concedes more goals.
    """

    def __init__(
        self,
        xi: float = 0.0018,  # ~385-day half-life (ln(2)/0.0018 ≈ 385 days)
        l2_reg: float = 1.2,
        max_goals: int = 10,
    ) -> None:
        self.xi = xi
        self.l2_reg = l2_reg
        self.max_goals = max_goals

        self.teams: List[str] = []
        self.team_to_idx: Dict[str, int] = {}
        self.attack: np.ndarray = np.array([])
        self.defense: np.ndarray = np.array([])
        self.mu: float = 0.25
        self.gamma: float = 0.24
        self.rho: float = -0.06
        self._last_params: Optional[np.ndarray] = None
        self.fitted: bool = False

    def fit(
        self,
        matches: List[Dict[str, Any]],
        ref_date: Optional[str] = None,
        warm_start: bool = True,
    ) -> "DixonColesModel":
        if len(matches) < 20:
            self.fitted = False
            return self

        teams_set = sorted(
            {m["home_team"] for m in matches} | {m["away_team"] for m in matches}
        )
        n_teams = len(teams_set)
        new_team_to_idx = {t: i for i, t in enumerate(teams_set)}

        home_idx = np.array([new_team_to_idx[m["home_team"]] for m in matches], dtype=np.int32)
        away_idx = np.array([new_team_to_idx[m["away_team"]] for m in matches], dtype=np.int32)
        hg = np.array([int(m["fthg"]) for m in matches], dtype=np.float64)
        ag = np.array([int(m["ftag"]) for m in matches], dtype=np.float64)

        days = np.array([_parse_day_ordinal(m["match_date"]) for m in matches], dtype=np.float64)
        ref_day = _parse_day_ordinal(ref_date) if ref_date else float(np.max(days))
        delta_days = np.maximum(0.0, ref_day - days)
        weights = np.exp(-self.xi * delta_days)

        # Precompute masks for Dixon-Coles low-score cells
        m00 = (hg == 0) & (ag == 0)
        m01 = (hg == 0) & (ag == 1)
        m10 = (hg == 1) & (ag == 0)
        m11 = (hg == 1) & (ag == 1)

        # Initialize parameters (warm start if teams overlap)
        x0 = np.zeros(2 * n_teams + 3, dtype=np.float64)
        x0[2 * n_teams] = 0.22  # mu
        x0[2 * n_teams + 1] = 0.24  # gamma (home advantage)
        x0[2 * n_teams + 2] = -0.05  # rho

        if warm_start and self.fitted and self.team_to_idx:
            for t, new_i in new_team_to_idx.items():
                old_i = self.team_to_idx.get(t)
                if old_i is not None:
                    x0[new_i] = self.attack[old_i]
                    x0[n_teams + new_i] = self.defense[old_i]
            x0[2 * n_teams] = self.mu
            x0[2 * n_teams + 1] = self.gamma
            x0[2 * n_teams + 2] = self.rho

        reg = self.l2_reg

        def neg_ll_and_grad(params: np.ndarray) -> Tuple[float, np.ndarray]:
            atk = params[:n_teams]
            dfn = params[n_teams : 2 * n_teams]
            mu_p = params[2 * n_teams]
            gamma_p = params[2 * n_teams + 1]
            rho_p = params[2 * n_teams + 2]

            log_lam = np.clip(mu_p + gamma_p + atk[home_idx] + dfn[away_idx], -4.0, 2.5)
            log_mu = np.clip(mu_p + atk[away_idx] + dfn[home_idx], -4.0, 2.5)
            lam = np.exp(log_lam)
            mu_v = np.exp(log_mu)

            # Poisson part
            ll_pois = hg * log_lam - lam + ag * log_mu - mu_v

            # Dixon-Coles tau adjustment
            tau = np.ones_like(lam)
            tau[m00] = 1.0 - lam[m00] * mu_v[m00] * rho_p
            tau[m01] = 1.0 + lam[m01] * rho_p
            tau[m10] = 1.0 + mu_v[m10] * rho_p
            tau[m11] = 1.0 - rho_p

            if np.any(tau <= 1e-6):
                return 1e12, np.zeros_like(params)

            total_ll = np.sum(weights * (ll_pois + np.log(tau)))
            penalty = 0.5 * reg * (np.sum(atk * atk) + np.sum(dfn * dfn))
            loss = -(total_ll - penalty)

            # Analytical gradients wrt log_lam, log_mu, rho
            d_log_lam = hg - lam
            d_log_mu = ag - mu_v
            d_rho = np.zeros_like(lam)

            # Apply tau chain rule
            if np.any(m00):
                t00 = tau[m00]
                lm00 = lam[m00] * mu_v[m00]
                d_log_lam[m00] += (-lm00 * rho_p) / t00
                d_log_mu[m00] += (-lm00 * rho_p) / t00
                d_rho[m00] = (-lm00) / t00
            if np.any(m01):
                t01 = tau[m01]
                d_log_lam[m01] += (lam[m01] * rho_p) / t01
                d_rho[m01] = lam[m01] / t01
            if np.any(m10):
                t10 = tau[m10]
                d_log_mu[m10] += (mu_v[m10] * rho_p) / t10
                d_rho[m10] = mu_v[m10] / t10
            if np.any(m11):
                d_rho[m11] = -1.0 / tau[m11]

            w_dlam = weights * d_log_lam
            w_dmu = weights * d_log_mu

            grad = np.zeros_like(params)
            # Negative because we minimize negative log-likelihood
            grad_atk = -(
                np.bincount(home_idx, weights=w_dlam, minlength=n_teams)
                + np.bincount(away_idx, weights=w_dmu, minlength=n_teams)
            ) + reg * atk
            grad_dfn = -(
                np.bincount(away_idx, weights=w_dlam, minlength=n_teams)
                + np.bincount(home_idx, weights=w_dmu, minlength=n_teams)
            ) + reg * dfn

            grad[:n_teams] = grad_atk
            grad[n_teams : 2 * n_teams] = grad_dfn
            grad[2 * n_teams] = -np.sum(w_dlam + w_dmu)
            grad[2 * n_teams + 1] = -np.sum(w_dlam)
            grad[2 * n_teams + 2] = -np.sum(weights * d_rho)

            return float(loss), grad

        bounds = [(-2.0, 2.0)] * (2 * n_teams) + [(-1.5, 1.5), (-0.5, 1.0), (-0.15, 0.15)]
        res = minimize(
            neg_ll_and_grad,
            x0,
            method="L-BFGS-B",
            jac=True,
            bounds=bounds,
            options={"maxiter": 120, "ftol": 1e-7},
        )

        p = res.x
        self.teams = teams_set
        self.team_to_idx = new_team_to_idx
        self.attack = p[:n_teams].copy()
        self.defense = p[n_teams : 2 * n_teams].copy()
        self.mu = float(p[2 * n_teams])
        self.gamma = float(p[2 * n_teams + 1])
        self.rho = float(p[2 * n_teams + 2])
        self._last_params = p.copy()
        self.fitted = True
        return self

    def expected_goals(self, home_team: str, away_team: str) -> Tuple[float, float]:
        if not self.fitted:
            return 1.45, 1.15
        h_atk = self.attack[self.team_to_idx[home_team]] if home_team in self.team_to_idx else -0.08
        h_dfn = self.defense[self.team_to_idx[home_team]] if home_team in self.team_to_idx else 0.08
        a_atk = self.attack[self.team_to_idx[away_team]] if away_team in self.team_to_idx else -0.08
        a_dfn = self.defense[self.team_to_idx[away_team]] if away_team in self.team_to_idx else 0.08

        lam_h = math.exp(max(-2.5, min(2.0, self.mu + self.gamma + h_atk + a_dfn)))
        lam_a = math.exp(max(-2.5, min(2.0, self.mu + a_atk + h_dfn)))
        return lam_h, lam_a

    def scoreline_matrix(self, home_team: str, away_team: str) -> Tuple[np.ndarray, float, float]:
        lam_h, lam_a = self.expected_goals(home_team, away_team)
        goals = np.arange(self.max_goals)
        p_h = poisson.pmf(goals, lam_h)
        p_a = poisson.pmf(goals, lam_a)
        mat = np.outer(p_h, p_a)

        # Apply Dixon-Coles correlation to low scores
        rho = self.rho
        mat[0, 0] *= max(0.05, 1.0 - lam_h * lam_a * rho)
        mat[0, 1] *= max(0.05, 1.0 + lam_h * rho)
        mat[1, 0] *= max(0.05, 1.0 + lam_a * rho)
        mat[1, 1] *= max(0.05, 1.0 - rho)

        total = float(np.sum(mat))
        if total > 0:
            mat /= total
        return mat, lam_h, lam_a

    def predict_markets(
        self,
        home_team: str,
        away_team: str,
        ah_lines: Optional[List[float]] = None,
    ) -> Dict[str, Any]:
        mat, lam_h, lam_a = self.scoreline_matrix(home_team, away_team)
        n = mat.shape[0]
        h_idx, a_idx = np.meshgrid(np.arange(n), np.arange(n), indexing="ij")

        # 1X2
        p_home = float(np.sum(mat[h_idx > a_idx]))
        p_draw = float(np.sum(mat[h_idx == a_idx]))
        p_away = float(np.sum(mat[h_idx < a_idx]))

        # Over / Under
        total_goals = h_idx + a_idx
        ou: Dict[str, Dict[str, float]] = {}
        for line in (1.5, 2.5, 3.5, 4.5):
            p_over = float(np.sum(mat[total_goals > line]))
            p_under = float(np.sum(mat[total_goals < line]))
            ou[f"{line:.1f}"] = {
                "over": p_over,
                "under": p_under,
                "fair_over": round(1.0 / max(p_over, 1e-6), 3),
                "fair_under": round(1.0 / max(p_under, 1e-6), 3),
            }

        # BTTS
        p_btts_yes = float(np.sum(mat[(h_idx >= 1) & (a_idx >= 1)]))
        p_btts_no = 1.0 - p_btts_yes

        # Asian Handicap
        lines_to_eval = ah_lines if ah_lines is not None else [-1.5, -1.25, -1.0, -0.75, -0.5, -0.25, 0.0, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5]
        ah_table: Dict[str, Dict[str, Any]] = {}
        for line in lines_to_eval:
            ah_table[f"{line:+.2f}"] = self.asian_handicap_probs(mat, line)

        # Top exact scorelines + 6x6 heatmap
        flat_scores = []
        for h in range(min(6, n)):
            for a in range(min(6, n)):
                flat_scores.append({"home": h, "away": a, "score": f"{h}-{a}", "prob": float(mat[h, a])})
        flat_scores.sort(key=lambda x: x["prob"], reverse=True)

        heatmap = [[round(float(mat[h, a]), 4) for a in range(6)] for h in range(6)]

        return {
            "expected_goals": {"home": round(lam_h, 3), "away": round(lam_a, 3), "total": round(lam_h + lam_a, 3)},
            "probs_1x2": {"home": p_home, "draw": p_draw, "away": p_away},
            "over_under": ou,
            "btts": {
                "yes": p_btts_yes,
                "no": p_btts_no,
                "fair_yes": round(1.0 / max(p_btts_yes, 1e-6), 3),
                "fair_no": round(1.0 / max(p_btts_no, 1e-6), 3),
            },
            "asian_handicap": ah_table,
            "top_scorelines": flat_scores[:8],
            "scoreline_heatmap": heatmap,
            "rho": round(self.rho, 4),
        }

    @staticmethod
    def asian_handicap_probs(mat: np.ndarray, line: float) -> Dict[str, Any]:
        """
        Compute exact WIN / HALF_WIN / PUSH / HALF_LOSS / LOSS probabilities and
        exact fair odds for both Home (at `line`) and Away (at `-line`).
        """
        n = mat.shape[0]
        res = {}
        for side in ("H", "A"):
            counts = {"WIN": 0.0, "HALF_WIN": 0.0, "PUSH": 0.0, "HALF_LOSS": 0.0, "LOSS": 0.0}
            for h in range(n):
                for a in range(n):
                    p = float(mat[h, a])
                    if p < 1e-9:
                        continue
                    out = asian_handicap_outcome(h, a, line, side)
                    counts[out] += p

            win_eq = counts["WIN"] + 0.5 * counts["HALF_WIN"]
            loss_eq = counts["LOSS"] + 0.5 * counts["HALF_LOSS"]
            fair_odds = (1.0 + loss_eq / max(win_eq, 1e-6)) if win_eq > 1e-6 else 99.0
            # Effective non-push win probability (used for display & intuition)
            eff_prob = win_eq / max(win_eq + loss_eq, 1e-6)

            key = "home" if side == "H" else "away"
            res[key] = {
                "line": line if side == "H" else -line,
                "p_win": round(counts["WIN"], 4),
                "p_half_win": round(counts["HALF_WIN"], 4),
                "p_push": round(counts["PUSH"], 4),
                "p_half_loss": round(counts["HALF_LOSS"], 4),
                "p_loss": round(counts["LOSS"], 4),
                "effective_prob": round(eff_prob, 4),
                "fair_odds": round(fair_odds, 3),
            }
        return res

    @staticmethod
    def asian_handicap_ev(ah_side_probs: Dict[str, Any], decimal_odds: float) -> Tuple[float, float]:
        """
        Return (EV as fraction of 1 unit stake, Kelly fraction for full Kelly).
        EV = p_win*(O-1) + 0.5*p_half_win*(O-1) - 0.5*p_half_loss - p_loss
        """
        o_net = decimal_odds - 1.0
        if o_net <= 0:
            return -1.0, 0.0
        ev = (
            ah_side_probs["p_win"] * o_net
            + 0.5 * ah_side_probs["p_half_win"] * o_net
            - 0.5 * ah_side_probs["p_half_loss"]
            - ah_side_probs["p_loss"]
        )
        # Approximate Kelly using variance of return: f* = EV / Var(R) (clipped safely)
        var_r = (
            ah_side_probs["p_win"] * (o_net ** 2)
            + ah_side_probs["p_half_win"] * ((0.5 * o_net) ** 2)
            + ah_side_probs["p_half_loss"] * 0.25
            + ah_side_probs["p_loss"] * 1.0
            - ev ** 2
        )
        kelly = max(0.0, ev / max(var_r, 1e-6)) if ev > 0 else 0.0
        return ev, min(kelly, 0.5)

    def team_strengths(self) -> Dict[str, Dict[str, float]]:
        if not self.fitted:
            return {}
        out = {}
        for t, idx in self.team_to_idx.items():
            # Attack multiplier (>1 means stronger than league average), Defense multiplier (<1 means stronger defense)
            atk_mult = math.exp(float(self.attack[idx]))
            def_mult = math.exp(float(self.defense[idx]))
            out[t] = {
                "attack_raw": round(float(self.attack[idx]), 3),
                "defense_raw": round(float(self.defense[idx]), 3),
                "attack_index": round(atk_mult * 100.0, 1),
                "defense_index": round((1.0 / max(def_mult, 0.1)) * 100.0, 1),  # higher = better defense
                "net_strength": round(float(self.attack[idx] - self.defense[idx]), 3),
            }
        return out
