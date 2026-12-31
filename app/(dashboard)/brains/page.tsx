import { BrainsClient } from "@/components/brains/brains-client"
import { requireAdminPage } from "@/lib/auth/guard"
import { loadAuto } from "@/lib/brain/auto"
import { loadBrains } from "@/lib/brain/service"
import { translate } from "@/lib/i18n/core"
import { getLang } from "@/lib/i18n/server"

export const metadata = { title: "Unit Brains | Ritumbhara Hospitality OS" }
export const dynamic = "force-dynamic"
export const maxDuration = 60

export default async function BrainsPage() {
  await requireAdminPage("/brains")
  const [data, auto, lang] = await Promise.all([loadBrains().catch((e) => { console.error("[brain] page:", (e as Error)?.name); return null }), loadAuto(), getLang()])
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-5 pb-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight sm:text-2xl">{translate(lang, "Unit Brains")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{translate(lang, "Each unit's assistant answers only from facts you approve. When it doesn't know, it says so and asks you.")}</p>
      </div>
      {!data ? <p role="alert" className="text-sm text-destructive">{translate(lang, "Couldn't load this page. Reload to try again.")}</p>
        : !data.ready ? <p className="rounded-xl border border-border p-4 text-sm">{translate(lang, "Unit Brains is not set up yet: its database tables are missing.")}</p>
        : <BrainsClient data={data} auto={auto} />}
    </div>
  )
}
