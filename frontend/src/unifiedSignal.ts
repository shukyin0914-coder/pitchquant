export type UnifiedTier = 'S' | 'A' | 'PASS';
export type SignalSide = 'HOME' | 'AWAY' | 'NEUTRAL';

export const UNIFIED_MAX_ODDS = 2.0;

export function isAwayFavLine(side: SignalSide | string | null | undefined, awayLine?: string | null): boolean {
  return String(side || '').toUpperCase() === 'AWAY' && String(awayLine || '').includes('-');
}

export interface UnifiedSignalInput {
  aiSide?: SignalSide | string | null;
  aiProb?: number | null;
  isTrifecta?: boolean | null;
  homeOdds: number;
  awayOdds: number;
  homeLine?: string | null;
  awayLine?: string | null;
  maxOdds?: number;
  excludeAwayFav?: boolean;
}

export interface UnifiedSignal {
  tier: UnifiedTier;
  rawTierBeforeFilter: UnifiedTier;
  side: SignalSide;
  rawSideBeforeFilter: SignalSide;
  odds: number | null;
  line: string | null;
  prob: number;
  stakeHint: '1 注' | '半注' | '唔買';
  shortBadge: string;
  fullBadge: string;
  isHighOddsFiltered: boolean;
  isAwayFavWarn: boolean;
  isAwayFavFiltered: boolean;
  filterReason: string | null;
}

/**
 * PitchQuant 統一訊號核心規則（零改動底層 1.0 預測演算法）：
 *  - 🔥 S 級（首選・1注）：原三合一鐵膽（新＋舊＋AI一致）且賠率 ≤ 2.00
 *  - ⭐ A 級（次選・半注）：原純 AI 自學習達標（≥60%）且賠率 ≤ 2.00
 *  - ⏸️ 觀望（唔買）：AI 未達標、唱反調、或賠率 > 2.00（自動過濾高水黑洞）
 *  - ⚠️ 客讓慎買：當 S / A 級買客且客隊讓球（含 '-'）時顯示黃標提醒（可選擋走）
 */
export function computeUnifiedSignal(input: UnifiedSignalInput): UnifiedSignal {
  const maxOdds = input.maxOdds ?? UNIFIED_MAX_ODDS;
  const rawSideStr = String(input.aiSide || 'NEUTRAL').toUpperCase();
  const rawSide: SignalSide =
    rawSideStr === 'HOME' || rawSideStr === 'AWAY' ? rawSideStr : 'NEUTRAL';
  const prob = Number.isFinite(Number(input.aiProb)) ? Number(input.aiProb) : 50;
  const isTri = Boolean(input.isTrifecta) && rawSide !== 'NEUTRAL';

  const rawTier: UnifiedTier = isTri ? 'S' : rawSide !== 'NEUTRAL' ? 'A' : 'PASS';
  const rawOdds =
    rawSide === 'HOME'
      ? Number(input.homeOdds)
      : rawSide === 'AWAY'
      ? Number(input.awayOdds)
      : null;
  const rawLine =
    rawSide === 'HOME'
      ? String(input.homeLine || '')
      : rawSide === 'AWAY'
      ? String(input.awayLine || '')
      : null;

  const isHighOddsFiltered =
    rawTier !== 'PASS' && rawOdds !== null && Number.isFinite(rawOdds) && rawOdds > maxOdds + 1e-6;
  const isAwayFavWarn = rawTier !== 'PASS' && isAwayFavLine(rawSide, input.awayLine);
  const isAwayFavFiltered = Boolean(input.excludeAwayFav) && isAwayFavWarn && !isHighOddsFiltered;

  let tier: UnifiedTier = rawTier;
  let side: SignalSide = rawSide;
  let filterReason: string | null = null;

  if (isHighOddsFiltered) {
    tier = 'PASS';
    side = 'NEUTRAL';
    filterReason = `高水 @${rawOdds!.toFixed(2)} > ${maxOdds.toFixed(2)} 自動觀望（原 ${rawTier} 級）`;
  } else if (isAwayFavFiltered) {
    tier = 'PASS';
    side = 'NEUTRAL';
    filterReason = `已啟用擋客讓球（客 [${rawLine}]）`;
  }

  const stakeHint: UnifiedSignal['stakeHint'] =
    tier === 'S' ? '1 注' : tier === 'A' ? '半注' : '唔買';
  const shortBadge =
    tier === 'S'
      ? '🔥 S 級'
      : tier === 'A'
      ? '⭐ A 級'
      : isHighOddsFiltered
      ? '⏸️ 觀望（高水）'
      : isAwayFavFiltered
      ? '⏸️ 觀望（已擋客讓）'
      : '⏸️ 觀望';
  const fullBadge =
    tier === 'S'
      ? '🔥 S 級（首選・1注）'
      : tier === 'A'
      ? '⭐ A 級（次選・半注）'
      : isHighOddsFiltered
      ? `⏸️ 觀望（高水 >${maxOdds.toFixed(2)}）`
      : isAwayFavFiltered
      ? '⏸️ 觀望（已擋客讓）'
      : '⏸️ 觀望（唔買）';

  return {
    tier,
    rawTierBeforeFilter: rawTier,
    side,
    rawSideBeforeFilter: rawSide,
    odds: rawOdds,
    line: rawLine,
    prob,
    stakeHint,
    shortBadge,
    fullBadge,
    isHighOddsFiltered,
    isAwayFavWarn: tier !== 'PASS' && isAwayFavWarn,
    isAwayFavFiltered,
    filterReason,
  };
}

export function unifiedSortRank(sig: UnifiedSignal): number {
  if (sig.tier === 'S') return 3;
  if (sig.tier === 'A') return 2;
  if (sig.isHighOddsFiltered) return 1;
  return 0;
}
