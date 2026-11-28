import { useState } from "react";
import { formatRon } from "../api";
import type { OverviewReport } from "../types";

export function MonthlyCashflowChart({
  data,
}: {
  data: OverviewReport["monthlySeries"];
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const maxVal = Math.max(
    100,
    ...data.flatMap((d) => [d.incomeRon, d.expenseRon])
  );

  const width = 560;
  const height = 220;
  const padL = 56;
  const padR = 16;
  const padT = 18;
  const padB = 30;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;
  const groupW = chartW / Math.max(1, data.length);
  const barW = Math.min(24, groupW * 0.28);

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-56 overflow-visible">
        {[0, 0.25, 0.5, 0.75, 1].map((tick) => {
          const y = padT + chartH * (1 - tick);
          const val = Math.round(maxVal * tick);
          return (
            <g key={tick}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                className="stroke-slate-200 dark:stroke-slate-800"
                strokeDasharray="3 3"
              />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-slate-400 dark:fill-slate-500 text-[10px]"
              >
                {val >= 1000 ? `${(val / 1000).toFixed(1)}k` : val}
              </text>
            </g>
          );
        })}

        {data.map((item, idx) => {
          const cx = padL + groupW * idx + groupW / 2;
          const incH = (item.incomeRon / maxVal) * chartH;
          const expH = (item.expenseRon / maxVal) * chartH;
          const commH = Math.min(expH, (item.commissionRon / maxVal) * chartH);

          return (
            <g
              key={item.month}
              onMouseEnter={() => setHovered(idx)}
              onMouseLeave={() => setHovered(null)}
              className="cursor-pointer"
            >
              <rect
                x={cx - barW - 3}
                y={padT + chartH - incH}
                width={barW}
                height={Math.max(2, incH)}
                rx={4}
                fill="#10b981"
                opacity={hovered === null || hovered === idx ? 0.95 : 0.45}
              />
              <rect
                x={cx + 3}
                y={padT + chartH - expH}
                width={barW}
                height={Math.max(2, expH)}
                rx={4}
                fill="#6366f1"
                opacity={hovered === null || hovered === idx ? 0.95 : 0.45}
              />
              {commH > 1 && (
                <rect
                  x={cx + 3}
                  y={padT + chartH - expH}
                  width={barW}
                  height={commH}
                  rx={4}
                  fill="#ef4444"
                />
              )}
              <text
                x={cx}
                y={height - 8}
                textAnchor="middle"
                className="fill-slate-500 dark:fill-slate-400 text-[11px] font-medium"
              >
                {item.month.slice(2)}
              </text>
            </g>
          );
        })}
      </svg>

      {hovered !== null && data[hovered] && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-900 dark:bg-slate-800 dark:border dark:border-slate-700 px-3 py-2 text-xs text-white">
          <span className="font-semibold">{data[hovered].month}</span>
          <span className="text-emerald-300">Income: {formatRon(data[hovered].incomeRon)}</span>
          <span className="text-indigo-300">Expenses: {formatRon(data[hovered].expenseRon)}</span>
          <span className="text-rose-300">Commissions: {formatRon(data[hovered].commissionRon)}</span>
          <span className="font-semibold">Net: {formatRon(data[hovered].netRon)}</span>
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-4 text-xs text-slate-600 dark:text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Income
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-indigo-500" /> Expenses
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-rose-500" /> Commissions
        </span>
      </div>
    </div>
  );
}

export function CategoryDonutChart({
  categories,
}: {
  categories: OverviewReport["categoryBreakdown"];
}) {
  const nonZero = categories.filter((c) => c.spentRon > 0);
  const total = nonZero.reduce((sum, c) => sum + c.spentRon, 0);
  const radius = 64;
  const circumference = 2 * Math.PI * radius;

  if (total <= 0) {
    return (
      <div className="flex h-48 items-center justify-center text-sm text-slate-400 dark:text-slate-500">
        No expenses recorded for this month yet.
      </div>
    );
  }

  let offset = 0;

  return (
    <div className="flex flex-col sm:flex-row items-center gap-6">
      <div className="relative h-44 w-44 shrink-0">
        <svg viewBox="0 0 180 180" className="h-full w-full -rotate-90">
          <circle
            cx="90"
            cy="90"
            r={radius}
            fill="none"
            className="stroke-slate-100 dark:stroke-slate-800"
            strokeWidth="22"
          />
          {nonZero.map((cat) => {
            const pct = cat.spentRon / total;
            const dash = pct * circumference;
            const currentOffset = offset;
            offset += dash;
            return (
              <circle
                key={cat.id}
                cx="90"
                cy="90"
                r={radius}
                fill="none"
                stroke={cat.color}
                strokeWidth="22"
                strokeDasharray={`${dash} ${circumference - dash}`}
                strokeDashoffset={-currentOffset}
              />
            );
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-[11px] uppercase tracking-wider text-slate-400 dark:text-slate-500">Spent</span>
          <span className="text-sm font-bold text-slate-900 dark:text-slate-100">{formatRon(total)}</span>
        </div>
      </div>

      <div className="flex-1 w-full space-y-2 max-h-48 overflow-y-auto pr-1">
        {nonZero.map((cat) => {
          const pct = Math.round((cat.spentRon / total) * 100);
          return (
            <div key={cat.id} className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="h-2.5 w-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: cat.color }}
                />
                <span className="truncate font-medium text-slate-700 dark:text-slate-300">{cat.name}</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-slate-400 dark:text-slate-500">{pct}%</span>
                <span className="font-semibold text-slate-900 dark:text-slate-100">{formatRon(cat.spentRon)}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function DailySpendingTrendChart({
  series,
}: {
  series: OverviewReport["dailySeries"];
}) {
  if (series.length === 0) {
    return null;
  }

  const width = 680;
  const height = 190;
  const padL = 56;
  const padR = 16;
  const padT = 16;
  const padB = 26;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;

  const maxCum = Math.max(100, ...series.map((d) => d.cumulativeExpenseRon));
  const maxDaily = Math.max(50, ...series.map((d) => d.expenseRon));

  const points = series.map((d, i) => {
    const x = padL + (i / Math.max(1, series.length - 1)) * chartW;
    const y = padT + chartH - (d.cumulativeExpenseRon / maxCum) * chartH;
    return { x, y, d };
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${
    padT + chartH
  } L ${points[0].x.toFixed(1)} ${padT + chartH} Z`;

  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-48">
        {[0, 0.5, 1].map((tick) => {
          const y = padT + chartH * (1 - tick);
          const val = Math.round(maxCum * tick);
          return (
            <g key={tick}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                className="stroke-slate-200 dark:stroke-slate-800"
                strokeDasharray="3 3"
              />
              <text x={padL - 8} y={y + 4} textAnchor="end" className="fill-slate-400 dark:fill-slate-500 text-[10px]">
                {val >= 1000 ? `${(val / 1000).toFixed(1)}k` : val}
              </text>
            </g>
          );
        })}

        {/* Daily expense bars */}
        {series.map((d, i) => {
          if (d.expenseRon <= 0) return null;
          const x = padL + (i / Math.max(1, series.length - 1)) * chartW;
          const h = (d.expenseRon / maxDaily) * (chartH * 0.45);
          return (
            <rect
              key={d.date}
              x={x - 3}
              y={padT + chartH - h}
              width={6}
              height={Math.max(2, h)}
              rx={2}
              className="fill-slate-300 dark:fill-slate-700"
            />
          );
        })}

        <path d={areaPath} className="fill-indigo-500 dark:fill-indigo-400" fillOpacity="0.14" />
        <path d={linePath} fill="none" className="stroke-indigo-500 dark:stroke-indigo-400" strokeWidth="2.5" strokeLinejoin="round" />

        {points
          .filter((_, i) => i === 0 || i === Math.floor(points.length / 2) || i === points.length - 1)
          .map((p) => (
            <text
              key={p.d.date}
              x={p.x}
              y={height - 6}
              textAnchor="middle"
              className="fill-slate-400 dark:fill-slate-500 text-[10px]"
            >
              {p.d.date.slice(5)}
            </text>
          ))}
      </svg>
      <div className="mt-1 flex gap-4 text-xs text-slate-500 dark:text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-4 bg-indigo-500 dark:bg-indigo-400 inline-block" /> Cumulative Spending (RON)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 bg-slate-300 dark:bg-slate-700 inline-block rounded-xs" /> Daily Spend Bars
        </span>
      </div>
    </div>
  );
}
