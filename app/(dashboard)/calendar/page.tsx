import { CalendarClient } from "@/components/calendar/calendar-client"
import { requireAdminPage } from "@/lib/auth/guard"
import { calendarEditEnabled } from "@/lib/hostex/calendar-edit"
import { loadCalendar } from "@/lib/hostex/calendar-live"
import { addDays } from "@/lib/hostex/calendar-plan"
import { istDay } from "@/lib/hostex/map"

// Server actions called from this page read and write Hostex, which can take a while for many units.
export const maxDuration = 60

export default async function CalendarPage() {
  await requireAdminPage("/calendar")
  const today = istDay(new Date())
  return <CalendarClient initial={await loadCalendar(today, addDays(today, 13))} canEdit={calendarEditEnabled()} />
}
