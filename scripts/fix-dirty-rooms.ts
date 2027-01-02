// Sets every DIRTY room to AVAILABLE, cleaned or not. Local databases only, dry run by default: see scripts/lib/guard.ts.
import { runGuarded } from "./lib/guard"

void runGuarded(
  { name: "fix-dirty-rooms", effect: "sets every DIRTY room to AVAILABLE" },
  {
    preview: async (prisma) => ({ dirtyRooms: await prisma.unit.count({ where: { status: "DIRTY" } }) }),
    apply: (prisma) => prisma.unit.updateMany({ where: { status: "DIRTY" }, data: { status: "AVAILABLE" } }),
  },
)
