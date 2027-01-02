// Writes guides, contacts and entry details to the units. The data is private and is never kept in this repository:
// it is read from private/unit-guides.json (git-ignored) or the file named in UNIT_GUIDES_FILE.
// Format: scripts/examples/unit-guides.example.json. For one unit, use the Units page instead.
// Dry run by default; a remote database needs the extra confirmations in scripts/lib/guard.ts.
import { readPrivateJson, runGuarded, type GuardedPrisma } from "./lib/guard"

interface UnitGuide {
  propertySlug: string
  unitIdentifier: string // a whole word of the unit's name, e.g. "101"
  gateAccessCode?: string
  doorLockCode?: string
  checkInGuide: string
  checkOutGuide: string
  googleMapsUrl: string
  emergencyContacts: string
}

const load = () => readPrivateJson<UnitGuide[]>("UNIT_GUIDES_FILE", "private/unit-guides.json")
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

async function match(prisma: GuardedPrisma) {
  const units = await prisma.unit.findMany({ select: { id: true, name: true, property: { select: { slug: true } } } })
  return load().map((guide) => {
    const word = new RegExp(`(^|\\s)${escape(guide.unitIdentifier)}($|\\s)`, "i")
    const found = units.filter((u) => u.property.slug === guide.propertySlug && word.test(u.name))
    return { guide, unit: found.length === 1 ? found[0] : null }
  })
}

void runGuarded(
  { name: "seed-unit-guides", effect: "overwrites guides, contacts and entry details of the units in the private file", remote: true },
  {
    preview: async (prisma) => {
      const rows = await match(prisma)
      return { inFile: rows.length, unitsFound: rows.filter((r) => r.unit).length, notFoundOrAmbiguous: rows.filter((r) => !r.unit).length }
    },
    apply: async (prisma) => {
      const rows = await match(prisma)
      if (rows.some((r) => !r.unit)) throw new Error("some units in the file were not found, so nothing was changed")
      await prisma.$transaction(
        rows.map(({ guide, unit }) =>
          prisma.unit.update({
            where: { id: unit!.id },
            data: {
              // Left out of the file = left as it is.
              ...(guide.gateAccessCode === undefined ? {} : { gateAccessCode: guide.gateAccessCode || null }),
              ...(guide.doorLockCode === undefined ? {} : { doorLockCode: guide.doorLockCode || null }),
              checkInGuide: guide.checkInGuide,
              checkOutGuide: guide.checkOutGuide,
              emergencyContacts: guide.emergencyContacts,
              googleMapsUrl: guide.googleMapsUrl,
            },
          }),
        ),
      )
    },
  },
)
