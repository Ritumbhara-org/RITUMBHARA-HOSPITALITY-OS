export const inr = (n: number | null) => (n === null ? "–" : (Math.round(n) < 0 ? "−₹" : "₹") + Math.abs(Math.round(n)).toLocaleString("en-IN"))
export const pct = (n: number | null, digits = 0) => (n === null ? "–" : `${(n * 100).toFixed(digits)}%`)

export function Section({ title, note, children, action }: { title: string; note?: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0"><h2 className="font-semibold">{title}</h2>{note && <p className="mt-0.5 text-sm text-muted-foreground">{note}</p>}</div>
        {action}
      </div>
      {children}
    </section>
  )
}


export function saveCsv(name: string, rows: (string | number)[][]) {
  // A leading = + - @ would run as a formula in Excel. Plain negative numbers are safe.
  const cell = (c: string | number) => `"${String(typeof c === "string" && /^[=+\-@]/.test(c) && !/^-[\d.]+$/.test(c) ? "'" + c : c).replace(/"/g, '""')}"`
  const url = URL.createObjectURL(new Blob(["\uFEFF" + rows.map((x) => x.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }))
  const a = document.createElement("a")
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
