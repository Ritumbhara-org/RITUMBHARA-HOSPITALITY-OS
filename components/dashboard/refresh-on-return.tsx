"use client"

import { useEffect, useRef } from "react"
import { useRouter } from "next/navigation"

const STALE_MS = 60_000

// The dashboard is often left open overnight, or in the installed phone app. Coming back to it loads today's numbers.
export function RefreshOnReturn() {
  const router = useRouter()
  const loadedAt = useRef(0)

  useEffect(() => {
    loadedAt.current = Date.now()
    const onReturn = () => {
      if (document.visibilityState !== "visible" || Date.now() - loadedAt.current < STALE_MS) return
      loadedAt.current = Date.now()
      router.refresh()
    }
    document.addEventListener("visibilitychange", onReturn)
    window.addEventListener("focus", onReturn)
    return () => {
      document.removeEventListener("visibilitychange", onReturn)
      window.removeEventListener("focus", onReturn)
    }
  }, [router])

  return null
}
