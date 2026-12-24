"use client"

import { useEffect } from "react"
import { useRouter } from "next/navigation"

const STALE_MS = 60_000
const PROBE_TIMEOUT_MS = 5_000

interface ReturnDeps {
  now: () => number
  isVisible: () => boolean
  isOnline: () => boolean
  canReachServer: () => Promise<boolean>
  refresh: () => void
}

// A refresh that fails replaces the whole page with an offline screen, so it only starts once the server has answered.
// When it does not, nothing changes on screen and the next return tries again.
export function createReturnHandler({ now, isVisible, isOnline, canReachServer, refresh }: ReturnDeps) {
  let loadedAt = now()
  let checking = false
  return async () => {
    if (checking || !isVisible() || now() - loadedAt < STALE_MS || !isOnline()) return
    checking = true
    try {
      if (!(await canReachServer()) || !isVisible() || !isOnline()) return
      loadedAt = now()
      refresh()
    } finally {
      checking = false
    }
  }
}

// "Online" only means the phone has a network, not that it works. This asks for a small static file, never cached.
export async function canReachServer(): Promise<boolean> {
  try {
    const res = await fetch("/offline.html", { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
    return res.ok
  } catch {
    return false
  }
}

// The dashboard is often left open overnight, or in the installed phone app. Coming back to it loads today's numbers.
export function RefreshOnReturn() {
  const router = useRouter()

  useEffect(() => {
    const onReturn = createReturnHandler({
      now: Date.now,
      isVisible: () => document.visibilityState === "visible",
      isOnline: () => navigator.onLine,
      canReachServer,
      refresh: () => router.refresh(),
    })
    document.addEventListener("visibilitychange", onReturn)
    window.addEventListener("focus", onReturn)
    return () => {
      document.removeEventListener("visibilitychange", onReturn)
      window.removeEventListener("focus", onReturn)
    }
  }, [router])

  return null
}
