import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, RefreshCw, ShieldCheck, Sparkles, X } from 'lucide-react';
import { api } from '../api';
import type { AutoHealthCheckResponse } from '../types';

interface AutoHealthBannerProps {
  refreshSignal?: number;
  onDataFixed?: () => void;
}

export const AutoHealthBanner: React.FC<AutoHealthBannerProps> = ({
  refreshSignal = 0,
  onDataFixed,
}) => {
  const [health, setHealth] = useState<AutoHealthCheckResponse | null>(null);
  const [checking, setChecking] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [autoNotice, setAutoNotice] = useState<string | null>(null);
  const [editMap, setEditMap] = useState<Record<string, string>>({});
  const [busyTeam, setBusyTeam] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const mountedRef = useRef(false);
  const onDataFixedRef = useRef(onDataFixed);
  onDataFixedRef.current = onDataFixed;

  const hydrateEdits = (res: AutoHealthCheckResponse) => {
    setEditMap((prev) => {
      const next = { ...prev };
      for (const item of res.suspected_zh_typos || []) {
        if (next[item.team_name] === undefined) {
          next[item.team_name] = item.suggested_fix || '';
        }
      }
      return next;
    });
  };

  const runCheck = useCallback(async (forceManual: boolean) => {
    setChecking(true);
    setActionErr(null);
    try {
      const res = forceManual
        ? await api.runAutoHealthCheckNow()
        : await api.getAutoHealthCheck(true);
      setHealth(res);
      hydrateEdits(res);
      if (res.auto_cleaned_now && res.auto_fixed_count > 0) {
        const cs = res.cleanup_summary;
        const parts: string[] = [];
        if (cs?.record_groups_merged) parts.push(`合併 ${cs.record_groups_merged} 組重複賽事`);
        if (cs?.logs_removed) parts.push(`清走 ${cs.logs_removed} 筆重複戰績`);
        if (cs?.orphan_logs_removed) parts.push(`清理 ${cs.orphan_logs_removed} 筆鬼影戰績`);
        setAutoNotice(
          `🤖 定期自動體檢已完成並自動修復 ${res.auto_fixed_count} 筆（中文錯字／重複／未知聯賽${
            parts.length ? ` · ${parts.join('、')}` : ''
          }）！`
        );
        onDataFixedRef.current?.();
      } else if (forceManual) {
        setAutoNotice(
          res.suspected_zh_count > 0
            ? `✅ 體檢完成：所有已知錯字同重複已清零，另有 ${res.suspected_zh_count} 筆新疑似錯字待你確認`
            : '✅ 體檢完成：全部賽事、中文隊名同戰績零重複零異常！'
        );
      }
      if (res.suspected_zh_count > 0 && (forceManual || res.suspected_zh_typos.some((x) => !!x.suggested_fix))) {
        setExpanded(true);
      }
    } catch {
      // Non-blocking background watchdog: never disrupt main app usage
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      runCheck(false);
    } else if (refreshSignal > 0) {
      runCheck(false);
    }
  }, [refreshSignal, runCheck]);

  const handleConfirmFix = async (wrongName: string) => {
    const target = (editMap[wrongName] || '').trim();
    if (!target || target === wrongName) {
      setActionErr(`請先輸入「${wrongName}」嘅正確中文隊名`);
      return;
    }
    setBusyTeam(wrongName);
    setActionErr(null);
    try {
      const res = await api.applyZhTeamFix(wrongName, target);
      setHealth(res.health);
      hydrateEdits(res.health);
      setAutoNotice(
        `✅ 已修正「${wrongName} → ${target}」並永久記住（日後截圖會自動更正${
          res.cleanup.record_groups_merged ? `，並順手合併 ${res.cleanup.record_groups_merged} 組重複` : ''
        }）！`
      );
      onDataFixedRef.current?.();
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : '修正失敗');
    } finally {
      setBusyTeam(null);
    }
  };

  const handleIgnore = async (teamName: string) => {
    setBusyTeam(teamName);
    setActionErr(null);
    try {
      const res = await api.ignoreZhSuspectTeam(teamName);
      setHealth(res.health);
      setAutoNotice(`已將「${teamName}」標記為真球隊，之後自動體檢唔會再提示。`);
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : '操作失敗');
    } finally {
      setBusyTeam(null);
    }
  };

  const suspectCount = health?.suspected_zh_count || 0;
  const hasAlert = suspectCount > 0;

  return (
    <div className="space-y-2">
      {/* Compact Slim Always-On Auto-Watchdog Bar */}
      <div
        className={`rounded-xl border px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2 transition ${
          hasAlert
            ? 'bg-amber-500/12 border-amber-400/50 text-amber-100'
            : 'bg-[#0f1624] border-slate-800/90 text-slate-400'
        }`}
      >
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <ShieldCheck
            className={`w-3.5 h-3.5 shrink-0 ${
              hasAlert ? 'text-amber-300' : 'text-emerald-400'
            }`}
          />
          <span className="font-bold text-slate-200">
            {checking && !health
              ? '自動中文＋重複體檢運行中...'
              : hasAlert
              ? `🔍 自動體檢發現 ${suspectCount} 筆疑似中文錯字待確認`
              : '自動中文＋重複體檢正常'}
          </span>
          {health && (
            <span className="text-[10.5px] opacity-80 num">
              · 每日 04:00 ＋ 每 12 小時自動查 · 上次 {health.last_run_hk}
              {health.learned_aliases_count > 0 ? ` · 已自學 ${health.learned_aliases_count} 組修正` : ''}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {hasAlert && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-[10.5px] cursor-pointer touch-manipulation"
            >
              {expanded ? (
                <>
                  收起 <ChevronUp className="w-3 h-3" />
                </>
              ) : (
                <>
                  查看並修正 ({suspectCount}) <ChevronDown className="w-3 h-3" />
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => runCheck(true)}
            disabled={checking}
            title="立即全面掃描重複賽事、未知聯賽及疑似中文錯字並自動修復"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold text-[10.5px] cursor-pointer touch-manipulation disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${checking ? 'animate-spin' : ''}`} />
            {checking ? '體檢中...' : '立即體檢'}
          </button>
        </div>
      </div>

      {/* Auto-Fix Result Toast */}
      {autoNotice && (
        <div className="px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 text-xs font-bold flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 shrink-0 text-emerald-300" />
            {autoNotice}
          </span>
          <button
            type="button"
            onClick={() => setAutoNotice(null)}
            className="text-emerald-300/80 hover:text-white cursor-pointer px-1"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {actionErr && (
        <div className="px-3 py-2 rounded-xl bg-rose-500/15 border border-rose-500/45 text-rose-200 text-xs font-bold">
          ⚠️ {actionErr}
        </div>
      )}

      {/* Expandable Suspected Chinese OCR Typos Review Drawer */}
      {expanded && health && health.suspected_zh_typos.length > 0 && (
        <div className="bg-[#121826] border border-amber-400/45 rounded-2xl p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-black text-amber-200">
                🔍 系統定期巡檢捉到以下疑似中文 OCR 錯字
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                撳「確認修正並記住」會一次過改晒全庫賽事、戰績同追飛，而且以後再上截圖都會自動修正！
              </div>
            </div>
          </div>

          <div className="space-y-2">
            {health.suspected_zh_typos.map((item) => {
              const sm = item.sample_match || {};
              const isBusy = busyTeam === item.team_name;
              return (
                <div
                  key={item.team_name}
                  className="bg-[#0a0e17] border border-slate-800 rounded-xl p-3 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded-md bg-rose-500/20 border border-rose-500/45 text-rose-200 font-black">
                        {item.team_name}
                      </span>
                      <span className="text-[10.5px] text-slate-400 num">出現 {item.count} 次</span>
                      {sm.league && (
                        <span className="text-[10.5px] text-slate-400">
                          · {sm.match_date} {sm.league}（{sm.home_team} vs {sm.away_team}）
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="text-[11px] text-amber-200/90">
                    原因：{item.reasons.join('；')}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={editMap[item.team_name] ?? ''}
                      onChange={(e) =>
                        setEditMap((prev) => ({ ...prev, [item.team_name]: e.target.value }))
                      }
                      placeholder="輸入正確馬會中文隊名..."
                      className="flex-1 min-w-[160px] bg-[#121826] border border-slate-700 focus:border-emerald-400 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 outline-none"
                    />
                    <button
                      type="button"
                      disabled={isBusy || !(editMap[item.team_name] || '').trim()}
                      onClick={() => handleConfirmFix(item.team_name)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 font-black text-xs cursor-pointer touch-manipulation"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {isBusy ? '修正中...' : '確認修正並記住'}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleIgnore(item.team_name)}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 font-bold text-xs cursor-pointer touch-manipulation"
                    >
                      真球隊·忽略
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
