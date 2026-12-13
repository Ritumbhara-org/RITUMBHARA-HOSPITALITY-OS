"use client"

// Proves the viewer holds the booking's phone: Wi-Fi and rewards are shown only after this.

import { useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { TEAM_PHONE } from "@/lib/guests/emergency-types"

export function VerifyCard({ reservationId }: { reservationId: string }) {
  const router = useRouter()
  const [sentTo, setSentTo] = useState("")
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)

  const call = async (step: "request" | "confirm", body?: object) => {
    setBusy(true)
    try {
      const res = await fetch(`/api/stay/${reservationId}/verify/${step}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
      })
      const data = await res.json()
      if (!res.ok) toast.error(data.error || "That didn't work. Please try again.")
      return res.ok ? data : null
    } catch {
      toast.error("Failed to connect.")
      return null
    } finally {
      setBusy(false)
    }
  }

  return (
    <div id="verify" className="bg-white rounded-2xl p-5 shadow-sm border border-gray-100">
      <h3 className="font-semibold text-gray-900">Verify your number</h3>
      <p className="text-sm text-gray-600 mt-1">
        {sentTo ? `Enter the code we sent to ${sentTo} on WhatsApp.` : "To raise requests and see Wi-Fi and rewards, we'll send a code on WhatsApp to the number on this booking."}
      </p>
      {sentTo ? (
        <form
          className="mt-3 flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault()
            if (await call("confirm", { code })) router.refresh()
          }}
        >
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            aria-label="6-digit code"
            className="flex-1 min-w-0 px-4 py-2.5 rounded-xl border border-gray-200 text-sm"
          />
          <button type="submit" disabled={busy || code.length !== 6} className="px-5 rounded-xl bg-[#5c0a20] text-white font-semibold text-sm disabled:opacity-60">
            Verify
          </button>
        </form>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            const data = await call("request")
            if (data) setSentTo(data.sentTo)
          }}
          className="mt-3 w-full py-2.5 rounded-xl bg-[#5c0a20] text-white font-semibold text-sm disabled:opacity-60"
        >
          {busy ? "Sending..." : "Send code"}
        </button>
      )}
      <p className="text-xs text-gray-500 mt-3">
        Can&apos;t get the code? <a href={`tel:${TEAM_PHONE}`} className="underline">Call our team</a> and we&apos;ll raise the request for you.
      </p>
    </div>
  )
}
