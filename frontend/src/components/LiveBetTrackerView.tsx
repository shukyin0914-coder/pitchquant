import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Clock, Radio, RefreshCw, Trash2, User } from 'lucide-react';
import { api } from '../api';
import { extractBetSlipLinesInBrowser } from '../browserOcr';
import { isAwayFavLine, UNIFIED_MAX_ODDS } from '../unifiedSignal';
import type {
  LiveBetAhStatus,
  LiveBetOwner,
  LiveBetsResponse,
  LiveBetSystemRates,
} from '../types';

export const LiveBetTrackerView: React.FC = () => {
  const [ownerTab, setOwnerTab] = useState<LiveBetOwner>(() => {
    try {
      const saved = localStorage.getItem('pq_live_owner');
      return saved === 'Hints' ? 'Hints' : 'Leo';
    } catch {
      return 'Leo';
    }
  });
  const [data, setData] = useState<LiveBetsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [ocrStatus, setOcrStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pollSeconds, setPollSeconds] = useState<number>(30); // 30s | 60s | 0 (paused)
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc'); // asc = nearest kickoff first
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const [confirmSwitchId, setConfirmSwitchId] = useState<number | null>(null);
  const [confirmDeleteTicketId, setConfirmDeleteTicketId] = useState<number | null>(null);
  const reqIdRef = useRef(0);
  const activeOwnerRef = useRef<LiveBetOwner>(ownerTab);
  activeOwnerRef.current = ownerTab;

  const handleSelectOwnerTab = (next: LiveBetOwner) => {
    setOwnerTab(next);
    setConfirmClearAll(false);
    setConfirmSwitchId(null);
    setConfirmDeleteTicketId(null);
    try {
      localStorage.setItem('pq_live_owner', next);
    } catch {
      // ignore
    }
  };

  const loadLiveBets = useCallback(
    async (silent = false) => {
      const reqId = ++reqIdRef.current;
      const targetOwner = ownerTab;
      if (!silent) setRefreshing(true);
      try {
        const res = await api.getLiveBets(targetOwner);
        // Guard against stale async response overwriting a newly switched Leo <-> Hints tab
        if (reqId !== reqIdRef.current || activeOwnerRef.current !== targetOwner) return;
        setData(res);
        setError(null);
      } catch (err) {
        if (reqId !== reqIdRef.current) return;
        if (!silent) {
          setError(err instanceof Error ? err.message : '拉取實時比分失敗');
        }
      } finally {
        if (reqId === reqIdRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [ownerTab]
  );

  useEffect(() => {
    loadLiveBets(false);
  }, [loadLiveBets]);

  useEffect(() => {
    if (!pollSeconds || pollSeconds <= 0) return;
    const timer = window.setInterval(() => {
      // Pause background polling when tab is hidden (e.g. switched to HKJC app)
      if (document.hidden) return;
      loadLiveBets(true);
    }, pollSeconds * 1000);
    const onVisChange = () => {
      if (!document.hidden) {
        loadLiveBets(true);
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [pollSeconds, loadLiveBets]);

  const handleUploadSlip = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const uploadOwner = activeOwnerRef.current;
    setUploading(true);
    setError(null);
    setOcrStatus('正在讀取馬會投注飛截圖...');
    try {
      const { filename, lines } = await extractBetSlipLinesInBrowser(file, setOcrStatus);
      setOcrStatus(`正在解析場次（存入 ${uploadOwner}）並拉取實時比分...`);
      await api.uploadLiveBetSlipOcr({ filename, lines, owner: uploadOwner });
      await loadLiveBets(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '讀單失敗，請確認截圖清晰顯示隊名及讓球盤口賠率');
    } finally {
      setUploading(false);
      setOcrStatus('');
      e.target.value = '';
    }
  };

  const handleSwitchTicketOwner = async (ticketId: number, currentOwner: LiveBetOwner) => {
    const nextOwner: LiveBetOwner = currentOwner === 'Leo' ? 'Hints' : 'Leo';
    try {
      setConfirmSwitchId(null);
      await api.updateLiveBetOwner(ticketId, nextOwner);
      await loadLiveBets(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '轉移飛單失敗');
    }
  };

  const handleDeleteTicket = async (ticketId: number) => {
    try {
      setConfirmDeleteTicketId(null);
      await api.deleteLiveBetTicket(ticketId);
      setData((prev) =>
        prev ? { ...prev, tickets: prev.tickets.filter((t) => t.id !== ticketId) } : prev
      );
      loadLiveBets(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '刪除飛單失敗');
    }
  };

  const handleClearAllOwnerTickets = async () => {
    setClearingAll(true);
    try {
      await api.clearLiveBetsByOwner(ownerTab);
      setConfirmClearAll(false);
      setData((prev) => (prev ? { ...prev, tickets: [] } : prev));
      await loadLiveBets(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '清空失敗');
    } finally {
      setClearingAll(false);
    }
  };

  const handleDeleteLeg = async (ticketId: number, legId: number) => {
    try {
      await api.deleteLiveBetLeg(legId);
      setData((prev) => {
        if (!prev) return prev;
        const nextTickets = prev.tickets
          .map((t) =>
            t.id === ticketId ? { ...t, legs: t.legs.filter((l) => l.id !== legId) } : t
          )
          .filter((t) => t.legs.length > 0);
        return { ...prev, tickets: nextTickets };
      });
      loadLiveBets(true);
    } catch (err) {
      console.error(err);
    }
  };

  const renderStatusPill = (st: LiveBetAhStatus) => {
    if (st.color === 'green') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-emerald-500/20 border border-emerald-400/55 text-emerald-200 text-xs font-black shrink-0">
          🟢 {st.label}
        </span>
      );
    }
    if (st.color === 'yellow') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-amber-500/20 border border-amber-400/55 text-amber-200 text-xs font-black shrink-0">
          🟡 {st.label}
        </span>
      );
    }
    if (st.color === 'red') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-rose-500/20 border border-rose-500/55 text-rose-200 text-xs font-black shrink-0">
          🔴 {st.label}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-slate-800/90 border border-slate-700 text-slate-300 text-xs font-bold shrink-0">
        {st.code === 'PRE' ? '⏳' : '⚪'} {st.label}
      </span>
    );
  };

  const renderUnifiedLegBadges = (
    sr: LiveBetSystemRates,
    betSide: 'HOME' | 'AWAY',
    betLine: string,
    betOdds: number
  ) => {
    const ai = sr.ai_hmm;
    const isTri = Boolean(sr.is_trifecta);
    const aiRec = ai?.rec_side || 'NEUTRAL';
    const aiAligned = ai ? ai.aligned : null;
    const isHighOdds = Number(betOdds) > UNIFIED_MAX_ODDS + 1e-6;
    const awayFavWarn = isAwayFavLine(betSide, betLine);

    let mainCls = 'bg-slate-800/85 border-slate-700/80 text-slate-300';
    let mainText = `⏸️ 系統觀望（已買 ${(ai?.bet_prob_pct ?? sr.strict_dir.bet_prob_pct).toFixed(1)}%）`;

    if (isTri && sr.trifecta_aligned) {
      if (isHighOdds) {
        mainCls = 'bg-amber-500/15 border-amber-400/50 text-amber-200';
        mainText = `⏸️ 觀望（高水 @${Number(betOdds).toFixed(2)} > 2.00 · 原 S 級）`;
      } else {
        mainCls = 'bg-gradient-to-r from-orange-500/25 via-amber-500/25 to-emerald-500/25 text-amber-100 border-orange-400/70';
        mainText = `🔥 S 級（首選・1注）✓ · AI ${(ai?.bet_prob_pct ?? 0).toFixed(1)}%`;
      }
    } else if (aiAligned === true) {
      if (isHighOdds) {
        mainCls = 'bg-amber-500/15 border-amber-400/50 text-amber-200';
        mainText = `⏸️ 觀望（高水 @${Number(betOdds).toFixed(2)} > 2.00 · 原 A 級）`;
      } else {
        mainCls = 'bg-fuchsia-500/20 border-fuchsia-400/55 text-fuchsia-100';
        mainText = `⭐ A 級（次選・半注）✓ · AI ${(ai?.bet_prob_pct ?? 0).toFixed(1)}%`;
      }
    } else if (aiAligned === false && (aiRec === 'HOME' || aiRec === 'AWAY')) {
      const oppZh = aiRec === 'HOME' ? '主' : '客';
      const oppTier = isTri ? 'S 級' : 'A 級';
      mainCls = 'bg-rose-500/18 border-rose-500/50 text-rose-200';
      mainText = `🔴 與系統反向（系統 ${oppTier} 推買${oppZh} ${(ai?.rec_prob_pct ?? 0).toFixed(1)}%）`;
    }

    const fmtSideProb = (v?: { rec_side: string; bet_prob_pct: number; rec_prob_pct: number }) => {
      if (!v) return '—';
      if (v.rec_side === 'HOME') return `主 ${v.rec_prob_pct.toFixed(0)}%`;
      if (v.rec_side === 'AWAY') return `客 ${v.rec_prob_pct.toFixed(0)}%`;
      return `觀望(${v.bet_prob_pct.toFixed(0)}%)`;
    };

    return (
      <div className="space-y-1 pt-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {sr.cycle_code && (
            <span
              title="已鎖定開波前該聯賽盤口，賽後補錄不會改寫開波前建議"
              className={`px-1.5 py-0.5 rounded-md text-[10px] font-black border ${
                sr.cycle_code === 'A'
                  ? 'bg-amber-500/20 text-amber-200 border-amber-400/50'
                  : 'bg-violet-500/20 text-violet-200 border-violet-400/50'
              }`}
            >
              開波前 {sr.cycle_code}盤
            </span>
          )}
          {sr.league_switched && sr.current_league_code && (
            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-black bg-amber-500/20 text-amber-200 border border-amber-400/60">
              ⚠️ 聯賽最新已轉 {sr.current_league_code}盤
            </span>
          )}
          <span
            title={
              ai
                ? `統一訊號 · HMM A盤 ${ai.hmm_prob_a_pct ?? 50}% / B盤 ${ai.hmm_prob_b_pct ?? 50}% · 自學權重 新${ai.w_strict_pct ?? 60}%`
                : '統一訊號'
            }
            className={`inline-flex items-center px-2 py-0.5 rounded-lg border text-[10.5px] font-black num ${mainCls}`}
          >
            {mainText}
          </span>
          {awayFavWarn && (
            <span
              title="歷史千場大樣本顯示「買客讓球（客 -）」勝率偏低，建議慎買或細注"
              className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-black bg-amber-500/18 text-amber-200 border border-amber-400/55"
            >
              ⚠️ 客讓慎買
            </span>
          )}
        </div>
        <div className="text-[10px] text-slate-500 num">
          底層參考：AI {fmtSideProb(ai || undefined)} · 新 {fmtSideProb(sr.strict_dir)} · 舊 {fmtSideProb(sr.legacy)}
        </div>
      </div>
    );
  };

  const getLegSortKey = (leg: LiveBetsResponse['tickets'][number]['legs'][number]) => {
    const k = (leg.live.kickoff_sort_key || '').trim();
    return k && k !== '9999-99-99 99:99' ? k : null;
  };

  const compareSortKeys = (ka: string | null, kb: string | null) => {
    if (ka && kb) {
      const cmp = ka.localeCompare(kb);
      return sortOrder === 'asc' ? cmp : -cmp;
    }
    if (ka && !kb) return -1; // Known kickoff always before unknown
    if (!ka && kb) return 1;
    return 0;
  };

  const rawTickets = data?.tickets || [];
  const tickets = rawTickets
    .map((tk) => {
      const sortedLegs = [...tk.legs].sort((a, b) => {
        const cmp = compareSortKeys(getLegSortKey(a), getLegSortKey(b));
        if (cmp !== 0) return cmp;
        return a.sort_order - b.sort_order || a.id - b.id;
      });
      return { ...tk, legs: sortedLegs };
    })
    .sort((a, b) => {
      const aKey = a.legs.length > 0 ? getLegSortKey(a.legs[0]) : null;
      const bKey = b.legs.length > 0 ? getLegSortKey(b.legs[0]) : null;
      const cmp = compareSortKeys(aKey, bKey);
      if (cmp !== 0) return cmp;
      return b.id - a.id;
    });
  const counts = data?.owner_counts || { Leo: 0, Hints: 0, ALL: tickets.length };

  return (
    <div className="space-y-4">
      {/* User Switcher: Leo | Hints */}
      <div className="grid grid-cols-2 gap-1.5 bg-[#121826] p-1.5 rounded-2xl border border-slate-800">
        {(
          [
            {
              id: 'Leo' as LiveBetOwner,
              label: 'Leo',
              cnt: counts.Leo,
              activeCls: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/60',
            },
            {
              id: 'Hints' as LiveBetOwner,
              label: 'Hints',
              cnt: counts.Hints,
              activeCls: 'bg-sky-500/20 text-sky-200 border-sky-400/60',
            },
          ] as const
        ).map((u) => {
          const active = ownerTab === u.id;
          return (
            <button
              key={u.id}
              type="button"
              onClick={() => handleSelectOwnerTab(u.id)}
              className={`flex items-center justify-center gap-1.5 py-2.5 px-2 rounded-xl text-xs sm:text-sm font-black border cursor-pointer touch-manipulation transition ${
                active
                  ? u.activeCls
                  : 'text-slate-400 border-transparent hover:text-slate-200 hover:bg-slate-800/40'
              }`}
            >
              <User className="w-4 h-4 shrink-0" />
              <span>{u.label}</span>
              <span className="num text-[11px] opacity-85">({u.cnt})</span>
            </button>
          );
        })}
      </div>

      {/* Top Upload & Live Polling Control Card */}
      <div className="bg-gradient-to-br from-[#132236] via-[#121826] to-[#0d1320] border border-emerald-500/35 rounded-2xl p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-black text-emerald-300 inline-flex items-center gap-2">
              <Radio className="w-5 h-5" /> 即場追飛（實時比分 · 讓球生死）
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              上傳你張馬會單場／過關飛截圖，自動讀單並每 30–60 秒實時計算每場讓球贏全／半格／走盤／輸全，方便決定派彩快。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <div className="inline-flex items-center gap-1 bg-[#0a0e17] p-0.5 rounded-xl border border-slate-800 font-bold">
              {[
                { sec: 30, label: '30秒' },
                { sec: 60, label: '60秒' },
                { sec: 0, label: '暫停' },
              ].map((opt) => (
                <button
                  key={opt.sec}
                  type="button"
                  onClick={() => setPollSeconds(opt.sec)}
                  className={`px-2 py-1 rounded-lg cursor-pointer touch-manipulation transition ${
                    pollSeconds === opt.sec
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/45'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
              title="按比賽時間排序（近 → 遠 / 遠 → 近）"
              className="px-2.5 py-1.5 rounded-xl bg-[#0a0e17] hover:bg-slate-800 border border-slate-700 text-sky-300 font-black cursor-pointer touch-manipulation transition"
            >
              {sortOrder === 'asc' ? '⏱️ 時間：近 → 遠' : '⏱️ 時間：遠 → 近'}
            </button>
            <button
              type="button"
              onClick={() => loadLiveBets(false)}
              disabled={refreshing}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold cursor-pointer touch-manipulation"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              更新
            </button>
            {tickets.length > 0 && !confirmClearAll && (
              <button
                type="button"
                onClick={() => setConfirmClearAll(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-rose-500/12 hover:bg-rose-500/22 border border-rose-500/40 text-rose-300 font-bold cursor-pointer touch-manipulation transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                清空全部
              </button>
            )}
            {tickets.length > 0 && confirmClearAll && (
              <div className="inline-flex items-center gap-1 bg-rose-500/15 border border-rose-500/50 rounded-xl px-2 py-1">
                <button
                  type="button"
                  disabled={clearingAll}
                  onClick={handleClearAllOwnerTickets}
                  className="px-2 py-0.5 rounded-lg bg-rose-500 text-white font-black cursor-pointer touch-manipulation"
                >
                  {clearingAll ? '清空中...' : `確定清空 ${ownerTab}`}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(false)}
                  className="px-1.5 py-0.5 rounded-lg text-slate-300 hover:text-white font-bold cursor-pointer"
                >
                  取消
                </button>
              </div>
            )}
          </div>
        </div>

        <label
          className={`w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl font-black text-sm cursor-pointer transition shadow-lg touch-manipulation ${
            ownerTab === 'Hints'
              ? 'bg-sky-400 hover:bg-sky-300 text-slate-950 shadow-sky-500/20'
              : 'bg-[#00d084] hover:bg-emerald-400 text-slate-950 shadow-emerald-500/20'
          }`}
        >
          <Camera className="w-4 h-4" />
          {uploading
            ? ocrStatus || '正在讀取飛單...'
            : `📸 上傳馬會投注飛截圖（存入 ${ownerTab}）`}
          <input
            type="file"
            accept="image/*"
            disabled={uploading}
            onChange={handleUploadSlip}
            className="hidden"
          />
        </label>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <div className="flex flex-wrap items-center gap-2">
            <span>🟢 贏全格</span>
            <span>·</span>
            <span>🟡 贏半／走盤／輸半</span>
            <span>·</span>
            <span>🔴 輸全格</span>
          </div>
          {data?.fetched_at && (
            <span className="num text-slate-500">最後更新：{data.fetched_at}</span>
          )}
        </div>

        <div className="text-[10.5px] text-slate-500 leading-relaxed">
          ☁️ 雲端暫存（手機↔電腦同步 · 完場後自動清理，不存圖片亦唔佔備份空間）
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs">
            ⚠️ {error}
          </div>
        )}
      </div>

      {/* Live Tickets List */}
      {loading && !data ? (
        <div className="py-12 text-center text-xs text-slate-400">載入實時比分中...</div>
      ) : tickets.length === 0 ? (
        <div className="bg-[#121826] border border-slate-800 rounded-2xl p-8 text-center space-y-2">
          <div className="text-sm font-black text-slate-200">
            {ownerTab} 暫未上傳任何追飛截圖
          </div>
          <div className="text-xs text-slate-400">
            撳上面掣上傳買咗嘅馬會飛（例如 5 串 6、3 串 1 或單場讓球飛），系統會自動讀單並實時 Mon 實入球同讓球狀態。
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {tickets.map((tk) => {
            const s = tk.summary;
            return (
              <div
                key={tk.id}
                className="bg-[#121826] border border-slate-800 rounded-2xl overflow-hidden"
              >
                {/* Ticket Header & Live Survival Strip */}
                <div className="px-4 py-3 bg-[#151e30] border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {confirmSwitchId === tk.id ? (
                      <div className="inline-flex items-center gap-1 bg-amber-500/15 border border-amber-400/60 rounded-lg px-2 py-0.5 text-[11px] font-black">
                        <span className="text-amber-200">
                          轉俾 {tk.owner === 'Leo' ? 'Hints' : 'Leo'}?
                        </span>
                        <button
                          type="button"
                          onClick={() => handleSwitchTicketOwner(tk.id, tk.owner)}
                          className="px-1.5 py-0.5 rounded bg-amber-400 text-slate-950 cursor-pointer touch-manipulation"
                        >
                          確定
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmSwitchId(null)}
                          className="px-1 py-0.5 rounded text-slate-300 hover:text-white cursor-pointer touch-manipulation"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmSwitchId(tk.id);
                          setConfirmDeleteTicketId(null);
                        }}
                        title="撳兩下確認切換此飛歸屬（Leo ⇄ Hints）"
                        className={`px-2 py-1 rounded-lg text-[11px] font-black border cursor-pointer touch-manipulation transition ${
                          tk.owner === 'Hints'
                            ? 'bg-sky-500/20 text-sky-200 border-sky-400/55 hover:bg-sky-500/30'
                            : 'bg-emerald-500/20 text-emerald-200 border-emerald-400/55 hover:bg-emerald-500/30'
                        }`}
                      >
                        👤 {tk.owner} ⇄
                      </button>
                    )}
                    <span className="text-sm font-black text-slate-100">{tk.title}</span>
                    <span className="px-2 py-0.5 rounded-md bg-slate-800 text-slate-300 text-[11px] font-bold num">
                      共 {s.total} 場
                    </span>
                    {s.live_in_play > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/20 border border-rose-500/45 text-rose-200 text-[11px] font-black num">
                        <span className="w-1.5 h-1.5 rounded-full bg-rose-400 animate-pulse" />
                        {s.live_in_play} 場進行中
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-black num">
                    {s.win > 0 && (
                      <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                        🟢 贏全 {s.win}
                      </span>
                    )}
                    {s.half_or_push > 0 && (
                      <span className="px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-200 border border-amber-400/45">
                        🟡 半/走 {s.half_or_push}
                      </span>
                    )}
                    {s.loss > 0 && (
                      <span className="px-2 py-0.5 rounded-md bg-rose-500/20 text-rose-300 border border-rose-500/40">
                        🔴 輸全 {s.loss}
                      </span>
                    )}
                    {s.pre > 0 && (
                      <span className="px-2 py-0.5 rounded-md bg-slate-800 text-slate-300">
                        ⏳ 未開 {s.pre}
                      </span>
                    )}
                    {confirmDeleteTicketId === tk.id ? (
                      <div className="inline-flex items-center gap-1 bg-rose-500/15 border border-rose-500/55 rounded-lg px-2 py-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => handleDeleteTicket(tk.id)}
                          className="px-1.5 py-0.5 rounded bg-rose-500 text-white font-black cursor-pointer touch-manipulation"
                        >
                          確定刪飛
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteTicketId(null)}
                          className="px-1 py-0.5 rounded text-slate-300 hover:text-white font-bold cursor-pointer touch-manipulation"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteTicketId(tk.id);
                          setConfirmSwitchId(null);
                        }}
                        title="刪除整張飛"
                        className="p-2 rounded-lg bg-[#0a0e17] border border-slate-800 text-slate-400 hover:text-rose-400 hover:border-rose-500/40 cursor-pointer touch-manipulation"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Individual Legs */}
                <div className="divide-y divide-slate-800/80">
                  {tk.legs.map((leg) => {
                    const lv = leg.live;
                    const st = lv.ah_status;
                    const isLive = lv.state === 'LIVE';
                    const isFt = lv.state === 'FT';
                    const isPre = lv.state === 'PRE';
                    const hasScore = lv.home_goals !== null && lv.away_goals !== null;
                    const kickoffLabel = lv.kickoff_hk || leg.kickoff_hk || null;

                    const rowTint =
                      st.color === 'green'
                        ? 'bg-emerald-500/[0.04]'
                        : st.color === 'yellow'
                        ? 'bg-amber-500/[0.04]'
                        : st.color === 'red'
                        ? 'bg-rose-500/[0.05]'
                        : '';

                    return (
                      <div
                        key={leg.id}
                        className={`p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 ${rowTint}`}
                      >
                        {/* Left: Match info + bet pick */}
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                            {leg.match_code && (
                              <span className="num font-bold text-slate-500">{leg.match_code}</span>
                            )}
                            <span className="font-semibold text-slate-300">{leg.league}</span>
                            {kickoffLabel && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-500/12 border border-sky-500/30 text-sky-300 font-bold num text-[10px]">
                                <Clock className="w-3 h-3" /> {kickoffLabel}
                              </span>
                            )}
                            {isLive ? (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/45 text-rose-200 font-black num text-[10px]">
                                <span className="w-1.5 h-1.5 rounded-full bg-rose-400 animate-pulse" />
                                {lv.clock || '進行中'}
                              </span>
                            ) : isFt ? (
                              <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-black num text-[10px]">
                                {lv.clock || 'FT 完場'}
                              </span>
                            ) : isPre ? (
                              <span className="px-1.5 py-0.5 rounded bg-slate-800/80 text-slate-300 font-bold text-[10px]">
                                未開波
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.5 rounded bg-slate-800/80 text-slate-400 text-[10px]">
                                {lv.clock || '暫未配對即時比分'}
                              </span>
                            )}
                          </div>

                          <div className="text-sm font-black text-slate-100">
                            <span className={leg.bet_side === 'HOME' ? 'text-emerald-300' : ''}>
                              {leg.home_team}
                            </span>
                            <span className="text-slate-500 font-normal text-xs mx-1.5">vs</span>
                            <span className={leg.bet_side === 'AWAY' ? 'text-sky-300' : ''}>
                              {leg.away_team}
                            </span>
                          </div>

                          <div className="text-xs font-bold num">
                            <span
                              className={
                                leg.bet_side === 'HOME' ? 'text-emerald-300' : 'text-sky-300'
                              }
                            >
                              已買：{leg.bet_side === 'HOME' ? '主' : '客'} [{leg.bet_line}] @{Number(leg.bet_odds).toFixed(2)}
                            </span>
                            {st.detail && (isLive || isFt) && (
                              <span className="text-[11px] font-normal text-slate-400 ml-2">
                                · {st.detail}
                              </span>
                            )}
                          </div>

                          {leg.system_rates &&
                            renderUnifiedLegBadges(
                              leg.system_rates,
                              leg.bet_side,
                              leg.bet_line,
                              leg.bet_odds
                            )}
                        </div>

                        {/* Right: Live Score + Handicap Status Pill + Delete */}
                        <div className="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
                          <div className="px-3 py-1.5 rounded-xl bg-[#0a0e17] border border-slate-800 min-w-[74px] text-center num">
                            {hasScore ? (
                              <span className="text-lg font-black text-slate-100 tracking-wider">
                                {lv.home_goals} <span className="text-slate-500">-</span> {lv.away_goals}
                              </span>
                            ) : isFt ? (
                              <span
                                className={`text-xs font-black ${
                                  st.color === 'green'
                                    ? 'text-emerald-300'
                                    : st.color === 'red'
                                    ? 'text-rose-300'
                                    : 'text-slate-300'
                                }`}
                              >
                                已結算
                              </span>
                            ) : (
                              <span className="text-sm font-bold text-slate-500">- : -</span>
                            )}
                          </div>

                          {renderStatusPill(st)}

                          <button
                            type="button"
                            onClick={() => handleDeleteLeg(tk.id, leg.id)}
                            title="移除此場"
                            className="p-1.5 rounded-lg bg-[#0a0e17] border border-slate-800 text-slate-500 hover:text-rose-400 hover:border-rose-500/40 cursor-pointer touch-manipulation"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
