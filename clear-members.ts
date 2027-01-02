// Deletes every loyalty membership. Local databases only, dry run by default: see scripts/lib/guard.ts.
import { runGuarded } from "./scripts/lib/guard"

void runGuarded(
  { name: "clear-members", effect: "deletes every loyalty membership" },
  {
    preview: async (prisma) => ({ memberships: await prisma.membership.count() }),
    apply: (prisma) => prisma.membership.deleteMany(),
  },
)
