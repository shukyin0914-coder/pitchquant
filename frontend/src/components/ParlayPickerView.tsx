import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  Flame,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Target,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../api';
import { isAwayFavLine } from '../unifiedSignal';
import type { Parlay5Candidate, Parlay5Response } from '../types';

type StrategyPreset = 'balanced' | 'strict_trifecta' | 'wide_agree';
type ComboSlot = 'A' | 'B';
type PickerMode = 'single' | 'parlay5';
type SingleSortMode = 'ev' | 'time';

function getHandicapHint(line: string): string | null {
  const s = (line || '').trim();
  if (s === '+0.5/+1') return '受讓半一 · 和波贏全 · 輸1球只輸半格';
  if (s === '0/+0.5') return '受讓平半 · 和波贏半格';
  if (s === '0/-0.5') return '讓平半 · 和波輸半格';
  if (s === '-0.5/-1') return '讓半一 · 贏1球贏半 · 贏2球贏全';
  if (s === '0') return '平手盤 · 和波走盤退本';
  if (s === '-1') return '讓一球 · 贏1球走盤 · 贏2球贏全';
  if (s === '+1') return '受讓一球 · 輸1球走盤 · 和波贏全';
  if (s === '-1/-1.5') return '讓一球/球半 · 贏1球輸半 · 贏2球贏全';
  if (s === '+1/+1.5') return '受讓一球/球半 · 輸1球贏半 · 和波贏全';
  return null;
}

interface SinglePortfolioAnalytics {
  n: number;
  sTierCount: number;
  aTierCount: number;
  trifectaCount: number;
  uniqueLeagues: number;
  maxSameLg: number;
  overConcentratedLeagues: { league: string; count: number }[];
  totalStake: number;
  avgWrPct: number;
  avgOdds: number;
  evProfit: number;
  roiPct: number;
  maxReturn: number;
  maxProfit: number;
  minHitsToProfit: number;
  profitProbPct: number;
  wipeoutProbPct: number;
  optional2x1: {
    legs: [Parlay5Candidate, Parlay5Candidate];
    rawMult: number;
    effMult: number;
    hitProbPct: number;
    roiPct: number;
  } | null;
}

function getSinglePickStake(pick: Parlay5Candidate, baseStake: number, tieredStaking: boolean): number {
  const st = Math.max(10, baseStake || 50);
  if (!tieredStaking) return st;
  return pick.is_trifecta ? st : Math.max(10, Math.round(st / 2));
}

function computeSinglePortfolioAnalytics(
  picks: Parlay5Candidate[],
  stakePerBet: number,
  applyQuarterHaircut: boolean,
  tieredStaking: boolean
): SinglePortfolioAnalytics | null {
  const n = picks.length;
  if (n === 0) return null;

  const lgMap: Record<string, number> = {};
  for (const p of picks) lgMap[p.league] = (lgMap[p.league] || 0) + 1;
  const uniqueLeagues = Object.keys(lgMap).length;
  const maxSameLg = Math.max(...Object.values(lgMap));
  const overConcentratedLeagues = Object.entries(lgMap)
    .filter(([, cnt]) => cnt >= 3)
    .map(([league, count]) => ({ league, count }));

  const probs = picks.map((l) => Math.max(0.42, Math.min(0.76, l.calibrated_win_prob_pct / 100)));
  const effMults = picks.map((l) => effWinMult(l.pick_odds, l.is_quarter_ball, applyQuarterHaircut));
  const stakes = picks.map((l) => getSinglePickStake(l, stakePerBet, tieredStaking));

  const totalStake = stakes.reduce((a, b) => a + b, 0);
  const expReturn = picks.reduce((acc, _, i) => acc + stakes[i] * probs[i] * effMults[i], 0);
  const evProfit = expReturn - totalStake;
  const roiPct = totalStake > 0 ? (evProfit / totalStake) * 100 : 0;
  const maxReturn = picks.reduce((acc, l, i) => acc + stakes[i] * l.pick_odds, 0);
  const maxProfit = maxReturn - totalStake;
  const avgWrPct = (probs.reduce((a, b) => a + b, 0) / n) * 100;
  const avgOdds = picks.reduce((a, l) => a + l.pick_odds, 0) / n;
  const avgEffMult = effMults.reduce((a, b) => a + b, 0) / n;

  // Exact net-profit distribution supporting both flat & tiered (S=1注 / A=半注) stakes
  let profitDist = new Map<number, number>([[0, 1.0]]);
  let wipeoutProb = 1.0;
  for (let i = 0; i < n; i++) {
    const p = probs[i];
    wipeoutProb *= 1 - p;
    const winDelta = Math.round(stakes[i] * (effMults[i] - 1));
    const loseDelta = -Math.round(stakes[i]);
    const next = new Map<number, number>();
    for (const [cur, prob] of profitDist.entries()) {
      const wk = cur + winDelta;
      const lk = cur + loseDelta;
      next.set(wk, (next.get(wk) || 0) + prob * p);
      next.set(lk, (next.get(lk) || 0) + prob * (1 - p));
    }
    profitDist = next;
  }

  let profitProb = 0;
  for (const [net, prob] of profitDist.entries()) {
    if (net > 0) profitProb += prob;
  }
  const minHitsToProfit = Math.min(n, Math.floor(n / Math.max(1.01, avgEffMult)) + 1);
  const wipeoutProbPct = wipeoutProb * 100;

  // Optional 2-fold pairing: strictly Top 2 highest-confidence picks from DIFFERENT leagues
  const rankedFor2x1 = [...picks].sort(
    (a, b) =>
      (b.is_trifecta ? 1 : 0) - (a.is_trifecta ? 1 : 0) ||
      b.quality_score - a.quality_score ||
      b.calibrated_win_prob_pct - a.calibrated_win_prob_pct
  );
  let optional2x1: SinglePortfolioAnalytics['optional2x1'] = null;
  if (rankedFor2x1.length >= 2) {
    const first = rankedFor2x1[0];
    const second = rankedFor2x1.find((x) => x.id !== first.id && x.league !== first.league);
    if (second) {
      const p1 = Math.max(0.42, Math.min(0.76, first.calibrated_win_prob_pct / 100));
      const p2 = Math.max(0.42, Math.min(0.76, second.calibrated_win_prob_pct / 100));
      const m1 = effWinMult(first.pick_odds, first.is_quarter_ball, applyQuarterHaircut);
      const m2 = effWinMult(second.pick_odds, second.is_quarter_ball, applyQuarterHaircut);
      const rawMult = first.pick_odds * second.pick_odds;
      const effMult = m1 * m2;
      const hitProbPct = p1 * p2 * 100;
      const roi2 = (p1 * p2 * effMult - 1) * 100;
      const orderedPair: [Parlay5Candidate, Parlay5Candidate] =
        first.kickoff_sort_key.localeCompare(second.kickoff_sort_key) <= 0
          ? [first, second]
          : [second, first];
      optional2x1 = {
        legs: orderedPair,
        rawMult,
        effMult,
        hitProbPct,
        roiPct: roi2,
      };
    }
  }

  const sTierCount = picks.filter((x) => x.is_trifecta).length;
  return {
    n,
    sTierCount,
    aTierCount: n - sTierCount,
    trifectaCount: sTierCount,
    uniqueLeagues,
    maxSameLg,
    overConcentratedLeagues,
    totalStake,
    avgWrPct,
    avgOdds,
    evProfit,
    roiPct,
    maxReturn,
    maxProfit,
    minHitsToProfit,
    profitProbPct: profitProb * 100,
    wipeoutProbPct,
    optional2x1,
  };
}

interface ParlayPickerViewProps {
  refreshSignal?: number;
  onGoToPending?: () => void;
  onGoToAsk?: () => void;
}

interface SlipAnalytics {
  n: number;
  uniqueLeagues: number;
  maxSameLg: number;
  avgSingleWr: number;
  singleStake: number;
  singleEvProfit: number;
  singleRoi: number;
  allInLabel: string;
  pAll: number;
  allInMaxPay: number;
  allInEvProfit: number;
  allInRoi: number;
  p5x6: {
    label: string;
    lines: number;
    totalStake: number;
    hitProbPct: number;
    allHitPay: number;
    minMiss1Pay: number;
    maxMiss1Pay: number;
    evProfit: number;
    roiPct: number;
  } | null;
  p5x16: {
    totalStake: number;
    hitProbPct: number;
    allHitPay: number;
    evProfit: number;
    roiPct: number;
  } | null;
  cashoutLadder: {
    gapMins: number | null;
    gap34Mins: number | null;
    status: 'PERFECT' | 'TIGHT' | 'CLASH' | 'UNKNOWN';
    label: string;
    probFirst3WinPct: number;
    probFirst4WinPct: number;
    first4AvgWrPct: number;
    leg5WrPct: number;
    frontTrifectaCount: number;
    frontLoadedOptimal: boolean;
    frontLoadedLabel: string;
    est5x6Co4wPay: number;
    est5x1Co4wPay: number;
    rawProd4: number;
  } | null;
}

function computeSlipAnalytics(
  legs: Parlay5Candidate[],
  stakePerLine: number,
  applyQuarterHaircut: boolean
): SlipAnalytics | null {
  const n = legs.length;
  if (n === 0) return null;

  const lgMap: Record<string, number> = {};
  for (const l of legs) lgMap[l.league] = (lgMap[l.league] || 0) + 1;
  const maxSameLg = Math.max(...Object.values(lgMap));
  const uniqueLeagues = Object.keys(lgMap).length;

  const probs = legs.map((l) => {
    const sameLgPenalty = (lgMap[l.league] - 1) * 0.015;
    return Math.max(0.42, Math.min(0.76, l.calibrated_win_prob_pct / 100 - sameLgPenalty));
  });
  const mults = legs.map((l) => effWinMult(l.pick_odds, l.is_quarter_ball, applyQuarterHaircut));
  const rawOdds = legs.map((l) => l.pick_odds);

  const expComboReturn = (k: number) => {
    const combs = combinations(
      legs.map((_, i) => i),
      k
    );
    let ev = 0;
    let maxRet = 0;
    let minSingleRet = Infinity;
    for (const comb of combs) {
      let eProd = 1;
      let mProd = 1;
      for (const i of comb) {
        eProd *= probs[i] * mults[i];
        mProd *= mults[i];
      }
      ev += eProd;
      maxRet += mProd;
      if (mProd < minSingleRet) minSingleRet = mProd;
    }
    return { count: combs.length, ev, maxRet, minSingleRet: Number.isFinite(minSingleRet) ? minSingleRet : 0 };
  };

  let dp = [1.0];
  for (const p of probs) {
    const next = new Array(dp.length + 1).fill(0);
    for (let h = 0; h < dp.length; h++) {
      next[h] += dp[h] * (1 - p);
      next[h + 1] += dp[h] * p;
    }
    dp = next;
  }

  const avgSingleWr = (probs.reduce((a, b) => a + b, 0) / n) * 100;
  const c1 = expComboReturn(1);
  const c2 = n >= 2 ? expComboReturn(2) : null;
  const c3 = n >= 3 ? expComboReturn(3) : null;
  const c4 = n >= 4 ? expComboReturn(4) : null;
  const c5 = n >= 5 ? expComboReturn(5) : null;

  const st = Math.max(10, stakePerLine || 50);
  const singleEvProfit = (c1.ev - n) * st;
  const singleRoi = ((c1.ev - n) / n) * 100;

  const topC = n === 5 ? c5! : n === 4 ? c4! : n === 3 ? c3! : n === 2 ? c2! : c1;
  const pAll = (dp[n] || 0) * 100;
  const allInMaxPay = topC.maxRet * st;
  const allInEvProfit = (topC.ev - 1) * st;
  const allInRoi = (topC.ev - 1) * 100;

  let p5x6: SlipAnalytics['p5x6'] = null;
  if (n === 5 && c4 && c5) {
    const fourMults = combinations([0, 1, 2, 3, 4], 4).map((comb) =>
      comb.reduce((acc, i) => acc * mults[i], 1)
    );
    const evTot = c4.ev + c5.ev;
    p5x6 = {
      label: '5 串 6（容許錯 1 關）',
      lines: 6,
      totalStake: 6 * st,
      hitProbPct: ((dp[4] || 0) + (dp[5] || 0)) * 100,
      allHitPay: (c4.maxRet + c5.maxRet) * st,
      minMiss1Pay: Math.min(...fourMults) * st,
      maxMiss1Pay: Math.max(...fourMults) * st,
      evProfit: (evTot - 6) * st,
      roiPct: ((evTot - 6) / 6) * 100,
    };
  } else if (n === 4 && c3 && c4) {
    const threeMults = combinations([0, 1, 2, 3], 3).map((comb) =>
      comb.reduce((acc, i) => acc * mults[i], 1)
    );
    const evTot = c3.ev + c4.ev;
    p5x6 = {
      label: '4 串 5（容許錯 1 關）',
      lines: 5,
      totalStake: 5 * st,
      hitProbPct: ((dp[3] || 0) + (dp[4] || 0)) * 100,
      allHitPay: (c3.maxRet + c4.maxRet) * st,
      minMiss1Pay: Math.min(...threeMults) * st,
      maxMiss1Pay: Math.max(...threeMults) * st,
      evProfit: (evTot - 5) * st,
      roiPct: ((evTot - 5) / 5) * 100,
    };
  } else if (n === 3 && c2 && c3) {
    const twoMults = combinations([0, 1, 2], 2).map((comb) =>
      comb.reduce((acc, i) => acc * mults[i], 1)
    );
    const evTot = c2.ev + c3.ev;
    p5x6 = {
      label: '3 串 4（容許錯 1 關）',
      lines: 4,
      totalStake: 4 * st,
      hitProbPct: ((dp[2] || 0) + (dp[3] || 0)) * 100,
      allHitPay: (c2.maxRet + c3.maxRet) * st,
      minMiss1Pay: Math.min(...twoMults) * st,
      maxMiss1Pay: Math.max(...twoMults) * st,
      evProfit: (evTot - 4) * st,
      roiPct: ((evTot - 4) / 4) * 100,
    };
  }

  let p5x16: SlipAnalytics['p5x16'] = null;
  if (n === 5 && c3 && c4 && c5) {
    const evTot = c3.ev + c4.ev + c5.ev;
    p5x16 = {
      totalStake: 16 * st,
      hitProbPct: ((dp[3] || 0) + (dp[4] || 0) + (dp[5] || 0)) * 100,
      allHitPay: (c3.maxRet + c4.maxRet + c5.maxRet) * st,
      evProfit: (evTot - 16) * st,
      roiPct: ((evTot - 16) / 16) * 100,
    };
  }

  let cashoutLadder: SlipAnalytics['cashoutLadder'] = null;
  if (n === 5) {
    const t3 = legs[2].kickoff_epoch_ms;
    const t4 = legs[3].kickoff_epoch_ms;
    const t5 = legs[4].kickoff_epoch_ms;
    const gap34Mins = t3 && t4 ? Math.round((t4 - t3) / 60000) : null;
    const gapMins = t4 && t5 ? Math.round((t5 - t4) / 60000) : null;
    const status =
      gapMins === null
        ? 'UNKNOWN'
        : gapMins >= 120
        ? 'PERFECT'
        : gapMins >= 45
        ? 'TIGHT'
        : 'CLASH';
    const label =
      status === 'PERFECT'
        ? `🟢 完美派彩快階梯（第 5 關遲過頭 4 關 ${formatMinsGap(gapMins!)}，頭 4 關完場先開波！）`
        : status === 'TIGHT'
        ? `🟡 時間略緊（第 5 關比第 4 關遲 ${formatMinsGap(gapMins!)}，頭 4 關下半場已可見真章）`
        : status === 'CLASH'
        ? `🟠 尾兩關撞開波時間（間隔 ${formatMinsGap(gapMins ?? 0)}），難做賽前派彩快；可撳「✕ 飛走」換較遲開波場次`
        : '⚪ 部分場次缺開波時間，請先確認時間順序';

    const probFirst3WinPct = probs[0] * probs[1] * probs[2] * 100;
    const probFirst4WinPct = probs[0] * probs[1] * probs[2] * probs[3] * 100;
    const first4AvgWrPct = ((probs[0] + probs[1] + probs[2] + probs[3]) / 4) * 100;
    const leg5WrPct = probs[4] * 100;
    const frontTrifectaCount = legs.slice(0, 4).filter((x) => x.is_trifecta).length;
    const frontLoadedOptimal = first4AvgWrPct >= leg5WrPct - 0.5;
    const frontLoadedLabel = frontLoadedOptimal
      ? `✅ 強膽已擺頭：頭 4 關均勝 ${first4AvgWrPct.toFixed(1)}% ≥ 尾關 ${leg5WrPct.toFixed(1)}%（頭 4 關含 ${frontTrifectaCount} 場三合一），最大機會直接派彩快！`
      : `💡 強膽開波偏遲：尾關 ${leg5WrPct.toFixed(1)}% 高於頭 4 均勝 ${first4AvgWrPct.toFixed(1)}%（實戰開波時間無法對調，可「✕ 飛走」較弱早場調整）`;

    const g4 = mults[0] * mults[1] * mults[2] * mults[3];
    const rawProd4 = rawOdds[0] * rawOdds[1] * rawOdds[2] * rawOdds[3];
    const pending3s = combinations([0, 1, 2, 3], 3).reduce(
      (sum, comb) => sum + comb.reduce((acc, i) => acc * mults[i], 1),
      0
    );
    const CO_FACTOR = 0.88;
    const est5x6Co4wPay = (g4 + CO_FACTOR * (pending3s + g4)) * st;
    const est5x1Co4wPay = g4 * CO_FACTOR * st;
    cashoutLadder = {
      gapMins,
      gap34Mins,
      status,
      label,
      probFirst3WinPct,
      probFirst4WinPct,
      first4AvgWrPct,
      leg5WrPct,
      frontTrifectaCount,
      frontLoadedOptimal,
      frontLoadedLabel,
      est5x6Co4wPay,
      est5x1Co4wPay,
      rawProd4,
    };
  }

  return {
    n,
    uniqueLeagues,
    maxSameLg,
    avgSingleWr,
    singleStake: n * st,
    singleEvProfit,
    singleRoi,
    allInLabel: `${n} 串 1`,
    pAll,
    allInMaxPay,
    allInEvProfit,
    allInRoi,
    p5x6,
    p5x16,
    cashoutLadder,
  };
}

function effWinMult(odds: number, isQuarter: boolean, applyHaircut: boolean): number {
  if (!applyHaircut || !isQuarter) return odds;
  // Conservative 25% quarter-ball half-win haircut: 75% full win + 25% half-win ((1 + odds)/2)
  return 0.75 * odds + 0.25 * ((1 + odds) / 2);
}

function combinations<T>(arr: T[], k: number): T[][] {
  const out: T[][] = [];
  const helper = (start: number, cur: T[]) => {
    if (cur.length === k) {
      out.push([...cur]);
      return;
    }
    for (let i = start; i <= arr.length - (k - cur.length); i++) {
      cur.push(arr[i]);
      helper(i + 1, cur);
      cur.pop();
    }
  };
  if (k >= 1 && k <= arr.length) helper(0, []);
  return out;
}

function formatMinsGap(mins: number): string {
  if (mins <= 0) return '同時間開波';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m} 分鐘`;
  if (m === 0) return `${h} 小時`;
  return `${h} 小時 ${m} 分鐘`;
}

/**
 * Cash-Out Front-Load Optimizer:
 * Given pinned legs + eligible ranked pool, searches valid 5-leg combinations (strictly obeying
 * maxPerLeague & preserving overall ticket quality) to place the HIGHEST-CONFIDENCE matches
 * (🔥 三合一 / highest calibrated WR) into earlier kickoffs (#1–#4) with a clean Cash-Out window
 * before Leg #5, maximizing P(頭4關全中) so the user can directly Cash-Out!
 */
function pickBestFrontLoaded5(
  pinnedLegs: Parlay5Candidate[],
  candidatePool: Parlay5Candidate[],
  maxPerLeague: number,
  baselineAvgQuality: number
): Parlay5Candidate[] | null {
  const need = 5 - pinnedLegs.length;
  if (need <= 0) return pinnedLegs.slice(0, 5);
  const pinnedIds = new Set(pinnedLegs.map((x) => x.id));
  const avail = candidatePool.filter((c) => !pinnedIds.has(c.id)).slice(0, 14);
  if (avail.length < need) return null;

  const combos = combinations(avail, need);
  let bestLegs: Parlay5Candidate[] | null = null;
  let bestScore = -Infinity;

  for (const picked of combos) {
    const five = [...pinnedLegs, ...picked];
    // Enforce league diversification strictly
    const lgCounts: Record<string, number> = {};
    let lgOk = true;
    for (const item of five) {
      const cnt = (lgCounts[item.league] || 0) + 1;
      if (cnt > maxPerLeague) {
        lgOk = false;
        break;
      }
      lgCounts[item.league] = cnt;
    }
    if (!lgOk) continue;

    // Never sacrifice real overall ticket quality just to chase timing
    const avgQ = five.reduce((s, x) => s + x.quality_score, 0) / 5;
    if (avgQ < baselineAvgQuality - 6.0) continue;

    // Sort chronologically (early -> late) to measure real Cash-Out front-loading!
    five.sort(
      (a, b) => a.kickoff_sort_key.localeCompare(b.kickoff_sort_key) || b.quality_score - a.quality_score
    );

    const probs = five.map((l) => {
      const pen = ((lgCounts[l.league] || 1) - 1) * 0.015;
      return Math.max(0.42, Math.min(0.76, l.calibrated_win_prob_pct / 100 - pen));
    });
    const probFirst3 = probs[0] * probs[1] * probs[2] * 100;
    const probFirst4 = probs[0] * probs[1] * probs[2] * probs[3] * 100;
    const front4Avg = ((probs[0] + probs[1] + probs[2] + probs[3]) / 4) * 100;
    const leg5P = probs[4] * 100;
    const frontLoadEdge = front4Avg - leg5P; // positive = strongest legs naturally kick off FIRST!
    const frontTrifectas = five.slice(0, 4).filter((x) => x.is_trifecta).length;
    const first2Trifectas = five.slice(0, 2).filter((x) => x.is_trifecta).length;

    const t3 = five[2].kickoff_epoch_ms;
    const t4 = five[3].kickoff_epoch_ms;
    const t5 = five[4].kickoff_epoch_ms;
    const gap45 = t4 && t5 ? (t5 - t4) / 60000 : -1;
    const gap34 = t3 && t4 ? (t4 - t3) / 60000 : -1;

    let gapBonus = 0;
    if (gap45 >= 120) gapBonus += 14.0;
    else if (gap45 >= 60) gapBonus += 7.0;
    else if (gap45 >= 30) gapBonus += 2.5;
    if (gap34 >= 90) gapBonus += 2.0;

    const score =
      avgQ * 0.80 +
      probFirst4 * 0.72 +
      probFirst3 * 0.16 +
      Math.max(-5.0, Math.min(10.0, frontLoadEdge * 0.65)) +
      frontTrifectas * 2.0 +
      first2Trifectas * 1.2 +
      gapBonus;

    if (score > bestScore) {
      bestScore = score;
      bestLegs = five;
    }
  }

  return bestLegs;
}

export const ParlayPickerView: React.FC<ParlayPickerViewProps> = ({
  refreshSignal = 0,
  onGoToPending,
  onGoToAsk,
}) => {
  const [data, setData] = useState<Parlay5Response | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const reqIdRef = useRef(0);

  // Top Mode: Single-Match Flat-Stake Picks vs 5-Leg Parlay Builder
  const [viewMode, setViewMode] = useState<PickerMode>(() => {
    try {
      const saved = localStorage.getItem('pq_picker_mode');
      return saved === 'parlay5' ? 'parlay5' : 'single';
    } catch {
      return 'single';
    }
  });
  const [singleSort, setSingleSort] = useState<SingleSortMode>('time');

  const handleSetViewMode = (m: PickerMode) => {
    setViewMode(m);
    try {
      localStorage.setItem('pq_picker_mode', m);
    } catch {
      // ignore
    }
  };

  // Strategy & Risk Controls (Unified: S=Trifecta ≤2.00 + A=AI ≤2.00, max 2/league)
  const [strategy, setStrategy] = useState<StrategyPreset>('balanced');
  const [maxPerLeague, setMaxPerLeague] = useState<number>(2);
  const [maxOdds, setMaxOdds] = useState<number>(2.0);
  const [stakePerLine, setStakePerLine] = useState<number>(100);
  const [tieredStaking, setTieredStaking] = useState<boolean>(true);
  const [excludeAwayFav, setExcludeAwayFav] = useState<boolean>(false);
  const [applyQuarterHaircut, setApplyQuarterHaircut] = useState<boolean>(true);
  const [preferFrontLoaded, setPreferFrontLoaded] = useState<boolean>(true);

  // Interactive leg controls (strictly in-memory: browser reload or clicking 「重新整理」 ALWAYS restores skipped legs!)
  const [excludedIds, setExcludedIds] = useState<number[]>([]);
  const [pinnedIds, setPinnedIds] = useState<number[]>([]);
  const [activeCombo, setActiveCombo] = useState<ComboSlot>('A');
  const [showFilteredOut, setShowFilteredOut] = useState(false);
  const [copied, setCopied] = useState(false);

  const loadData = useCallback(async (resetOverrides = false) => {
    const reqId = ++reqIdRef.current;
    if (resetOverrides) {
      setExcludedIds([]);
      setPinnedIds([]);
      setActiveCombo('A');
    }
    setLoading(true);
    setErr(null);
    try {
      const res = await api.getParlay5();
      if (reqId === reqIdRef.current) {
        setData(res);
      }
    } catch (e) {
      if (reqId === reqIdRef.current) {
        setErr(e instanceof Error ? e.message : '載入 5 關精選失敗');
      }
    } finally {
      if (reqId === reqIdRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    // Re-fetching on mount or parent refreshSignal clears temporary skips so flown-out matches reappear cleanly
    loadData(true);
  }, [loadData, refreshSignal]);

  // Evaluate eligibility of every upcoming candidate under current strategy + odds cap
  const { eligiblePool, rejectedPool } = useMemo(() => {
    const cands = data?.candidates || [];
    const elig: Parlay5Candidate[] = [];
    const rej: Array<{ item: Parlay5Candidate; reason: string }> = [];

    for (const c of cands) {
      if (c.disagree) {
        rej.push({ item: c, reason: c.reject_reason || '新舊唱反調（實測勝率偏低）' });
        continue;
      }
      if (c.pick_side !== 'HOME' && c.pick_side !== 'AWAY') {
        rej.push({ item: c, reason: c.reject_reason || '系統觀望（無明確方向）' });
        continue;
      }
      if (strategy === 'strict_trifecta' && !c.is_trifecta) {
        rej.push({ item: c, reason: '未達 🔥 S 級首選（三引擎未完全一致）' });
        continue;
      }
      if (strategy === 'balanced' && c.tier_code !== 'TRIFECTA' && c.tier_code !== 'AI_STRONG') {
        rej.push({ item: c, reason: c.reject_reason || '未達 S / A 級門檻（觀望）' });
        continue;
      }
      if (
        strategy === 'wide_agree' &&
        c.tier_code !== 'TRIFECTA' &&
        c.tier_code !== 'AI_STRONG' &&
        c.tier_code !== 'BOTH_AGREE'
      ) {
        rej.push({ item: c, reason: c.reject_reason || '未達 S / A 級或新舊雙一致' });
        continue;
      }
      if (maxOdds < 9 && c.pick_odds > maxOdds + 1e-6) {
        rej.push({
          item: c,
          reason: `高水 @${c.pick_odds.toFixed(2)} > @${maxOdds.toFixed(2)} 自動過濾`,
        });
        continue;
      }
      if (excludeAwayFav && (c.is_away_fav ?? isAwayFavLine(c.pick_side, c.pick_line))) {
        rej.push({
          item: c,
          reason: `已啟用擋客讓球（買客讓 [${c.pick_line}]）`,
        });
        continue;
      }
      elig.push(c);
    }
    return { eligiblePool: elig, rejectedPool: rej };
  }, [data, strategy, maxOdds, excludeAwayFav]);

  // Select Combo A (Primary Top-5) AND Combo B (2nd distinct 5-leg combination when available!)
  const { combo1Legs, combo1Ids, combo2, activePoolCount, skippedItems } = useMemo(() => {
    const exclSet = new Set(excludedIds);
    const byId = new Map<number, Parlay5Candidate>();
    for (const c of data?.candidates || []) byId.set(c.id, c);

    const activePool = eligiblePool.filter((c) => !exclSet.has(c.id));
    const skipped = excludedIds
      .map((id) => byId.get(id))
      .filter((x): x is Parlay5Candidate => Boolean(x));

    const pinnedValid: Parlay5Candidate[] = [];
    const chosen: Parlay5Candidate[] = [];
    const chosenIds = new Set<number>();
    const lgCounts: Record<string, number> = {};

    // 1. Add user-pinned matches first (up to 5)
    for (const pid of pinnedIds) {
      if (exclSet.has(pid)) continue;
      const item = byId.get(pid);
      if (!item || item.pick_side === 'NEUTRAL') continue;
      if (chosen.length < 5) {
        pinnedValid.push(item);
        chosen.push(item);
        chosenIds.add(item.id);
        lgCounts[item.league] = (lgCounts[item.league] || 0) + 1;
      }
    }

    // 2. Baseline pure highest-quality Top-5 respecting maxPerLeague
    const remainingRanked = activePool.filter((c) => !chosenIds.has(c.id));
    for (const c of remainingRanked) {
      if (chosen.length >= 5) break;
      const cnt = lgCounts[c.league] || 0;
      if (cnt >= maxPerLeague) continue;
      chosen.push(c);
      chosenIds.add(c.id);
      lgCounts[c.league] = cnt + 1;
    }

    // 3. Cash-Out Front-Load Optimization (強膽擺頭·派彩快優先):
    //    Maximizes P(頭4關全中) by placing highest-confidence matches into earlier kickoffs
    //    with a clean Cash-Out window before Leg #5 while preserving top overall quality!
    let finalCombo1 = chosen;
    if (preferFrontLoaded && chosen.length === 5 && remainingRanked.length >= 5 - pinnedValid.length + 1) {
      const baseAvgQ = chosen.reduce((s, x) => s + x.quality_score, 0) / 5;
      const opt1 = pickBestFrontLoaded5(pinnedValid, activePool, maxPerLeague, baseAvgQ);
      if (opt1 && opt1.length === 5) {
        finalCombo1 = opt1;
      }
    }

    // Strictly sort Combo A chronologically (早場 → 尾場)
    finalCombo1 = [...finalCombo1].sort(
      (a, b) => a.kickoff_sort_key.localeCompare(b.kickoff_sort_key) || b.quality_score - a.quality_score
    );
    const finalCombo1Ids = new Set(finalCombo1.map((x) => x.id));

    // Build Combo B (2nd distinct 5-leg ticket) ONLY if Combo A is full (5 legs) AND unused eligible matches exist!
    let c2Out: {
      legs: Parlay5Candidate[];
      ids: Set<number>;
      uniqueCount: number;
      sharedCount: number;
      isFullyIndependent: boolean;
    } | null = null;

    if (finalCombo1.length === 5) {
      const unusedEligible = activePool.filter((c) => !finalCombo1Ids.has(c.id));
      let c2Legs: Parlay5Candidate[] = [];
      const c2Ids = new Set<number>();
      const c2LgCounts: Record<string, number> = {};

      // Step 1: Take as many brand-new unused eligible matches as possible (up to 5, respecting maxPerLeague)
      for (const u of unusedEligible) {
        if (c2Legs.length >= 5) break;
        const cnt = c2LgCounts[u.league] || 0;
        if (cnt >= maxPerLeague) continue;
        c2Legs.push(u);
        c2Ids.add(u.id);
        c2LgCounts[u.league] = cnt + 1;
      }

      const uniqueCount = c2Legs.length;
      if (uniqueCount === 5 && preferFrontLoaded && unusedEligible.length >= 6) {
        // Optimize independent Combo B for front-loaded Cash-Out too!
        const baseQ2 = c2Legs.reduce((s, x) => s + x.quality_score, 0) / 5;
        const opt2 = pickBestFrontLoaded5([], unusedEligible, maxPerLeague, baseQ2);
        if (opt2 && opt2.length === 5) {
          c2Legs = opt2;
          c2Ids.clear();
          for (const x of c2Legs) c2Ids.add(x.id);
        }
      } else if (uniqueCount >= 1 && uniqueCount < 5) {
        // Step 2: Fill remaining slots with highest-confidence EARLY core anchors from Combo A (so strong anchors front-load Combo B too!)
        const coreAnchors = [...finalCombo1].sort((a, b) => {
          if (preferFrontLoaded) {
            return (
              (b.is_trifecta ? 1 : 0) - (a.is_trifecta ? 1 : 0) ||
              a.kickoff_sort_key.localeCompare(b.kickoff_sort_key) ||
              b.quality_score - a.quality_score
            );
          }
          return (
            (b.is_trifecta ? 1 : 0) - (a.is_trifecta ? 1 : 0) ||
            b.quality_score - a.quality_score ||
            a.kickoff_sort_key.localeCompare(b.kickoff_sort_key)
          );
        });
        for (const anchor of coreAnchors) {
          if (c2Legs.length >= 5) break;
          if (c2Ids.has(anchor.id)) continue;
          const cnt = c2LgCounts[anchor.league] || 0;
          if (cnt >= maxPerLeague) continue;
          c2Legs.push(anchor);
          c2Ids.add(anchor.id);
          c2LgCounts[anchor.league] = cnt + 1;
        }
      }

      if (uniqueCount >= 1 && c2Legs.length === 5) {
        c2Legs.sort(
          (a, b) => a.kickoff_sort_key.localeCompare(b.kickoff_sort_key) || b.quality_score - a.quality_score
        );
        c2Out = {
          legs: c2Legs,
          ids: c2Ids,
          uniqueCount,
          sharedCount: 5 - uniqueCount,
          isFullyIndependent: uniqueCount === 5,
        };
      }
    }

    return {
      combo1Legs: finalCombo1,
      combo1Ids: finalCombo1Ids,
      combo2: c2Out,
      activePoolCount: activePool.length,
      skippedItems: skipped,
    };
  }, [data, eligiblePool, excludedIds, pinnedIds, maxPerLeague, preferFrontLoaded]);

  const effectiveCombo: ComboSlot = activeCombo === 'B' && combo2 ? 'B' : 'A';
  const selectedLegs = effectiveCombo === 'B' && combo2 ? combo2.legs : combo1Legs;
  const selectedIds = effectiveCombo === 'B' && combo2 ? combo2.ids : combo1Ids;

  const benchPool = useMemo(() => {
    const exclSet = new Set(excludedIds);
    return eligiblePool
      .filter((c) => !exclSet.has(c.id) && !selectedIds.has(c.id))
      .sort((a, b) => a.kickoff_sort_key.localeCompare(b.kickoff_sort_key) || b.quality_score - a.quality_score);
  }, [eligiblePool, excludedIds, selectedIds]);

  const analyticsA = useMemo(
    () => computeSlipAnalytics(combo1Legs, stakePerLine, applyQuarterHaircut),
    [combo1Legs, stakePerLine, applyQuarterHaircut]
  );
  const analyticsB = useMemo(
    () => (combo2 ? computeSlipAnalytics(combo2.legs, stakePerLine, applyQuarterHaircut) : null),
    [combo2, stakePerLine, applyQuarterHaircut]
  );
  const analytics = effectiveCombo === 'B' && analyticsB ? analyticsB : analyticsA;

  // Single-Match Flat-Stake Picks: select STRONGEST qualified matches per league first,
  // then display chronologically by kickoff time by default (早場 → 尾場)!
  const singlePicks = useMemo(() => {
    const exclSet = new Set(excludedIds);
    const pool = eligiblePool.filter((c) => !exclSet.has(c.id));
    const singleEvOf = (c: Parlay5Candidate) => {
      const p = Math.max(0.42, Math.min(0.76, c.calibrated_win_prob_pct / 100));
      const m = effWinMult(c.pick_odds, c.is_quarter_ball, applyQuarterHaircut);
      return p * m - 1;
    };
    const qualityRanked = [...pool].sort(
      (a, b) =>
        (b.is_trifecta ? 1 : 0) - (a.is_trifecta ? 1 : 0) ||
        singleEvOf(b) - singleEvOf(a) ||
        b.quality_score - a.quality_score ||
        a.kickoff_sort_key.localeCompare(b.kickoff_sort_key)
    );
    let picked = qualityRanked;
    if (maxPerLeague < 5) {
      const lgCnt: Record<string, number> = {};
      picked = [];
      for (const c of qualityRanked) {
        const cnt = lgCnt[c.league] || 0;
        if (cnt >= maxPerLeague) continue;
        picked.push(c);
        lgCnt[c.league] = cnt + 1;
      }
    }
    if (singleSort === 'time') {
      return [...picked].sort(
        (a, b) => a.kickoff_sort_key.localeCompare(b.kickoff_sort_key) || b.quality_score - a.quality_score
      );
    }
    return picked;
  }, [eligiblePool, excludedIds, singleSort, maxPerLeague, applyQuarterHaircut]);

  const singleAnalytics = useMemo(
    () => computeSinglePortfolioAnalytics(singlePicks, stakePerLine, applyQuarterHaircut, tieredStaking),
    [singlePicks, stakePerLine, applyQuarterHaircut, tieredStaking]
  );

  const singleLeagueOverflow = useMemo(() => {
    const exclSet = new Set(excludedIds);
    const shownIds = new Set(singlePicks.map((x) => x.id));
    return eligiblePool.filter((c) => !exclSet.has(c.id) && !shownIds.has(c.id));
  }, [eligiblePool, excludedIds, singlePicks]);

  const handleSkip = (id: number) => {
    setExcludedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    setPinnedIds((prev) => prev.filter((x) => x !== id));
  };

  const handleRestore = (id: number) => {
    setExcludedIds((prev) => prev.filter((x) => x !== id));
  };

  const handlePinBench = (id: number) => {
    setExcludedIds((prev) => prev.filter((x) => x !== id));
    setPinnedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      return [...prev, id].slice(-5);
    });
  };

  const handleResetOverrides = () => {
    setExcludedIds([]);
    setPinnedIds([]);
  };

  const handleCopySingles = async () => {
    if (singlePicks.length === 0) return;
    const lines = [
      `💎 PitchQuant 統一單場精選（共 ${singlePicks.length} 場 · ${
        tieredStaking ? `分級注碼 S=$${stakePerLine}/A=$${Math.max(10, Math.round(stakePerLine / 2))}` : `平注 $${stakePerLine}`
      } · ${data?.generated_at_hk || ''}）`,
      ...singlePicks.map((l, idx) => {
        const st = getSinglePickStake(l, stakePerLine, tieredStaking);
        const tierTxt = l.is_trifecta ? '🔥S級' : l.tier_code === 'AI_STRONG' ? '⭐A級' : 'B級';
        const afWarn = (l.is_away_fav ?? isAwayFavLine(l.pick_side, l.pick_line)) ? ' ⚠️客讓慎買' : '';
        return `${idx + 1}. ${l.match_date} ${l.kickoff_time || '待定'} | ${l.league} | ${l.home_team} vs ${l.away_team} → 買${
          l.pick_side === 'HOME' ? '主' : '客'
        } ${l.pick_team} [${l.pick_line}] @${l.pick_odds.toFixed(2)} (${tierTxt} $${st}${afWarn})`;
      }),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors on non-https contexts
    }
  };

  const handleCopySlip = async () => {
    if (selectedLegs.length === 0) return;
    const comboTitle =
      effectiveCombo === 'B' && combo2
        ? combo2.isFullyIndependent
          ? '組合 B（獨立第二飛）'
          : `組合 B（輪換 ${combo2.uniqueCount} 場）`
        : '組合 A（主推首選）';
    const lines = [
      `🎯 PitchQuant ${selectedLegs.length} 關精選・${comboTitle}（${data?.generated_at_hk || ''}）`,
      ...selectedLegs.map(
        (l, idx) =>
          `${idx + 1}. ${l.match_date} ${l.kickoff_time || '待定'} | ${l.league} | ${l.home_team} vs ${l.away_team} → 買${
            l.pick_side === 'HOME' ? '主' : '客'
          } ${l.pick_team} [${l.pick_line}] @${l.pick_odds.toFixed(2)} (${l.tier_label})`
      ),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors on non-https contexts
    }
  };

  const getRoleBadge = (idx: number, total: number, isTri: boolean) => {
    if (total < 5) return `#${idx + 1}`;
    if (idx === 0) return isTri ? '#1 早場頭號強膽' : '#1 早場風向球';
    if (idx === 4) return '#5 尾關派彩快位';
    return isTri ? `#${idx + 1} 前置強膽` : `#${idx + 1}`;
  };

  return (
    <div className="space-y-4">
      {/* Top Hero & Controls */}
      <div className="bg-gradient-to-br from-[#132236] via-[#121826] to-[#0d1320] border border-emerald-500/35 rounded-2xl p-4 space-y-3.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base sm:text-lg font-black text-slate-100 inline-flex items-center gap-2">
              <Target className="w-5 h-5 text-emerald-400" />
              {viewMode === 'single' ? '單場精選推薦（穩健平注）' : '5 關精選推薦（過關組合）'}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {viewMode === 'single'
                ? '零硬湊單場清單：只揀未開波真達標場次（三合一優先），盲測平注 82.6% 批次正利潤、最大回撤比 5 串 6 細 12 倍。'
                : '基於零偷步實測引擎：自動剔除已開波、唱反調與觀望場，強制聯賽分散，預設啟用「強膽擺頭」提高頭 4 全中派彩快機率。'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {onGoToPending && (
              <button
                type="button"
                onClick={onGoToPending}
                className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold cursor-pointer touch-manipulation"
              >
                睇全部待補錄
              </button>
            )}
            <button
              type="button"
              onClick={() => loadData(true)}
              disabled={loading}
              title="重新整理最新未開波賽事並還原所有已飛走場次"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-xs font-bold cursor-pointer touch-manipulation"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> 重新整理
            </button>
          </div>
        </div>

        {/* Primary 2-Mode Switcher: 單場精選 vs 5 關精選 */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => handleSetViewMode('single')}
            className={`block w-full text-left p-2.5 sm:p-3 rounded-xl border transition cursor-pointer touch-manipulation ${
              viewMode === 'single'
                ? 'bg-emerald-500/20 border-emerald-400/70 text-emerald-100 shadow-sm shadow-emerald-500/10'
                : 'bg-[#0a0e17] border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
            }`}
          >
            <div className="flex items-center justify-between gap-1.5">
              <span className="text-xs sm:text-sm font-black">💎 單場精選</span>
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10px] font-black num ${
                  viewMode === 'single'
                    ? 'bg-emerald-400/25 text-emerald-200'
                    : 'bg-slate-800 text-slate-400'
                }`}
              >
                {singlePicks.length} 場
              </span>
            </div>
            <div className="text-[10.5px] opacity-80 mt-0.5">
              穩健平注 · 有幾多買幾多 · 唔使硬湊 5 關
            </div>
          </button>

          <button
            type="button"
            onClick={() => handleSetViewMode('parlay5')}
            className={`block w-full text-left p-2.5 sm:p-3 rounded-xl border transition cursor-pointer touch-manipulation ${
              viewMode === 'parlay5'
                ? 'bg-amber-500/20 border-amber-400/70 text-amber-100 shadow-sm shadow-amber-500/10'
                : 'bg-[#0a0e17] border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
            }`}
          >
            <div className="flex items-center justify-between gap-1.5">
              <span className="text-xs sm:text-sm font-black">🎯 5 關精選</span>
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10px] font-black num ${
                  viewMode === 'parlay5'
                    ? 'bg-amber-400/25 text-amber-200'
                    : 'bg-slate-800 text-slate-400'
                }`}
              >
                {combo1Legs.length} 關{combo2 ? ' · 2組合' : ''}
              </span>
            </div>
            <div className="text-[10.5px] opacity-80 mt-0.5">
              5 串 6 過關組合 · 強膽擺頭派彩快
            </div>
          </button>
        </div>

        {/* Status Summary Pills */}
        {data && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] num">
            <span className="px-2 py-0.5 rounded-lg bg-[#0a0e17] border border-slate-800 text-slate-300">
              待補錄總計 {data.total_pending_in_db} 場
            </span>
            {data.started_excluded_count > 0 && (
              <span className="px-2 py-0.5 rounded-lg bg-slate-800/80 border border-slate-700 text-slate-400">
                已開波自動剔除 {data.started_excluded_count} 場
              </span>
            )}
            <span className="px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-bold">
              未開波候選 {data.upcoming_total} 場
            </span>
            <span className="px-2 py-0.5 rounded-lg bg-amber-500/15 border border-amber-400/40 text-amber-200 font-bold">
              🔥 S 級 {data.trifecta_count} 場
            </span>
            <span className="px-2 py-0.5 rounded-lg bg-purple-500/15 border border-purple-400/40 text-purple-200 font-bold">
              ⭐ A 級 {Math.max(0, data.ai_eligible_count - data.trifecta_count)} 場
            </span>
            {data.disagree_count > 0 && (
              <span className="px-2 py-0.5 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300 font-bold">
                🔴 已擋唱反調 {data.disagree_count} 場
              </span>
            )}
          </div>
        )}

        {/* Strategy Preset Switcher */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
          {[
            {
              id: 'balanced' as StrategyPreset,
              title: '✨ 統一 S+A 精選（推薦）',
              sub: '🔥 S 級（1注）＋ ⭐ A 級（半注）· 自動過濾 >2.00 · 實戰 72.4%',
              activeCls: 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200',
            },
            {
              id: 'strict_trifecta' as StrategyPreset,
              title: '🔥 只睇 S 級首選',
              sub: '原三合一鐵膽（最高勝率核心 · 實戰 78.1%）',
              activeCls: 'bg-amber-500/20 border-amber-400/60 text-amber-200',
            },
            {
              id: 'wide_agree' as StrategyPreset,
              title: '📋 寬鬆模式（波期靜用）',
              sub: '波期較靜時擴充至含新舊雙一致（依然嚴禁唱反調／觀望）',
              activeCls: 'bg-sky-500/20 border-sky-400/60 text-sky-200',
            },
          ].map((st) => {
            const active = strategy === st.id;
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => setStrategy(st.id)}
                className={`block w-full text-left p-2.5 rounded-xl border transition cursor-pointer touch-manipulation ${
                  active
                    ? st.activeCls
                    : 'bg-[#0a0e17] border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                <div className="text-xs font-black">{st.title}</div>
                <div className="text-[10px] opacity-80 mt-0.5 leading-snug">{st.sub}</div>
              </button>
            );
          })}
        </div>

        {/* Fine-Tuning Guard Bar */}
        <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
          <div className="inline-flex items-center gap-1 bg-[#0a0e17] border border-slate-800 rounded-xl p-1">
            <span className="text-[10px] text-slate-400 px-1.5 font-bold">聯賽分散</span>
            {[
              { v: 2, l: '≤2場(推)' },
              { v: 1, l: '≤1場' },
              { v: 5, l: '不限' },
            ].map((opt) => (
              <button
                key={opt.v}
                type="button"
                onClick={() => setMaxPerLeague(opt.v)}
                className={`px-2 py-1 rounded-lg text-[11px] font-bold cursor-pointer touch-manipulation ${
                  maxPerLeague === opt.v
                    ? 'bg-emerald-500/25 text-emerald-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.l}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center gap-1 bg-[#0a0e17] border border-slate-800 rounded-xl p-1">
            <span className="text-[10px] text-slate-400 px-1.5 font-bold">賠率上限</span>
            {[
              { v: 2.0, l: '≤2.00(穩)' },
              { v: 2.05, l: '≤2.05' },
              { v: 9.9, l: '不限' },
            ].map((opt) => (
              <button
                key={opt.v}
                type="button"
                onClick={() => setMaxOdds(opt.v)}
                className={`px-2 py-1 rounded-lg text-[11px] font-bold cursor-pointer touch-manipulation num ${
                  maxOdds === opt.v
                    ? 'bg-amber-500/25 text-amber-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.l}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center gap-1 bg-[#0a0e17] border border-slate-800 rounded-xl p-1">
            <span className="text-[10px] text-slate-400 px-1.5 font-bold">每注</span>
            {[20, 50, 100, 200].map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setStakePerLine(v)}
                className={`px-2 py-1 rounded-lg text-[11px] font-bold cursor-pointer touch-manipulation num ${
                  stakePerLine === v
                    ? 'bg-sky-500/25 text-sky-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                ${v}
              </button>
            ))}
          </div>

          {viewMode === 'single' ? (
            <>
              <div className="inline-flex items-center gap-1 bg-[#0a0e17] border border-slate-800 rounded-xl p-1">
                <span className="text-[10px] text-slate-400 px-1.5 font-bold">排序</span>
                {[
                  { v: 'time' as SingleSortMode, l: '⏰ 開波時間' },
                  { v: 'ev' as SingleSortMode, l: '🏆 最強優先' },
                ].map((opt) => (
                  <button
                    key={opt.v}
                    type="button"
                    onClick={() => setSingleSort(opt.v)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-bold cursor-pointer touch-manipulation ${
                      singleSort === opt.v
                        ? 'bg-emerald-500/25 text-emerald-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {opt.l}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setTieredStaking((v) => !v)}
                title="開啟：🔥 S 級落 1 注，⭐ A 級落半注；關閉：全部同注平注"
                className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold cursor-pointer touch-manipulation ${
                  tieredStaking
                    ? 'bg-fuchsia-500/20 border-fuchsia-400/55 text-fuchsia-100'
                    : 'bg-[#0a0e17] border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                ⚖️ 分級注碼 (S=1注/A=半注) {tieredStaking ? 'ON' : 'OFF'}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setPreferFrontLoaded((v) => !v)}
              title="自動揀選「最大信心強膽早開波（擺頭 1–4 關）＋ 第 5 關留時間窗」嘅 5 關組合，提高頭 4 全中直接派彩快機率"
              className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold cursor-pointer touch-manipulation ${
                preferFrontLoaded
                  ? 'bg-violet-500/20 border-violet-400/55 text-violet-200'
                  : 'bg-[#0a0e17] border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              ⚡ 強膽擺頭·派彩快優先 {preferFrontLoaded ? 'ON' : 'OFF'}
            </button>
          )}

          <button
            type="button"
            onClick={() => setExcludeAwayFav((v) => !v)}
            title="開啟後自動剔除「買客隊讓球（客 -）」場次；關閉則顯示 ⚠️ 客讓慎買 黃標提示"
            className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold cursor-pointer touch-manipulation ${
              excludeAwayFav
                ? 'bg-amber-500/25 border-amber-400/60 text-amber-100'
                : 'bg-[#0a0e17] border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            🛡️ 擋客讓球 {excludeAwayFav ? 'ON' : 'OFF'}
          </button>

          <button
            type="button"
            onClick={() => setApplyQuarterHaircut((v) => !v)}
            title="模擬馬會雙盤（如 0/-0.5、-0.5/-1）有 25% 贏半格折讓，數字更保守貼近實戰"
            className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold cursor-pointer touch-manipulation ${
              applyQuarterHaircut
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-[#0a0e17] border-slate-800 text-slate-400'
            }`}
          >
            🛡️ 保守雙盤折讓 {applyQuarterHaircut ? 'ON' : 'OFF'}
          </button>

          {(excludedIds.length > 0 || pinnedIds.length > 0) && (
            <button
              type="button"
              onClick={handleResetOverrides}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-[11px] font-bold cursor-pointer touch-manipulation"
            >
              <RotateCcw className="w-3 h-3" /> 重設已飛走/鎖定
            </button>
          )}
        </div>
      </div>

      {err && (
        <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs font-bold">
          ⚠️ {err}
        </div>
      )}

      {loading && !data && (
        <div className="py-14 text-center text-xs text-slate-400 bg-[#121826] border border-slate-800 rounded-2xl">
          正在分析所有未開波待補錄賽事並計算最佳 5 關組合...
        </div>
      )}

      {!loading && data && (viewMode === 'single' ? singlePicks.length === 0 : selectedLegs.length === 0) && (
        <div className="p-6 text-center bg-[#121826] border border-slate-800 rounded-2xl space-y-2.5">
          <div className="text-sm font-black text-slate-200">
            目前「待補錄」入面暫無符合條件嘅未開波場次
          </div>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            {data.upcoming_total === 0
              ? '所有待補錄賽事都已經開波／完場。請先去「問圖分析」上傳新一輪馬會讓球截圖（記得勾選「自動加入待補錄」）。'
              : `目前有 ${data.upcoming_total} 場未開波賽事，但喺現行嚴格條件下未有達標場次（你可以試下轉用「✅ 三合一＋新舊雙一致」或放寬賠率上限，亦可以等更多新賽事入庫）。`}
          </p>
          {onGoToAsk && (
            <button
              type="button"
              onClick={onGoToAsk}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs cursor-pointer"
            >
              <Sparkles className="w-4 h-4" /> 去「問圖分析」入新波
            </button>
          )}
        </div>
      )}

      {/* ================= VIEW MODE 1: 💎 SINGLE-MATCH FLAT-STAKE PICKS ================= */}
      {viewMode === 'single' && singlePicks.length > 0 && singleAnalytics && (
        <>
          {/* Single Portfolio Summary Bar */}
          <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/35 text-xs flex flex-wrap items-center justify-between gap-2 text-emerald-100">
            <div className="inline-flex items-center gap-1.5 font-bold">
              <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-400" />
              <span>
                共精選 {singleAnalytics.n} 場單場（🔥 S 級 {singleAnalytics.sTierCount} 場 · ⭐ A 級 {singleAnalytics.aTierCount} 場 · 分散於 {singleAnalytics.uniqueLeagues} 個聯賽）
              </span>
            </div>
            <button
              type="button"
              onClick={handleCopySingles}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/50 text-emerald-200 text-[11px] font-bold cursor-pointer touch-manipulation"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? '已複製單場明細' : `複製 ${singleAnalytics.n} 場單場清單`}
            </button>
          </div>

          {/* 4-Tile Single Flat-Stake Financial Matrix */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 num">
            <div className="bg-[#121826] border border-emerald-500/40 rounded-2xl p-3 space-y-1">
              <div className="text-[11px] font-black text-emerald-300">
                💰 {tieredStaking ? '分級總本金' : '平注總本金'}
              </div>
              <div className="text-base font-black text-slate-100">
                ${singleAnalytics.totalStake.toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-400">
                {tieredStaking
                  ? `S級 $${stakePerLine} · A級 $${Math.max(10, Math.round(stakePerLine / 2))}（均賠 @${singleAnalytics.avgOdds.toFixed(2)}）`
                  : `${singleAnalytics.n} 場 × 每注 $${stakePerLine}（均賠 @${singleAnalytics.avgOdds.toFixed(2)}）`}
              </div>
            </div>

            <div className="bg-[#121826] border border-sky-500/35 rounded-2xl p-3 space-y-1">
              <div className="text-[11px] font-black text-sky-300">📈 今晚有錢賺機率</div>
              <div className="text-base font-black text-sky-200">
                {singleAnalytics.profitProbPct.toFixed(1)}%
              </div>
              <div className="text-[11px] text-slate-300">
                中 ≥ <b className="text-emerald-300">{singleAnalytics.minHitsToProfit}/{singleAnalytics.n}</b> 場即賺錢（全輸僅 {singleAnalytics.wipeoutProbPct.toFixed(1)}%）
              </div>
            </div>

            <div className="bg-[#121826] border border-amber-500/35 rounded-2xl p-3 space-y-1">
              <div className="text-[11px] font-black text-amber-300">⚡ 預期淨利 &amp; ROI</div>
              <div
                className={`text-base font-black ${
                  singleAnalytics.evProfit >= 0 ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                {singleAnalytics.evProfit >= 0 ? '+' : ''}${Math.round(singleAnalytics.evProfit)}{' '}
                <span className="text-xs">
                  ({singleAnalytics.roiPct >= 0 ? '+' : ''}
                  {singleAnalytics.roiPct.toFixed(1)}%)
                </span>
              </div>
              <div className="text-[11px] text-slate-400">
                平均每 $100 預期{singleAnalytics.roiPct >= 0 ? '淨賺' : '淨蝕'} $
                {Math.abs(singleAnalytics.roiPct).toFixed(1)}
              </div>
            </div>

            <div className="bg-[#121826] border border-slate-700 rounded-2xl p-3 space-y-1">
              <div className="text-[11px] font-black text-slate-200">🏆 全中總回報</div>
              <div className="text-base font-black text-amber-300">
                ${Math.round(singleAnalytics.maxReturn).toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-300">
                全中淨賺 <b className="text-emerald-300">+${Math.round(singleAnalytics.maxProfit).toLocaleString()}</b>（均場勝率 {singleAnalytics.avgWrPct.toFixed(1)}%）
              </div>
            </div>
          </div>

          {singleAnalytics.overConcentratedLeagues.length > 0 && (
            <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-400/45 text-amber-100 text-[11px] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-300" />
              <span>
                聯賽集中提示：
                {singleAnalytics.overConcentratedLeagues.map((x) => `${x.league} (${x.count}場)`).join('、')}
                — 同聯賽買太多場一旦突然 A↔B 轉盤會連動，建議將上面「聯賽分散」切返 <b>≤2場</b> 或手動飛走較低分場次。
              </span>
            </div>
          )}

          {/* Optional Different-League 2x1 Side-Bet Suggestion */}
          {singleAnalytics.optional2x1 && (
            <div className="bg-[#121826] border border-violet-500/35 rounded-2xl p-3.5 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-black text-violet-200 inline-flex items-center gap-1.5">
                  <Zap className="w-4 h-4 text-violet-400" />
                  可選輕注副攻：跨聯賽最強 2 串 1（唔買都得，主注單場最穩）
                </div>
                <span className="px-2 py-0.5 rounded-lg bg-violet-500/20 border border-violet-400/40 text-violet-200 text-[11px] font-black num">
                  {singleAnalytics.optional2x1.rawMult.toFixed(2)} 倍 · 全中 {singleAnalytics.optional2x1.hitProbPct.toFixed(1)}% · EV{' '}
                  {singleAnalytics.optional2x1.roiPct >= 0 ? '+' : ''}
                  {singleAnalytics.optional2x1.roiPct.toFixed(1)}%
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-slate-200">
                {singleAnalytics.optional2x1.legs.map((lg, idx) => (
                  <React.Fragment key={lg.id}>
                    {idx === 1 && <span className="text-violet-400 font-black">×</span>}
                    <span className="px-2.5 py-1 rounded-xl bg-[#0a0e17] border border-slate-800">
                      <span className="text-slate-400 text-[10.5px] mr-1">{lg.league}</span>
                      <b>
                        {lg.pick_team} [{lg.pick_line}]
                      </b>{' '}
                      <span className="text-emerald-300 font-black num">@{lg.pick_odds.toFixed(2)}</span>
                    </span>
                  </React.Fragment>
                ))}
              </div>
            </div>
          )}

          {/* Single-Match Ranked Cards */}
          <div className="space-y-2.5">
            {singlePicks.map((m, idx) => {
              const p = Math.max(0.42, Math.min(0.76, m.calibrated_win_prob_pct / 100));
              const effM = effWinMult(m.pick_odds, m.is_quarter_ball, applyQuarterHaircut);
              const singleEvRoi = (p * effM - 1) * 100;
              const thisStake = getSinglePickStake(m, stakePerLine, tieredStaking);
              const winNet = thisStake * (m.pick_odds - 1);
              const winRet = thisStake * m.pick_odds;
              const isAwayFav = m.is_away_fav ?? isAwayFavLine(m.pick_side, m.pick_line);
              const gradeLabel = m.is_trifecta
                ? '🔥 S 級（首選・1注）'
                : m.tier_code === 'AI_STRONG'
                ? '⭐ A 級（次選・半注）'
                : '✅ B 級（寬鬆）';
              const gradeCls = m.is_trifecta
                ? 'bg-orange-500/25 text-orange-100 border-orange-400/65'
                : m.tier_code === 'AI_STRONG'
                ? 'bg-fuchsia-500/20 text-fuchsia-100 border-fuchsia-400/55'
                : 'bg-sky-500/15 text-sky-200 border-sky-400/40';
              const hcHint = getHandicapHint(m.pick_line);

              return (
                <div
                  key={m.id}
                  className={`bg-[#121826] border rounded-2xl p-3.5 transition ${
                    m.is_trifecta
                      ? 'border-orange-400/55'
                      : 'border-slate-800 hover:border-emerald-500/40'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/80">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="px-2 py-0.5 rounded-lg font-black border bg-emerald-500/20 border-emerald-400/50 text-emerald-200 num">
                        #{idx + 1}
                      </span>
                      <span className={`px-2 py-0.5 rounded-lg font-black border ${gradeCls}`}>
                        {gradeLabel}
                      </span>
                      {isAwayFav && (
                        <span
                          title="歷史千場大樣本顯示買客隊讓球（客 -）勝率偏低，可考慮飛走或落細注"
                          className="px-1.5 py-0.5 rounded-lg font-black text-[10px] border bg-amber-500/20 text-amber-200 border-amber-400/55"
                        >
                          ⚠️ 客讓慎買
                        </span>
                      )}
                      <span className="font-bold text-slate-300">{m.league}</span>
                      {m.cycle_code && (
                        <span
                          className={`px-1.5 py-0.5 rounded font-black text-[10px] ${
                            m.cycle_code === 'A'
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-purple-500/20 text-purple-300'
                          }`}
                        >
                          {m.cycle_code}盤{m.league_streak >= 2 ? ` 連${m.league_streak}` : ''}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 text-slate-400 num">
                        <Clock className="w-3 h-3" />
                        {m.match_date} {m.kickoff_time || '時間待定'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleSkip(m.id)}
                      title="暫時飛走呢場（重新整理後會出現返）"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#0a0e17] hover:bg-rose-500/20 border border-slate-800 hover:border-rose-500/40 text-slate-400 hover:text-rose-300 text-[11px] font-bold cursor-pointer touch-manipulation"
                    >
                      <X className="w-3 h-3" /> 飛走
                    </button>
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm sm:text-base font-black text-slate-100">
                      <span className={m.pick_side === 'HOME' ? 'text-emerald-300' : 'text-slate-200'}>
                        {m.home_team}
                      </span>
                      <span className="text-slate-500 text-xs mx-1.5">vs</span>
                      <span className={m.pick_side === 'AWAY' ? 'text-emerald-300' : 'text-slate-200'}>
                        {m.away_team}
                      </span>
                    </div>

                    <span className="px-3 py-1 rounded-xl bg-emerald-500 text-slate-950 text-xs sm:text-sm font-black num">
                      買{m.pick_side === 'HOME' ? '主' : '客'} {m.pick_team} [{m.pick_line}] @{m.pick_odds.toFixed(2)}
                    </span>
                  </div>

                  {/* Single-Bet Dollar Payout & EV Strip */}
                  <div className="mt-2.5 px-3 py-2 rounded-xl bg-[#0a0e17] border border-slate-800/90 flex flex-wrap items-center justify-between gap-2 text-[11.5px] num">
                    <div className="flex flex-wrap items-center gap-2 text-slate-300">
                      <span>
                        建議落 <b className="text-slate-100">${thisStake}</b>
                        {tieredStaking && (
                          <span className="text-[10px] text-slate-400 ml-1">
                            ({m.is_trifecta ? '1注' : '半注'})
                          </span>
                        )}{' '}
                        → 贏全淨賺 <b className="text-emerald-300">+${winNet.toFixed(0)}</b>（拎返 ${winRet.toFixed(0)}）
                      </span>
                      {hcHint && (
                        <>
                          <span className="text-slate-700">·</span>
                          <span className="text-sky-300/90 text-[11px]">{hcHint}</span>
                        </>
                      )}
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[11px] font-black border ${
                        singleEvRoi >= 10
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                          : singleEvRoi >= 0
                          ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                          : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                      }`}
                    >
                      單場 EV {singleEvRoi >= 0 ? '+' : ''}
                      {singleEvRoi.toFixed(1)}%
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-2 text-[10.5px] text-slate-500 num">
                    <span>
                      底層參考：AI {m.ai_rec === 'HOME' ? '主' : m.ai_rec === 'AWAY' ? '客' : '觀望'} {m.ai_prob_pct.toFixed(1)}%
                    </span>
                    <span>·</span>
                    <span>
                      新 {m.new_rec === 'HOME' ? '主' : m.new_rec === 'AWAY' ? '客' : '觀望'} {m.new_prob_pct.toFixed(1)}%
                    </span>
                    <span>·</span>
                    <span>
                      舊 {m.old_rec === 'HOME' ? '主' : m.old_rec === 'AWAY' ? '客' : '觀望'} {m.old_prob_pct.toFixed(1)}%
                    </span>
                    <span>·</span>
                    <span className="text-emerald-400/90 font-bold">
                      校準勝率 {m.calibrated_win_prob_pct.toFixed(0)}%
                    </span>
                    {m.just_switched && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold">
                        ⚠️ 剛轉盤
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {singleLeagueOverflow.length > 0 && (
            <div className="bg-[#121826] border border-slate-800 rounded-2xl p-3.5 text-xs text-slate-400 flex flex-wrap items-center justify-between gap-2">
              <span>
                另有 <b className="text-slate-200">{singleLeagueOverflow.length} 場</b> 同聯賽達標賽事因「聯賽分散 ≤{maxPerLeague} 場」暫時隱藏（防同聯賽連動風險）。
              </span>
              <button
                type="button"
                onClick={() => setMaxPerLeague(5)}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-bold cursor-pointer touch-manipulation"
              >
                顯示全部達標單場
              </button>
            </div>
          )}
        </>
      )}

      {/* ================= VIEW MODE 2: 🎯 5-LEG PARLAY COMBINATIONS ================= */}
      {/* Combo A / Combo B Switcher (shown whenever Combo A has 5 legs) */}
      {viewMode === 'parlay5' && combo1Legs.length === 5 && analyticsA && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setActiveCombo('A')}
            className={`block w-full text-left rounded-2xl p-3 border transition cursor-pointer touch-manipulation ${
              effectiveCombo === 'A'
                ? 'bg-gradient-to-r from-emerald-500/20 via-[#121826] to-[#121826] border-emerald-400/65 shadow-sm shadow-emerald-500/10'
                : 'bg-[#121826] border-slate-800 hover:border-slate-700'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-black text-emerald-300">🏆 組合 A · 主推 5 關</span>
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/35 text-[10px] font-black text-emerald-200 num">
                {analyticsA.uniqueLeagues} 聯賽 · 最高分
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-300 num">
              {analyticsA.p5x6 && (
                <>
                  <span>
                    5串6 收錢 <b className="text-emerald-300">{analyticsA.p5x6.hitProbPct.toFixed(1)}%</b>
                  </span>
                  <span className="text-slate-600">·</span>
                  <span>
                    EV{' '}
                    <b className={analyticsA.p5x6.roiPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                      {analyticsA.p5x6.roiPct >= 0 ? '+' : ''}
                      {analyticsA.p5x6.roiPct.toFixed(1)}%
                    </b>
                  </span>
                  <span className="text-slate-600">·</span>
                </>
              )}
              <span>
                均場 <b className="text-slate-100">{analyticsA.avgSingleWr.toFixed(1)}%</b>
              </span>
              {analyticsA.cashoutLadder && (
                <>
                  <span className="text-slate-600">·</span>
                  <span>
                    頭4全中 <b className="text-violet-300">{analyticsA.cashoutLadder.probFirst4WinPct.toFixed(1)}%</b>
                  </span>
                </>
              )}
            </div>
          </button>

          {combo2 && analyticsB ? (
            <button
              type="button"
              onClick={() => setActiveCombo('B')}
              className={`block w-full text-left rounded-2xl p-3 border transition cursor-pointer touch-manipulation ${
                effectiveCombo === 'B'
                  ? 'bg-gradient-to-r from-sky-500/20 via-[#121826] to-[#121826] border-sky-400/65 shadow-sm shadow-sky-500/10'
                  : 'bg-[#121826] border-slate-800 hover:border-sky-500/40'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black text-sky-300">🎯 組合 B · 第二組合</span>
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-black num border ${
                    combo2.isFullyIndependent
                      ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                      : 'bg-violet-500/20 border-violet-400/50 text-violet-200'
                  }`}
                >
                  {combo2.isFullyIndependent
                    ? '完全獨立 5 場'
                    : `換入 ${combo2.uniqueCount} 場 · 共用 ${combo2.sharedCount} 膽`}
                </span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-300 num">
                {analyticsB.p5x6 && (
                  <>
                    <span>
                      5串6 收錢 <b className="text-sky-300">{analyticsB.p5x6.hitProbPct.toFixed(1)}%</b>
                    </span>
                    <span className="text-slate-600">·</span>
                    <span>
                      EV{' '}
                      <b className={analyticsB.p5x6.roiPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                        {analyticsB.p5x6.roiPct >= 0 ? '+' : ''}
                        {analyticsB.p5x6.roiPct.toFixed(1)}%
                      </b>
                    </span>
                    <span className="text-slate-600">·</span>
                  </>
                )}
                <span>
                  均場 <b className="text-slate-100">{analyticsB.avgSingleWr.toFixed(1)}%</b>
                </span>
                {analyticsB.cashoutLadder && (
                  <>
                    <span className="text-slate-600">·</span>
                    <span>
                      頭4全中 <b className="text-violet-300">{analyticsB.cashoutLadder.probFirst4WinPct.toFixed(1)}%</b>
                    </span>
                  </>
                )}
              </div>
            </button>
          ) : (
            <div className="rounded-2xl p-3 border border-slate-800/80 bg-[#0d1320]/70 flex flex-col justify-center">
              <div className="text-xs font-bold text-slate-400">🎯 組合 B · 暫未有第二組合</div>
              <div className="text-[11px] text-slate-500 mt-1">
                目前合資格場次得 {activePoolCount} 場（需 ≥6 場達標且符合聯賽分散先會自動生成第二組合，唔會夾硬塞弱場）。
              </div>
            </div>
          )}
        </div>
      )}

      {/* Anti-Force-Fit Guard Banner (< 5 legs) OR Ready Banner (== 5 legs) */}
      {viewMode === 'parlay5' && selectedLegs.length > 0 && analytics && (
        <>
          {selectedLegs.length < 5 ? (
            <div className="p-3.5 rounded-2xl bg-amber-500/15 border border-amber-400/50 text-amber-100 text-xs space-y-1">
              <div className="font-black inline-flex items-center gap-1.5 text-amber-200">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                防硬湊保護：目前達標未開波賽事只得 {selectedLegs.length} 場（唔夠 5 關）
              </div>
              <p className="text-[11px] text-amber-100/90 leading-relaxed">
                實測證明硬塞「唱反調」或「單邊觀望」湊夠 5 串 6 會直接由正盈利跌落負收益（-40% ROI）。建議直接買下面呢{' '}
                <b>{selectedLegs.length} 場</b>嘅{' '}
                <b>
                  {selectedLegs.length === 4
                    ? '4 串 5 / 平注'
                    : selectedLegs.length === 3
                    ? '3 串 4 / 平注'
                    : selectedLegs.length === 2
                    ? '2 串 1 / 平注'
                    : '單場平注'}
                </b>
                ，或者去「問圖分析」再入多批新截圖補齊達標場！
              </p>
            </div>
          ) : (
            <div
              className={`p-3 rounded-2xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
                effectiveCombo === 'B'
                  ? 'bg-sky-500/10 border-sky-500/40 text-sky-100'
                  : 'bg-emerald-500/10 border-emerald-500/35 text-emerald-100'
              }`}
            >
              <div className="inline-flex items-center gap-1.5 font-bold">
                <ShieldCheck
                  className={`w-4 h-4 shrink-0 ${effectiveCombo === 'B' ? 'text-sky-400' : 'text-emerald-400'}`}
                />
                <span>
                  {effectiveCombo === 'B' && combo2
                    ? combo2.isFullyIndependent
                      ? `組合 B（完全獨立 5 場，與組合 A 零重複 · 分散於 ${analytics.uniqueLeagues} 個聯賽）`
                      : `組合 B（換入 ${combo2.uniqueCount} 場新波 ＋ 共用 ${combo2.sharedCount} 場核心鐵膽 · 分散於 ${analytics.uniqueLeagues} 個聯賽）`
                    : `組合 A 主推 5 關（分散於 ${analytics.uniqueLeagues} 個聯賽 · 單聯賽最多 ${analytics.maxSameLg} 場 · 零唱反調 · 零觀望）`}
                </span>
              </div>
              <button
                type="button"
                onClick={handleCopySlip}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-bold cursor-pointer touch-manipulation ${
                  effectiveCombo === 'B'
                    ? 'bg-sky-500/20 hover:bg-sky-500/30 border-sky-400/50 text-sky-200'
                    : 'bg-emerald-500/20 hover:bg-emerald-500/30 border-emerald-400/50 text-emerald-200'
                }`}
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? '已複製 5 關明細' : `複製組合 ${effectiveCombo} 飛單`}
              </button>
            </div>
          )}

          {/* Live Expected Profit & Payout Matrix */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 num">
            {analytics.p5x6 && (
              <div className="bg-[#121826] border border-emerald-500/40 rounded-2xl p-3 space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-black text-emerald-300">{analytics.p5x6.label}</span>
                  <span className="text-slate-400">本 ${analytics.p5x6.totalStake}</span>
                </div>
                <div className="text-base font-black text-slate-100">
                  收錢機率 <span className="text-emerald-300">{analytics.p5x6.hitProbPct.toFixed(1)}%</span>
                </div>
                <div className="text-[11px] text-slate-300">
                  錯 1 關收 <span className="text-emerald-200 font-bold">${Math.round(analytics.p5x6.minMiss1Pay)}–${Math.round(analytics.p5x6.maxMiss1Pay)}</span>
                </div>
                <div className="text-[11px] text-slate-400">
                  全中收 <span className="text-amber-300 font-bold">${Math.round(analytics.p5x6.allHitPay).toLocaleString()}</span>
                </div>
                <div
                  className={`text-[11px] font-black pt-1 border-t border-slate-800 ${
                    analytics.p5x6.evProfit >= 0 ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  預期淨利 {analytics.p5x6.evProfit >= 0 ? '+' : ''}${Math.round(analytics.p5x6.evProfit)} (EV{' '}
                  {analytics.p5x6.roiPct >= 0 ? '+' : ''}
                  {analytics.p5x6.roiPct.toFixed(1)}%)
                </div>
              </div>
            )}

            {analytics.p5x16 && (
              <div className="bg-[#121826] border border-amber-500/35 rounded-2xl p-3 space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-black text-amber-300">5 串 16（容許錯 2 關）</span>
                  <span className="text-slate-400">本 ${analytics.p5x16.totalStake}</span>
                </div>
                <div className="text-base font-black text-slate-100">
                  中 ≥3 關 <span className="text-amber-300">{analytics.p5x16.hitProbPct.toFixed(1)}%</span>
                </div>
                <div className="text-[11px] text-slate-300">
                  20 飛正利潤機率實測 <span className="text-amber-200 font-bold">89–95%</span>
                </div>
                <div className="text-[11px] text-slate-400">
                  全中收 <span className="text-amber-300 font-bold">${Math.round(analytics.p5x16.allHitPay).toLocaleString()}</span>
                </div>
                <div
                  className={`text-[11px] font-black pt-1 border-t border-slate-800 ${
                    analytics.p5x16.evProfit >= 0 ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  預期淨利 {analytics.p5x16.evProfit >= 0 ? '+' : ''}${Math.round(analytics.p5x16.evProfit)} (EV{' '}
                  {analytics.p5x16.roiPct >= 0 ? '+' : ''}
                  {analytics.p5x16.roiPct.toFixed(1)}%)
                </div>
              </div>
            )}

            <div className="bg-[#121826] border border-sky-500/35 rounded-2xl p-3 space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-black text-sky-300">{analytics.allInLabel}（刀仔鋸大樹）</span>
                <span className="text-slate-400">本 ${stakePerLine}</span>
              </div>
              <div className="text-base font-black text-slate-100">
                全中機率 <span className="text-sky-300">{analytics.pAll.toFixed(1)}%</span>
              </div>
              <div className="text-[11px] text-slate-300">
                全中派彩 <span className="text-sky-200 font-bold">${Math.round(analytics.allInMaxPay).toLocaleString()}</span>
              </div>
              <div className="text-[11px] text-slate-400">
                實戰建議配合頭 4 全中派彩快
              </div>
              <div
                className={`text-[11px] font-black pt-1 border-t border-slate-800 ${
                  analytics.allInEvProfit >= 0 ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                預期淨利 {analytics.allInEvProfit >= 0 ? '+' : ''}${Math.round(analytics.allInEvProfit)} (EV{' '}
                {analytics.allInRoi >= 0 ? '+' : ''}
                {analytics.allInRoi.toFixed(1)}%)
              </div>
            </div>

            <div className="bg-[#121826] border border-slate-700 rounded-2xl p-3 space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-black text-slate-200">單場平注（{analytics.n} 場）</span>
                <span className="text-slate-400">本 ${analytics.singleStake}</span>
              </div>
              <div className="text-base font-black text-slate-100">
                均場校準 <span className="text-emerald-300">{analytics.avgSingleWr.toFixed(1)}%</span>
              </div>
              <div className="text-[11px] text-slate-300">
                最穩回撤控制（20 飛 99% 正利）
              </div>
              <div className="text-[11px] text-slate-400">
                可做主注＋5 串 6 做副攻
              </div>
              <div
                className={`text-[11px] font-black pt-1 border-t border-slate-800 ${
                  analytics.singleEvProfit >= 0 ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                預期淨利 {analytics.singleEvProfit >= 0 ? '+' : ''}${Math.round(analytics.singleEvProfit)} (EV{' '}
                {analytics.singleRoi >= 0 ? '+' : ''}
                {analytics.singleRoi.toFixed(1)}%)
              </div>
            </div>
          </div>

          {/* Cash-Out Ladder Card (only for full 5-leg slip) */}
          {analytics.cashoutLadder && (
            <div className="bg-[#121826] border border-violet-500/35 rounded-2xl p-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-black text-violet-200 inline-flex items-center gap-1.5">
                  <Zap className="w-4 h-4 text-violet-400" />
                  派彩快時間階梯（強膽擺頭 Cash-Out 策略）
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300 num">
                  <span>
                    頭 3 全中：<b className="text-sky-300">{analytics.cashoutLadder.probFirst3WinPct.toFixed(1)}%</b>
                  </span>
                  <span>·</span>
                  <span>
                    頭 4 全中：<b className="text-violet-300">{analytics.cashoutLadder.probFirst4WinPct.toFixed(1)}%</b>
                  </span>
                </div>
              </div>
              <div
                className={`text-[11px] font-bold px-2.5 py-1.5 rounded-xl border ${
                  analytics.cashoutLadder.frontLoadedOptimal
                    ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                    : 'bg-amber-500/10 border-amber-500/35 text-amber-200'
                }`}
              >
                {analytics.cashoutLadder.frontLoadedLabel}
              </div>
              <div className="text-xs text-slate-200 font-bold">{analytics.cashoutLadder.label}</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                <div className="bg-[#0a0e17] border border-emerald-500/30 rounded-xl p-2.5">
                  <div className="text-emerald-300 font-black">✅ 頭 4 關全中（4W-0L）鎖利建議</div>
                  <div className="text-slate-300 mt-1 num">
                    5 串 6 第 5 關前預計派彩快：<b className="text-emerald-200">${Math.round(analytics.cashoutLadder.est5x6Co4wPay).toLocaleString()}</b>（本 ${stakePerLine * 6}）
                  </div>
                  <div className="text-slate-400 mt-0.5 num">
                    5 串 1 預計派彩快：<b className="text-sky-200">${Math.round(analytics.cashoutLadder.est5x1Co4wPay).toLocaleString()}</b>（本 ${stakePerLine} · 按馬會 88% 折算）
                  </div>
                </div>
                <div className="bg-[#0a0e17] border border-amber-500/30 rounded-xl p-2.5">
                  <div className="text-amber-300 font-black">⚠️ 3 勝 1 負（3W-1L）紀律提醒</div>
                  <div className="text-slate-300 mt-1 leading-relaxed">
                    實測 2,000 次模擬顯示：因為你第 5 關係 <b className="text-amber-200">{selectedLegs[4].calibrated_win_prob_pct.toFixed(0)}% 優勢場</b>，3 勝 1 負時交 12% 抽水派彩快止損會令總 ROI 跌超過一半；<b>頭 4 全中先派彩快鎖利，3 勝 1 負寧願博到底</b>！
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Recommended Legs List (Chronological Early -> Late!) */}
          <div className="bg-[#121826] border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-black text-slate-100 inline-flex items-center gap-1.5">
                <Flame className={`w-4 h-4 ${effectiveCombo === 'B' ? 'text-sky-400' : 'text-amber-400'}`} />
                {combo1Legs.length === 5 ? `組合 ${effectiveCombo} · ` : ''}系統精選 {selectedLegs.length} 關（已按開波時間 由早 → 晚 排列）
              </h3>
              <span className="text-[11px] text-slate-400">
                唔鍾意邊場直接撳「✕ 飛走」，即刻補位；重新整理／撳「重新整理」會出現返！
              </span>
            </div>

            <div className="space-y-2.5">
              {selectedLegs.map((m, idx) => {
                const isPinned = pinnedIds.includes(m.id);
                const isSharedWithA = effectiveCombo === 'B' && combo1Ids.has(m.id);
                const isUniqueToB = effectiveCombo === 'B' && !combo1Ids.has(m.id);
                return (
                  <div
                    key={m.id}
                    className={`rounded-xl p-3 border transition ${
                      m.is_trifecta
                        ? 'bg-gradient-to-r from-amber-500/10 via-[#0a0e17] to-[#0a0e17] border-amber-400/45'
                        : 'bg-[#0a0e17] border-slate-800'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span
                          className={`px-2 py-0.5 rounded-md font-black ${
                            idx === 0
                              ? 'bg-sky-500/20 text-sky-200 border border-sky-400/40'
                              : idx === 4
                              ? 'bg-violet-500/20 text-violet-200 border border-violet-400/40'
                              : 'bg-slate-800 text-slate-300 border border-slate-700'
                          }`}
                        >
                          {getRoleBadge(idx, selectedLegs.length, m.is_trifecta)}
                        </span>
                        <span className="text-slate-300 font-bold">{m.league}</span>
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-200 num font-bold">
                          <Clock className="w-3 h-3 text-emerald-400" />
                          {m.match_date} {m.kickoff_time || '待補時間'}
                        </span>
                        {m.cycle_code && (
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-black border ${
                              m.cycle_code === 'A'
                                ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                                : 'bg-violet-500/15 text-violet-300 border-violet-500/40'
                            }`}
                          >
                            {m.cycle_code}盤{m.league_streak >= 2 ? ` · 連${m.league_streak}` : ''}
                          </span>
                        )}
                        {isUniqueToB && (
                          <span className="px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-400/45 text-sky-200 text-[10px] font-black">
                            🆕 第二組獨有
                          </span>
                        )}
                        {isSharedWithA && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-400/40 text-amber-200 text-[10px] font-bold">
                            🔗 共用鐵膽
                          </span>
                        )}
                        {isPinned && (
                          <span className="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 text-[10px] font-bold">
                            📌 手動鎖定
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => handleSkip(m.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 text-[11px] font-black cursor-pointer touch-manipulation"
                      >
                        <X className="w-3.5 h-3.5" /> 飛走此場
                      </button>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="text-sm sm:text-base font-black text-slate-100">
                        <span className={m.pick_side === 'HOME' ? 'text-emerald-300' : 'text-slate-200'}>
                          {m.home_team}
                        </span>
                        <span className="text-slate-500 text-xs mx-1.5">vs</span>
                        <span className={m.pick_side === 'AWAY' ? 'text-emerald-300' : 'text-slate-200'}>
                          {m.away_team}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded-lg text-[11px] font-black border ${
                            m.is_trifecta
                              ? 'bg-orange-500/25 text-orange-100 border-orange-400/60'
                              : m.tier_code === 'AI_STRONG'
                              ? 'bg-fuchsia-500/20 text-fuchsia-100 border-fuchsia-400/55'
                              : 'bg-emerald-500/15 text-emerald-200 border-emerald-400/40'
                          }`}
                        >
                          {m.is_trifecta ? '🔥 S 級（1注）' : m.tier_code === 'AI_STRONG' ? '⭐ A 級（半注）' : '✅ B 級'}
                        </span>
                        {(m.is_away_fav ?? isAwayFavLine(m.pick_side, m.pick_line)) && (
                          <span className="px-1.5 py-0.5 rounded-lg text-[10px] font-black border bg-amber-500/20 text-amber-200 border-amber-400/55">
                            ⚠️ 客讓慎買
                          </span>
                        )}
                        <span className="px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 text-xs font-black num">
                          買{m.pick_side === 'HOME' ? '主' : '客'} [{m.pick_line}] @{m.pick_odds.toFixed(2)}
                        </span>
                      </div>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[10.5px] text-slate-500 num">
                      <span>
                        底層參考：AI {m.ai_rec === 'HOME' ? '主' : m.ai_rec === 'AWAY' ? '客' : '觀望'} {m.ai_prob_pct.toFixed(1)}%
                      </span>
                      <span>·</span>
                      <span>
                        新 {m.new_rec === 'HOME' ? '主' : m.new_rec === 'AWAY' ? '客' : '觀望'} {m.new_prob_pct.toFixed(1)}%
                      </span>
                      <span>·</span>
                      <span>
                        舊 {m.old_rec === 'HOME' ? '主' : m.old_rec === 'AWAY' ? '客' : '觀望'} {m.old_prob_pct.toFixed(1)}%
                      </span>
                      <span>·</span>
                      <span className="text-emerald-400/90 font-bold">
                        實戰校準 {m.calibrated_win_prob_pct.toFixed(0)}%
                      </span>
                      {m.is_quarter_ball && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">
                          雙盤
                        </span>
                      )}
                      {m.just_switched && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold">
                          ⚠️ 剛轉盤
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            {combo2 && (
              <div className="pt-1 flex justify-end">
                <button
                  type="button"
                  onClick={() => setActiveCombo(effectiveCombo === 'A' ? 'B' : 'A')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/45 text-sky-200 text-xs font-black cursor-pointer touch-manipulation"
                >
                  {effectiveCombo === 'A'
                    ? `🎯 切換睇埋「組合 B（${combo2.isFullyIndependent ? '獨立 5 場' : `輪換 ${combo2.uniqueCount} 場`}）」→`
                    : '← 返去睇「組合 A（主推首選）」'}
                </button>
              </div>
            )}
          </div>
        </>
      )}

      {/* Runner-Up Bench (Click to swap/pin into slip!) */}
      {viewMode === 'parlay5' && benchPool.length > 0 && (
        <div className="bg-[#121826] border border-slate-800 rounded-2xl p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-black text-slate-200">
              📋 達標後備席（{benchPool.length} 場 · 撳「補入」即刻手動鎖定入組合 A）
            </h3>
          </div>
          <div className="space-y-1.5">
            {benchPool.map((b) => {
              const inOtherCombo =
                effectiveCombo === 'A' ? Boolean(combo2?.ids.has(b.id)) : combo1Ids.has(b.id);
              return (
              <div
                key={b.id}
                className="bg-[#0a0e17] border border-slate-800/90 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-1.5">
                    <span>{b.league}</span>
                    <span className="num">
                      · {b.match_date} {b.kickoff_time || ''}
                    </span>
                    <span className="text-amber-300 font-bold">
                      {b.is_trifecta ? '🔥 S 級' : b.tier_code === 'AI_STRONG' ? '⭐ A 級' : '✅ B 級'}
                    </span>
                    {(b.is_away_fav ?? isAwayFavLine(b.pick_side, b.pick_line)) && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/50 text-amber-200 text-[10px] font-bold">
                        ⚠️ 客讓慎買
                      </span>
                    )}
                    {inOtherCombo && (
                      <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-400/35 text-sky-300 text-[10px] font-bold">
                        已入組合 {effectiveCombo === 'A' ? 'B' : 'A'}
                      </span>
                    )}
                  </div>
                  <div className="font-bold text-slate-200 mt-0.5">
                    {b.home_team} vs {b.away_team}
                    <span className="ml-2 text-emerald-300 num">
                      買{b.pick_side === 'HOME' ? '主' : '客'} [{b.pick_line}] @{b.pick_odds.toFixed(2)}
                    </span>
                    <span className="ml-2 text-[11px] text-purple-300 num">AI {b.ai_prob_pct.toFixed(1)}%</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    handlePinBench(b.id);
                    setActiveCombo('A');
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-[11px] font-bold cursor-pointer touch-manipulation"
                >
                  <Plus className="w-3.5 h-3.5" /> 補入飛單
                </button>
              </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Skipped ("已飛走") Restore Bar */}
      {skippedItems.length > 0 && (
        <div className="bg-[#121826] border border-rose-500/30 rounded-2xl p-3.5 space-y-2">
          <div className="text-xs font-bold text-rose-200">
            已飛走場次（{skippedItems.length} 場 · 按下面逐場還原，或重新整理頁面即刻全部出現返）
          </div>
          <div className="flex flex-wrap gap-1.5">
            {skippedItems.map((sk) => (
              <button
                key={sk.id}
                type="button"
                onClick={() => handleRestore(sk.id)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0a0e17] border border-slate-700 hover:border-emerald-400/50 text-slate-300 hover:text-emerald-200 text-[11px] font-bold cursor-pointer touch-manipulation"
              >
                <RotateCcw className="w-3 h-3" /> {sk.home_team} vs {sk.away_team}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Transparent Filtered-Out Section (Why other pending upcoming matches were NOT picked!) */}
      {rejectedPool.length > 0 && (
        <div className="bg-[#121826] border border-slate-800 rounded-2xl p-3.5 space-y-2">
          <button
            type="button"
            onClick={() => setShowFilteredOut((v) => !v)}
            className="block w-full text-left text-xs font-bold text-slate-400 hover:text-slate-200 cursor-pointer touch-manipulation"
          >
            {showFilteredOut ? '▾' : '▸'} 🚫 系統已自動剔除 {rejectedPool.length} 場未達標未開波賽事（按此查看剔除原因：唱反調／觀望／超高水）
          </button>
          {showFilteredOut && (
            <div className="space-y-1.5 pt-1">
              {rejectedPool.map(({ item, reason }) => (
                <div
                  key={item.id}
                  className="bg-[#0a0e17] border border-slate-800/80 rounded-xl px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <span className="text-slate-400">
                      {item.league} · <span className="num">{item.match_date} {item.kickoff_time || ''}</span>
                    </span>
                    <div className="font-bold text-slate-300 mt-0.5">
                      {item.home_team} vs {item.away_team}{' '}
                      <span className="num text-slate-400">
                        [{item.home_line}]@{item.home_odds.toFixed(2)} / @{item.away_odds.toFixed(2)}
                      </span>
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded-md bg-rose-500/10 border border-rose-500/30 text-rose-300 text-[10px] font-bold">
                    {reason}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
