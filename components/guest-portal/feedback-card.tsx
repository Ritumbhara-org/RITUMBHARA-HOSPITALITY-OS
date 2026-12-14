"use client"

import { useState } from "react"
import { toast } from "sonner"
import { Star } from "lucide-react"

// Post-checkout feedback on the guest portal. Shown only when the server says it is open for this booking.
export function FeedbackCard({ reservationId, initialState }: { reservationId: string; initialState: "open" | "submitted" }) {
  const [state, setState] = useState(initialState)
  // After the first message the guest can add to it or correct it. What was sent before is never shown.
  const [writingMore, setWritingMore] = useState(false)
  const [kind, setKind] = useState<"addition" | "correction">("addition")
  const [rating, setRating] = useState<number | null>(null)
  const [text, setText] = useState("")
  const [sending, setSending] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (text.trim().length < 3 || sending) return
    setSending(true)
    try {
      const res = await fetch(`/api/stay/${reservationId}/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, rating, kind: state === "submitted" ? kind : undefined }),
      })
      if (res.ok) {
        setState("submitted")
        setWritingMore(false)
        setText("")
        setRating(null)
        setKind("addition")
      } else toast.error((await res.json().catch(() => null))?.error || "Could not send your feedback.")
    } catch {
      toast.error("Could not send your feedback.")
    } finally {
      setSending(false)
    }
  }

  if (state === "submitted" && !writingMore) {
    return (
      <div className="bg-white rounded-3xl p-5 shadow-sm border border-gray-100 text-center">
        <p className="font-semibold text-gray-900">Thank you. We have feedback for this stay.</p>
        <button type="button" onClick={() => setWritingMore(true)} className="mt-2 text-sm font-semibold text-rose-600">
          Add or correct something
        </button>
      </div>
    )
  }

  return (
    <form onSubmit={submit} className="bg-white rounded-3xl p-5 shadow-sm border border-gray-100 space-y-3">
      <h2 className="font-semibold text-gray-900">{state === "submitted" ? "Add or correct your feedback" : "How was your stay?"}</h2>
      {state === "submitted" && (
        <div className="flex gap-4 text-sm text-gray-900">
          {(["addition", "correction"] as const).map((k) => (
            <label key={k} className="flex items-center gap-1.5">
              <input type="radio" name="feedback-kind" checked={kind === k} onChange={() => setKind(k)} />
              {k === "addition" ? "Add more" : "Correct what was sent"}
            </label>
          ))}
        </div>
      )}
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
        {sending ? "Sending..." : state === "submitted" ? "Send" : "Share Feedback"}
      </button>
    </form>
  )
}
