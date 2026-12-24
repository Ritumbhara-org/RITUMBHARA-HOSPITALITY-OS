"use server"

import { revalidatePath } from "next/cache"
import { requireAdmin } from "@/lib/auth/guard"
import { bookingProblem } from "@/lib/housekeeping/task-rules"
import { activeHousekeepers, assignIfCurrent } from "@/lib/operations/round-robin"
import { prisma } from "@/lib/prisma"

type Result = { success: true } | { success: false; error: string }
const refuse = (error: string): Result => ({ success: false, error })

/**
 * Gives a cleaning task to a housekeeper of its property, or moves it to another one. Only the assignee changes:
 * status and progress stay as they are, and nobody is messaged.
 */
export async function assignHousekeepingTask(taskId: string, teamMemberId: string): Promise<Result> {
  await requireAdmin()
  try {
    const task = await prisma.housekeepingTask.findUnique({
      where: { id: String(taskId) },
      select: { id: true, unitId: true, propertyId: true, status: true, reservationId: true, reservation: { select: { status: true, unitId: true, propertyId: true } } },
    })
    if (!task) return refuse("This task no longer exists.")
    if (!task.reservationId) return refuse("This older task cannot be changed.")
    if (task.status === "COMPLETED") return refuse("This task is already finished.")
    if (bookingProblem(task, task.reservation)) return refuse("The booking was cancelled or moved to another room.")

    const member = await prisma.teamMember.findFirst({ where: { id: String(teamMemberId), ...activeHousekeepers(task.propertyId) }, select: { id: true } })
    if (!member) return refuse("Choose an active housekeeper from this property.")

    // Checked again in the write: the task may have been finished, or its booking changed, since it was read.
    const assigned = await assignIfCurrent({ ...task, reservationId: task.reservationId }, member.id, { status: { not: "COMPLETED" } })
    if (!assigned) return refuse("The task was just updated. Try again.")

    revalidatePath("/operations")
    return { success: true }
  } catch (error) {
    console.error("[Housekeeping] assign failed:", (error as Error)?.name)
    return refuse("Could not assign the task.")
  }
}
