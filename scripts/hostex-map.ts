// Links Hostex properties to OS units (Unit.hostexPropertyId).
//
//   npx tsx scripts/hostex-map.ts                 -> lists Hostex properties, current links and suggested matches
//   npx tsx scripts/hostex-map.ts --apply         -> saves the suggested matches for units not linked yet
//   npx tsx scripts/hostex-map.ts --set <hostexPropertyId>=<unitId> [...]   -> sets links by hand
//   npx tsx scripts/hostex-map.ts --unset <unitId>
//
// Needs DATABASE_URL and HOSTEX_ACCESS_TOKEN in the environment (e.g. `vercel env pull .env.local`).

import { prisma } from "../lib/prisma"
import { listProperties } from "../lib/hostex/client"

const norm = (s: string) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "")

async function main() {
  const args = process.argv.slice(2)
  if (args[0] === "--unset") {
    await prisma.unit.update({ where: { id: args[1] }, data: { hostexPropertyId: null } })
    console.log("Unlinked unit", args[1])
    return
  }
  if (args[0] === "--set") {
    for (const pair of args.slice(1)) {
      const [hid, unitId] = pair.split("=")
      await prisma.unit.update({ where: { id: unitId }, data: { hostexPropertyId: Number(hid) } })
      console.log(`Linked Hostex ${hid} -> unit ${unitId}`)
    }
    return
  }

  const [hostex, units] = await Promise.all([
    listProperties(),
    prisma.unit.findMany({ select: { id: true, name: true, hostexPropertyId: true, property: { select: { name: true } } } }),
  ])
  const linked = new Map(units.filter((u) => u.hostexPropertyId).map((u) => [u.hostexPropertyId!, u]))
  const suggestions: { hid: number; unitId: string }[] = []

  console.log(`\nHostex properties (${hostex.length}):\n`)
  for (const p of hostex) {
    const channels = p.channels.map((c) => c.channel_type).join(", ")
    const current = linked.get(p.id)
    let line = `  ${p.id}  ${p.title}  [${channels}]`
    if (current) line += `\n      LINKED -> ${current.property.name} / ${current.name} (${current.id})`
    else {
      const t = norm(p.title)
      const match = units.find((u) => !u.hostexPropertyId && norm(u.name).length >= 3 && (t.includes(norm(u.name)) || norm(u.name).includes(t)))
      if (match) {
        suggestions.push({ hid: p.id, unitId: match.id })
        line += `\n      suggest -> ${match.property.name} / ${match.name} (${match.id})`
      } else line += `\n      not linked (use --set ${p.id}=<unitId>)`
    }
    console.log(line)
  }
  console.log(`\nOS units not linked:`)
  for (const u of units.filter((u) => !u.hostexPropertyId)) console.log(`  ${u.id}  ${u.property.name} / ${u.name}`)

  if (args[0] === "--apply") {
    for (const s of suggestions) await prisma.unit.update({ where: { id: s.unitId }, data: { hostexPropertyId: s.hid } })
    console.log(`\nSaved ${suggestions.length} suggested link(s).`)
  } else if (suggestions.length) {
    console.log(`\nCheck the suggestions, then run with --apply to save them.`)
  }
}

main()
  .catch((e) => { console.error(e?.message ?? e); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
