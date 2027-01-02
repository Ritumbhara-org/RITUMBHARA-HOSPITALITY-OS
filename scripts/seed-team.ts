// Adds team members. Names and numbers are private and are never kept in this repository: they are read from
// private/team.json (git-ignored) or the file named in TEAM_FILE. Format: scripts/examples/team.example.json.
// For one person, use the Team page instead. Dry run by default; see scripts/lib/guard.ts.
import { readPrivateJson, runGuarded, type GuardedPrisma } from "./lib/guard"

interface Member {
  propertySlug: string
  name: string
  role: string
  department: string
  phone: string
  whatsappNumber: string
}

async function plan(prisma: GuardedPrisma) {
  const members = readPrivateJson<Member[]>("TEAM_FILE", "private/team.json")
  const [properties, existing] = await Promise.all([
    prisma.property.findMany({ select: { id: true, slug: true } }),
    prisma.teamMember.findMany({ select: { propertyId: true, whatsappNumber: true } }),
  ])
  const rows = members.map(({ propertySlug, ...m }) => ({ ...m, propertyId: properties.find((p) => p.slug === propertySlug)?.id ?? "" }))
  const known = new Set(existing.map((e) => `${e.propertyId} ${e.whatsappNumber}`))
  return {
    unknownProperty: rows.filter((r) => !r.propertyId).length,
    add: rows.filter((r) => r.propertyId && !known.has(`${r.propertyId} ${r.whatsappNumber}`)),
    total: rows.length,
  }
}

void runGuarded(
  { name: "seed-team", effect: "adds the people in the private file who are not in the team yet", remote: true },
  {
    preview: async (prisma) => {
      const { total, add, unknownProperty } = await plan(prisma)
      return { inFile: total, toAdd: add.length, unknownProperty }
    },
    apply: async (prisma) => {
      const { add, unknownProperty } = await plan(prisma)
      if (unknownProperty) throw new Error("some property slugs in the file do not exist, so nobody was added")
      await prisma.teamMember.createMany({ data: add })
    },
  },
)
