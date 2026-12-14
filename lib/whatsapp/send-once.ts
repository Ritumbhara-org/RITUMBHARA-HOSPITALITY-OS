// One automated message per event, even when two cron runs or a sync and a cron run at the same time. SERVER-ONLY.
// The key is inserted before sending: the database lets only one caller have it. A failed send gives the key back
// so a later run can try again. A crash in the middle keeps it, so that message is missed rather than sent twice.
import { prisma } from "@/lib/prisma"

export async function sendOnce(key: string, send: () => Promise<{ success?: boolean } | void>): Promise<boolean> {
  try {
    await prisma.messageClaim.create({ data: { key } })
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return false
    throw error
  }
  let sent = false
  try {
    sent = (await send())?.success !== false
  } finally {
    if (!sent) await prisma.messageClaim.deleteMany({ where: { key } })
  }
  return sent
}
