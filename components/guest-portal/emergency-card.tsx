"use client"

// Emergency reporting. Always on the page, with or without a verified number.

import { useState } from "react"
import { CALL_NOW, EMERGENCY_PHONE, EMERGENCY_TYPES, TEAM_PHONE } from "@/lib/guests/emergency-types"

export function EmergencyCard({ reservationId }: { reservationId: string }) {
  const [open, setOpen] = useState(false)
  const [type, setType] = useState("")
  const [details, setDetails] = useState("")
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState("")
  const [error, setError] = useState("")

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!type || busy) return
    setBusy(true)
    setError("")
    try {
      const res = await fetch(`/api/stay/${reservationId}/emergency`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, details }),
      })
      const data = await res.json().catch(() => null)
      if (res.ok) setDone(data?.message || CALL_NOW)
      else setError(data?.error || CALL_NOW)
    } catch {
      setError(`Failed to connect. ${CALL_NOW}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="bg-white rounded-2xl p-5 shadow-sm border border-red-200">
      <h3 className="font-semibold text-gray-900">Emergency?</h3>
      <p className="text-sm text-gray-600 mt-1">{CALL_NOW}</p>
      <div className="flex gap-2 mt-3">
        <a href={`tel:${EMERGENCY_PHONE}`} className="flex-1 py-2.5 rounded-xl bg-red-600 text-white text-center font-semibold text-sm">Call {EMERGENCY_PHONE}</a>
        <a href={`tel:${TEAM_PHONE}`} className="flex-1 py-2.5 rounded-xl bg-gray-900 text-white text-center font-semibold text-sm">Call our team</a>
      </div>
      {done ? (
        <p role="status" className="mt-3 text-sm font-medium text-gray-900">{done}</p>
      ) : open ? (
        <form onSubmit={submit} className="mt-3 space-y-2">
          <select value={type} onChange={(e) => setType(e.target.value)} required aria-label="What is happening" className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-900">
            <option value="">What is happening?</option>
            {Object.entries(EMERGENCY_TYPES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <textarea value={details} onChange={(e) => setDetails(e.target.value)} maxLength={500} rows={2} placeholder="Anything we should know (optional)" className="w-full rounded-xl border border-gray-200 px-3 py-2 text-sm text-gray-900" />
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <button type="submit" disabled={busy || !type} className="w-full py-2.5 rounded-xl bg-red-600 text-white font-semibold text-sm disabled:opacity-60">
            {busy ? "Sending..." : "Send emergency report"}
          </button>
        </form>
      ) : (
        <button type="button" onClick={() => setOpen(true)} className="mt-3 w-full py-2.5 rounded-xl border border-red-300 text-red-700 font-semibold text-sm">
          Report an emergency
        </button>
      )}
    </div>
  )
}
