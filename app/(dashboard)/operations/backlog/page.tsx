import Link from "next/link"
import { requireAdminPage } from "@/lib/auth/guard"
import { getTranslator } from "@/lib/i18n/server"
import { getBacklog } from "@/lib/operations/backlog"

export const dynamic = "force-dynamic"
export const metadata = { title: "Backlog | Hospitality OS", description: "Overdue work and why it has piled up" }

const day = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })
const words = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ")

// Read-only: everything is changed on the pages it links to, one item at a time.
export default async function BacklogPage() {
  await requireAdminPage("/operations/backlog")
  const tr = await getTranslator()
  const { stays, cleaning, tickets, notifications } = await getBacklog()
  const yes = (v: boolean) => (v ? tr("Yes") : tr("No"))

  return (
    <div className="flex w-full flex-col gap-6 pb-6">
      <div className="flex flex-col gap-1.5">
        <h1 className="text-xl font-bold tracking-tight sm:text-2xl">{tr("Backlog")}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">{tr("Overdue work and why it has piled up. Nothing can be changed here.")}</p>
      </div>

      <Section
        title={tr("Guests not checked out")} count={stays.length} link={{ href: "/reservations", label: tr("Reservations") }}
        note={tr("The OS checks guests in by itself, but only staff can check them out. Check Out also gives loyalty points and can send messages, so ask the admin before closing old stays.")}
        head={[tr("Property"), tr("Unit"), tr("Checkout"), tr("Days past"), tr("Later stay began"), tr("Cleaning")]}
        rows={stays.map((s) => ({ key: s.reservationId, cells: [s.property, s.unit, day(s.checkOut), s.daysPast, yes(s.laterStayBegan), { none: tr("No task"), open: tr("Not done"), done: tr("Done") }[s.cleaning]] }))}
      />
      <Section
        title={tr("Overdue cleaning")} count={cleaning.reduce((n, c) => n + c.overdue, 0)} link={{ href: "/operations", label: tr("Operations") }}
        note={tr("A cleaning stays open until someone presses Start and then Complete. Where a later stay has begun, the room was probably cleaned but not marked.")}
        head={[tr("Property"), tr("Overdue"), tr("Not started"), tr("Nobody assigned"), tr("Later stay began")]}
        rows={cleaning.map((c) => ({ key: c.property, cells: [c.property, c.overdue, c.notStarted, c.unassigned, c.laterStay] }))}
      />
      <Section
        title={tr("Overdue tickets")} count={tickets.length} link={{ href: "/operations", label: tr("Operations") }}
        head={[tr("Place"), tr("Type"), tr("Status"), tr("Assigned to"), tr("Opened"), tr("Was due")]}
        rows={tickets.map((t) => ({ key: t.id, cells: [t.place, words(t.category), words(t.status), t.assignee ?? tr("Nobody"), day(t.createdAt), day(t.slaDeadline)] }))}
      />
      <Section
        title={tr("Unread alerts")} count={notifications.reduce((n, x) => n + x.unread, 0)} link={{ href: "/inbox", label: tr("Inbox") }}
        note={tr("Opening a conversation, finishing a cleaning or closing a ticket now clears its alert.")}
        head={[tr("Type"), tr("Unread"), tr("Oldest")]}
        rows={notifications.map((n) => ({ key: n.type, cells: [words(n.type), n.unread, day(n.oldest)] }))}
      />
    </div>
  )
}

function Section({ title, count, note, link, head, rows }: {
  title: string
  count: number
  note?: string
  link: { href: string; label: string }
  head: string[]
  rows: { key: string; cells: (string | number)[] }[]
}) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-semibold">
          {title} <span className="text-muted-foreground">({count})</span>
        </h2>
        <Link href={link.href} className="text-sm font-medium underline underline-offset-4">{link.label}</Link>
      </div>
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      {rows.length > 0 && (
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-card text-muted-foreground">
              <tr>{head.map((h) => <th key={h} scope="col" className="py-2 pr-4 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-t">
                  {r.cells.map((c, i) => <td key={i} className="py-2 pr-4">{c}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
