// Costs that are the same every month. PURE: no database, no clock. They are worked out when read, so a month needs no run.

import { NOT_COUNTED, type Cost } from "./money"

/** Months are "YYYY-MM"; until is the last month it applies to, null while it goes on. */
export interface FixedCost { id: string; category: string; /** For all its units together. */ amount: number; unitIds: string[]; from: string; until: string | null; note: string | null }

export function nextMonth(m: string, by = 1): string {
  const [y, n] = m.split("-").map(Number)
  const at = y * 12 + (n - 1) + by
  return `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}`
}

/** One cost per unit per month, up to the current month. The paise left over by an equal split go to the first units. */
export function expandFixed(fixed: FixedCost[], currentMonth: string): Cost[] {
  return fixed.flatMap((f) => {
    const out: Cost[] = []
    const total = Math.round(f.amount * 100)
    const base = Math.floor(total / f.unitIds.length)
    const extra = total - base * f.unitIds.length
    for (let m = f.from; m <= currentMonth && (f.until === null || m <= f.until); m = nextMonth(m)) {
      f.unitIds.forEach((u, i) => out.push({ id: `fixed-${f.id}-${m}-${u}`, month: m, category: f.category, amount: (base + (i < extra ? 1 : 0)) / 100, unitIds: [u], note: f.note, source: "fixed" }))
    }
    return out
  })
}

/** Units whose fixed cost was also entered another way in that month, so it may be counted twice. */
export function enteredTwice(costs: Cost[], month: string): { category: string; unitIds: string[] }[] {
  const own = costs.filter((c) => c.month === month && c.category !== NOT_COUNTED)
  const found = new Map<string, Set<string>>()
  for (const f of own.filter((c) => c.source === "fixed")) {
    if (own.some((c) => c.id !== f.id && c.category === f.category && c.unitIds.includes(f.unitIds[0]))) found.set(f.category, (found.get(f.category) ?? new Set()).add(f.unitIds[0]))
  }
  return [...found].map(([category, ids]) => ({ category, unitIds: [...ids] }))
}
