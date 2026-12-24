"use server"

import { revalidatePath } from "next/cache"
import { requireAdmin } from "@/lib/auth/guard"
import { completeCleaning, startCleaning } from "@/lib/housekeeping/task-progress"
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

const START_ERRORS: Record<Exclude<Awaited<ReturnType<typeof startCleaning>>, { ok: true }>["reason"], string> = {
  NOT_FOUND: "This task no longer exists.",
  LOCKED: "This older task cannot be changed.",
  ALREADY_STARTED: "Cleaning has already started.",
  BOOKING_CHANGED: "The booking was cancelled or moved to another room.",
  GUEST_NOT_LEFT: "The guest has not checked out yet.",
  NO_HOUSEKEEPER: "Assign an active housekeeper first.",
  CHANGED: "The task was just updated. Try again.",
}

const COMPLETE_ERRORS: Record<Exclude<Awaited<ReturnType<typeof completeCleaning>>, { ok: true }>["reason"], string> = {
  NOT_FOUND: "This task no longer exists.",
  LOCKED: "This older task cannot be changed.",
  NOT_STARTED: "Start the cleaning first.",
  COMPLETED: "This task is already finished.",
  CHANGED: "The task was just updated. Try again.",
}

/** An admin records that cleaning has started. */
export async function startHousekeepingTask(taskId: string): Promise<Result> {
  await requireAdmin()
  try {
    const result = await startCleaning(String(taskId))
    if (!result.ok) return refuse(START_ERRORS[result.reason])
    revalidatePath("/operations")
    return { success: true }
  } catch (error) {
    console.error("[Housekeeping] start failed:", (error as Error)?.name)
    return refuse("Could not update the task.")
  }
}

/** An admin records that the room is clean. Says whether the room became available. */
export async function completeHousekeepingTask(taskId: string): Promise<{ success: true; roomAvailable: boolean } | { success: false; error: string }> {
  await requireAdmin()
  try {
    const result = await completeCleaning(String(taskId))
    if (!result.ok) return { success: false, error: COMPLETE_ERRORS[result.reason] }
    for (const path of ["/operations", "/units", "/dashboard"]) revalidatePath(path)
    return { success: true, roomAvailable: result.roomAvailable }
  } catch (error) {
    console.error("[Housekeeping] complete failed:", (error as Error)?.name)
    return { success: false, error: "Could not update the task." }
  }
}
