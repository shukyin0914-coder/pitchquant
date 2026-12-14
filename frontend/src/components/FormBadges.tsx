import React from 'react';
import { Database, RefreshCw } from 'lucide-react';

export const FormStrip: React.FC<{ form: string; max?: number }> = ({ form, max = 6 }) => {
  const chars = (form || '').slice(-max).split('');
  if (chars.length === 0) return <span className="text-slate-500 text-xs">—</span>;
  return (
    <div className="inline-flex items-center gap-1">
      {chars.map((c, idx) => {
        const cls =
          c === 'W'
            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
            : c === 'D'
            ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
            : 'bg-rose-500/20 text-rose-300 border-rose-500/40';
        return (
          <span
            key={idx}
            className={`w-4 h-4 sm:w-5 sm:h-5 inline-flex items-center justify-center rounded-full text-[10px] font-black border ${cls}`}
          >
            {c}
          </span>
        );
      })}
    </div>
  );
};

export const GradeBadge: React.FC<{ grade: string }> = ({ grade }) => {
  const styles: Record<string, string> = {
    'A+': 'bg-emerald-500/25 text-emerald-200 border-emerald-400/60 shadow-sm shadow-emerald-500/20',
    A: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
    B: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
    C: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
    PASS: 'bg-slate-800 text-slate-400 border-slate-700',
    NO_ODDS: 'bg-slate-800/60 text-slate-500 border-slate-800',
  };
  const labels: Record<string, string> = {
    'A+': 'A+ 強價值',
    A: 'A 高價值',
    B: 'B 中價值',
    C: 'C 微正EV',
    PASS: 'PASS',
    NO_ODDS: '未入賠率',
  };
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold border ${
        styles[grade] || styles.PASS
      }`}
    >
      {labels[grade] || grade}
    </span>
  );
};

export const OutcomeBadge: React.FC<{ outcome: string }> = ({ outcome }) => {
  const styles: Record<string, string> = {
    WIN: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
    HALF_WIN: 'bg-teal-500/20 text-teal-300 border-teal-500/40',
    PUSH: 'bg-slate-600/30 text-slate-300 border-slate-500/40',
    HALF_LOSS: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
    LOSS: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
    PENDING: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
  };
  const labels: Record<string, string> = {
    WIN: '全贏',
    HALF_WIN: '贏半',
    PUSH: '走盤',
    HALF_LOSS: '輸半',
    LOSS: '全輸',
    PENDING: '進行中',
  };
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold border ${
        styles[outcome] || styles.PENDING
      }`}
    >
      {labels[outcome] || outcome}
    </span>
  );
};

export const KpiCard: React.FC<{
  label: string;
  value: string;
  sub?: string;
  tone?: 'neutral' | 'positive' | 'negative' | 'accent';
}> = ({ label, value, sub, tone = 'neutral' }) => {
  const toneCls =
    tone === 'positive'
      ? 'text-emerald-400'
      : tone === 'negative'
      ? 'text-rose-400'
      : tone === 'accent'
      ? 'text-sky-400'
      : 'text-slate-100';

  return (
    <div className="bg-[#121826] border border-slate-800/90 rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between shadow-sm">
      <div className="text-[11px] text-slate-400 font-semibold">{label}</div>
      <div className={`text-xl sm:text-2xl font-black mt-1 num tracking-tight ${toneCls}`}>{value}</div>
      {sub && <div className="text-[10px] sm:text-[11px] text-slate-500 mt-1 truncate">{sub}</div>}
    </div>
  );
};

export const EmptyDataBanner: React.FC<{
  onSync: () => void;
  syncing: boolean;
}> = ({ onSync, syncing }) => (
  <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-10 text-center max-w-2xl mx-auto my-8">
    <div className="w-14 h-14 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center mx-auto mb-4">
      <Database className="w-7 h-7 text-emerald-400" />
    </div>
    <h3 className="text-xl font-bold text-slate-100">資料庫暫時未有歷史賽事數據</h3>
    <p className="text-sm text-slate-400 mt-2 leading-relaxed">
      一鍵自動下載歐洲五大聯賽（英超、西甲、意甲、德甲、法甲）過去 7–8 季真實賽果同莊家賠率（1X2、大小球、讓球盤），免 API Key，大約需時 5–10 秒。
    </p>
    <button
      onClick={onSync}
      disabled={syncing}
      className="mt-6 inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-sm transition cursor-pointer"
    >
      <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
      {syncing ? '正在同步五大聯賽多年數據...' : '一鍵下載五大聯賽歷史數據'}
    </button>
  </div>
);
