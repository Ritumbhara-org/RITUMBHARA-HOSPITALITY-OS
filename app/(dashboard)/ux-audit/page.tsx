import { MonitorSmartphone } from "lucide-react"
import { ImplementationLogLink, MonthlyAudits, OutsideLink } from "@/components/audits/monthly-audits"
import { requireAdminPage } from "@/lib/auth/guard"
import { getTranslator } from "@/lib/i18n/server"

export const metadata = {
  title: "Website UX Audit | Hospitality OS",
  description: "Monthly UX audit of the website: score, issues, recommendations and history",
}

// The standalone app, for starting an audit by hand and seeing its evidence and screenshots.
const UX_AGENT_URL = "https://website-ux-conversion-agent-server.vercel.app/"

export default async function UxAuditPage() {
  await requireAdminPage("/ux-audit")
  const tr = await getTranslator()
  return (
    <div className="flex w-full flex-col gap-4 pb-6 sm:gap-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex flex-col gap-1.5">
          <h1 className="flex items-center gap-2.5 text-xl font-bold tracking-tight sm:text-2xl">
            <div className="rounded-xl bg-gradient-to-br from-violet-500 to-indigo-600 p-2 shadow-lg shadow-violet-500/20">
              <MonitorSmartphone className="h-5 w-5 text-white" aria-hidden />
            </div>
            {tr("Website UX Audit")}
          </h1>
          <p className="max-w-2xl text-sm text-muted-foreground sm:ml-[44px]">
            {tr("How easy the website is to use and book from. Checked by the UX Agent every month.")}
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <OutsideLink href={UX_AGENT_URL}>{tr("Open UX Agent")}</OutsideLink>
          <ImplementationLogLink />
        </div>
      </div>
      <MonthlyAudits agent="UX" />
    </div>
  )
}
