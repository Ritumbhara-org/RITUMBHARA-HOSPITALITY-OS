// Stays still CHECKED_IN after checkout. Without flags it only shows them, without guest details.
//
//   npx tsx scripts/reconcile-stays.ts --out=private/stays.csv      preview, also saved for staff to review
//   ... --ids=private/confirmed.txt --by="Name"                     what closing the confirmed ones would do
//   ... --ids=private/confirmed.txt --by="Name" --apply --confirm=reconcile-stays     closes exactly those
//   ... --undo=<batch> --by="Name" --apply --confirm=reconcile-stays                  puts a batch back
//
// A remote database needs more confirmations (scripts/lib/guard.ts) and the owner's approval first.
import fs from "node:fs"
import { closeStays, previewStaleStays, undoStays } from "../lib/reservations/stale-stays"
import { runGuarded } from "./lib/guard"

const value = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? ""
const ids = () => (value("ids") ? fs.readFileSync(value("ids"), "utf8").split(/\s+/).filter(Boolean) : [])

void runGuarded(
  { name: "reconcile-stays", effect: "marks confirmed stays CHECKED_OUT with loyalty on hold: no messages, points, room or task changes", remote: true },
  {
    preview: async (prisma) => {
      const stays = await previewStaleStays(prisma)
      console.table(stays.map(({ checkOut, ...s }) => ({ ...s, checkOut: checkOut.toISOString().slice(0, 10) })))
      if (value("out")) {
        const head = "reservationId,property,unit,checkOut,daysPast,laterStayBegan,hasPhone,hasPoints,cleaning"
        fs.writeFileSync(value("out"), [head, ...stays.map((s) => [s.reservationId, s.property, s.unit, s.checkOut.toISOString().slice(0, 10), s.daysPast, s.laterStayBegan, s.hasPhone, s.hasPoints, s.cleaning].join(","))].join("\n") + "\n")
      }
      const chosen = new Set(ids())
      const known = stays.filter((s) => chosen.has(s.reservationId))
      return {
        pastCheckout: stays.length,
        laterStayBegan: stays.filter((s) => s.laterStayBegan).length,
        inYourList: chosen.size,
        wouldClose: known.filter((s) => !s.hasPoints).length,
        wouldSkip: chosen.size - known.filter((s) => !s.hasPoints).length,
      }
    },
    apply: async (prisma) => {
      if (!value("by")) throw new Error("add --by= with the name of the person who confirmed the list")
      if (value("undo")) return console.log(await undoStays(prisma, value("undo"), value("by")))
      if (!ids().length) throw new Error("add --ids= with a file of confirmed booking ids; there is no option to close all of them")
      const result = await closeStays(prisma, ids(), value("by"))
      console.log(`Batch ${result.batch}: ${result.closed.length} closed, ${result.skipped.length} skipped`)
      if (result.skipped.length) console.table(result.skipped)
    },
  },
)
