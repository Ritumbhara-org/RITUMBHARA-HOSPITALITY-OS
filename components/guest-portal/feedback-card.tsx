"use client"

import { useState } from "react"
import { toast } from "sonner"
import { Star } from "lucide-react"

// Post-checkout feedback on the guest portal. Shown only when the server says it is open for this booking.
export function FeedbackCard({ reservationId, initialState }: { reservationId: string; initialState: "open" | "submitted" }) {
  const [state, setState] = useState(initialState)
  const [rating, setRating] = useState<number | null>(null)
  const [text, setText] = useState("")
  const [sending, setSending] = useState(false)
  const [notice, setNotice] = useState("")

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (text.trim().length < 3 || sending) return
    setSending(true)
    try {
      const res = await fetch(`/api/stay/${reservationId}/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, rating }),
      })
      if (res.status === 409) setNotice((await res.json().catch(() => null))?.error || "")
      if (res.ok || res.status === 409) setState("submitted")
      else toast.error((await res.json().catch(() => null))?.error || "Could not send your feedback.")
    } catch {
      toast.error("Could not send your feedback.")
    } finally {
      setSending(false)
    }
  }

  if (state === "submitted") {
    return (
      <div className="bg-white rounded-3xl p-5 shadow-sm border border-gray-100 text-center">
        <p className="font-semibold text-gray-900">{notice || "Thank you for your feedback."}</p>
      </div>
    )
  }

  return (
    <form onSubmit={submit} className="bg-white rounded-3xl p-5 shadow-sm border border-gray-100 space-y-3">
      <h2 className="font-semibold text-gray-900">How was your stay?</h2>
      <div className="flex gap-1" role="radiogroup" aria-label="Rating">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={rating === n} aria-label={`${n} out of 5`} onClick={() => setRating(n)} className="p-1">
            <Star className={`h-7 w-7 ${rating && n <= rating ? "fill-amber-400 text-amber-400" : "text-gray-300"}`} />
          </button>
        ))}
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={2000}
        rows={4}
        required
        placeholder="Tell us what went well and what we can do better"
        className="w-full rounded-2xl border border-gray-200 p-3 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-rose-500/30"
      />
      <button type="submit" disabled={sending || text.trim().length < 3} className="w-full rounded-2xl bg-gray-900 py-3 text-sm font-semibold text-white disabled:opacity-50">
        {sending ? "Sending..." : "Share Feedback"}
      </button>
    </form>
  )
}
