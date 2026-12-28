import { ImplementationLogLink, MonthlyAudits } from "@/components/audits/monthly-audits"
import { requireAdminPage } from "@/lib/auth/guard"
import { getTranslator } from "@/lib/i18n/server"
import { AuditClient } from "./audit-client"

export const metadata = {
  title: "Website SEO Audit | Hospitality OS",
  description: "Audit a website's SEO and get a prioritized action plan",
}

export default async function SeoAuditPage() {
  await requireAdminPage("/seo-audit")
  const tr = await getTranslator()
  return (
    <>
      <AuditClient />
      <section aria-labelledby="monthly-seo" className="flex w-full flex-col gap-4 border-t border-border/60 pt-5 pb-6 sm:gap-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 id="monthly-seo" className="text-lg font-semibold tracking-tight">{tr("Monthly SEO audits")}</h2>
            <p className="text-sm text-muted-foreground">{tr("Our own website, checked every month.")}</p>
          </div>
          <ImplementationLogLink />
        </div>
        <MonthlyAudits agent="SEO" />
      </section>
    </>
  )
}
