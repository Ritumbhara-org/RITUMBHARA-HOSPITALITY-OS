// Counts the main tables. Read-only: it used to delete bookings, guests and sync logs before counting.
import { PrismaClient } from "@prisma/client"

const prisma = new PrismaClient()

async function main() {
  const [properties, units, teamMembers, reservations, guests] = await Promise.all([
    prisma.property.count(), prisma.unit.count(), prisma.teamMember.count(), prisma.reservation.count(), prisma.guest.count(),
  ])
  console.table({ properties, units, teamMembers, reservations, guests })
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
