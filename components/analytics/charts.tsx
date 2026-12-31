"use client"

import { useState } from "react"

export interface Bar { key: string; label: string; value: number | null; /** Shown when the bar is touched or focused. */ detail: string; muted?: boolean }

/** One measure, one hue. The selected bar's exact figures sit above the plot, so touch, mouse and keyboard all work. */
export function Columns({ bars, format, max: fixedMax, name }: { bars: Bar[]; format: (n: number) => string; max?: number; name: string }) {
  const [on, setOn] = useState<string | null>(null)
  const picked = bars.find((b) => b.key === on)
  const max = fixedMax ?? Math.max(1, ...bars.map((b) => b.value ?? 0))
  const every = Math.ceil(bars.length / 7)
  return (
    <figure className="min-w-0" aria-label={name}>
      <p className="min-h-10 text-sm text-muted-foreground tabular-nums sm:min-h-5" aria-live="polite">{picked ? picked.detail : name}</p>
      <div className="mt-2 flex gap-2">
        <div className="flex h-44 flex-col justify-between text-right text-[11px] leading-none text-muted-foreground tabular-nums" aria-hidden><span>{format(max)}</span><span>{format(max / 2)}</span><span>{format(0)}</span></div>
        <div className="min-w-0 flex-1">
          <div className="relative flex h-44 items-end gap-0.5 border-b border-border" onMouseLeave={() => setOn(null)}>
            <span className="absolute inset-x-0 top-0 border-t border-border/60" aria-hidden /><span className="absolute inset-x-0 top-1/2 border-t border-border/60" aria-hidden />
            {bars.map((b) => (
              <button key={b.key} type="button" aria-label={b.detail} onMouseEnter={() => setOn(b.key)} onFocus={() => setOn(b.key)} onClick={() => setOn(b.key)} className="group relative flex h-full min-w-0 flex-1 items-end justify-center outline-none">
                <span className={`block w-full max-w-6 rounded-t-[4px] group-focus-visible:ring-2 group-focus-visible:ring-ring ${b.muted ? "bg-(--chart-1)/40" : "bg-(--chart-1)"} ${on && on !== b.key ? "opacity-50" : ""}`} style={{ height: `${Math.min(100, ((b.value ?? 0) / max) * 100)}%` }} />
              </button>
            ))}
          </div>
          <div className="mt-1.5 flex gap-0.5 text-[11px] text-muted-foreground" aria-hidden>
            {bars.map((b, i) => <span key={b.key} className="relative h-4 min-w-0 flex-1">{i % every === 0 && <span className={`absolute whitespace-nowrap ${bars.length > 13 ? "left-0" : "left-1/2 -translate-x-1/2"}`}>{b.label}</span>}</span>)}
          </div>
        </div>
      </div>
    </figure>
  )
}

/** Shares of a whole, longest names first readable: label, bar, value. */
export function ShareRows({ rows }: { rows: { key: string; label: string; share: number; value: string }[] }) {
  const max = Math.max(0.01, ...rows.map((r) => r.share))
  return (
    <ul className="flex flex-col gap-3">
      {rows.map((r) => (
        <li key={r.key}>
          <div className="flex justify-between gap-3 text-sm"><span className="min-w-0 truncate">{r.label}</span><span className="shrink-0 tabular-nums">{r.value}</span></div>
          <div className="mt-1 h-2 rounded-[4px] bg-muted"><div className="h-full rounded-[4px] bg-(--chart-1)" style={{ width: `${(r.share / max) * 100}%` }} /></div>
        </li>
      ))}
    </ul>
  )
}
