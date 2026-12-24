import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { screenTeamMessage, type TeamMessage } from "@/lib/safety/team-gate";
import { queueMessage } from "@/lib/safety/review";
import { OLD_TASK, SAFETY_JOB, STAFF_MEDIA, STOCK_JOB, cleaningNotStarted, jobChoiceReply, staffHeldReply } from "@/lib/safety/replies";
import { FINISHED_STATUSES } from "@/lib/tickets/ownership";
import { bookingProblem, startBlock } from "@/lib/housekeeping/task-rules";
import { completeCleaning, startCleaning } from "@/lib/housekeeping/task-progress";
import { closesJob, mentionsTask, parseTaskCommand } from "./task-command";

// A job is open until it is finished, so a reopened or escalated ticket still counts (docs/task-commands.md).
const UNFINISHED = { notIn: [...FINISHED_STATUSES] };
const OPEN_TASK = ["PENDING", "ACCEPTED", "IN_PROGRESS"] as const;

/**
 * Task commands from a team member. messageText is upper-cased by the callers; context carries the words as sent.
 *
 * 1. Safety is looked at first (lib/safety/team-gate.ts).
 * 2. Only an exact command acts (lib/whatsapp/task-command.ts), and a job is closed only when it is certain which
 *    one is meant. So a missed emergency cannot close anything: it is not an exact command.
 * 3. Staff words are never passed to a guest. Anything that is not a command waits in Needs review.
 */
export async function handleWhatsAppAction(
  senderPhone: string,
  messageText: string,
  mediaUrl?: string | null,
  context?: Partial<Omit<TeamMessage, "phone">> & { externalId: string },
): Promise<string | null> {
  try {
    // A missing sender must not match a team member saved with a blank number.
    if (!senderPhone) return null;

    const members = (await prisma.teamMember.findMany({ where: { isActive: true } })).filter(
      (m) => m.whatsappNumber.replace(/\s+/g, "") === senderPhone,
    );
    // Regular guests get nothing from here.
    if (members.length === 0) return null;

    const text = context?.text ?? messageText;
    const media = context?.media ?? (mediaUrl ? [mediaUrl] : []);
    const externalId = context?.externalId ?? `team-${createHash("sha256").update(`${senderPhone}\n${messageText}\n${Date.now()}`).digest("hex").slice(0, 32)}`;

    const unsafe = await screenTeamMessage({ ...context, phone: senderPhone, text, externalId, media });
    if (unsafe) return unsafe;

    const queue = (reason: "STAFF_UPDATE" | "MEDIA") =>
      queueMessage({ phone: senderPhone, externalId, text, media, mediaTypes: context?.mediaTypes ?? [], reason });

    // A photo or file on its own says nothing.
    if (!text.trim()) {
      if (!media.length) return null;
      await queue("MEDIA");
      return STAFF_MEDIA;
    }

    const ids = members.map((m) => m.id);
    const desks = members.filter((m) => m.role === "ADMIN" || m.department === "FRONT_DESK").map((m) => m.propertyId);
    const [assigned, redemptions, openTasks] = await Promise.all([
      prisma.ticket.findMany({ where: { assignedToId: { in: ids }, status: UNFINISHED }, orderBy: { updatedAt: "desc" }, include: { unit: true } }),
      desks.length
        ? prisma.ticket.findMany({ where: { propertyId: { in: desks }, assignedToId: null, status: UNFINISHED, subcategory: "POINTS_REDEMPTION" }, orderBy: { createdAt: "desc" }, include: { unit: true } })
        : [],
      prisma.housekeepingTask.findMany({
        where: { assignedToId: { in: ids }, status: { in: [...OPEN_TASK] } },
        orderBy: { createdAt: "asc" },
        include: { unit: true, reservation: { select: { status: true, unitId: true, propertyId: true, checkOut: true } } },
      }),
    ]);
    // Not yet accepted, and the booking was cancelled or moved to another room: not a job until it is corrected.
    // From before Week 9 (no booking): never changed (OLD_TASK). One that nobody accepted is not a job either.
    const tasks = openTasks.filter((t) => t.status !== "PENDING" || (t.reservationId && !bookingProblem(t, t.reservation)));

    const ticketJob = (t: (typeof assigned)[number]) => ({ kind: "ticket" as const, id: t.id, place: t.unit?.name ?? "No room", what: t.category.replace(/_/g, " ").toLowerCase(), ticket: t });
    const taskJob = (t: (typeof tasks)[number]) => ({ kind: "task" as const, id: t.id, place: t.unit.name, what: "cleaning", task: t });
    const mine = [...assigned.map(ticketJob), ...tasks.map(taskJob)];
    // In the order bare ACCEPT and START have always used.
    const all = [...assigned.map(ticketJob), ...redemptions.map(ticketJob), ...tasks.map(taskJob)];
    // Looked at only to say why nothing happens, never instead of a real job.
    const stale = openTasks.filter((t) => t.status === "PENDING" && !t.reservationId).map(taskJob);
    const refOf = (id: string) => id.slice(-6).toLowerCase();
    const list = (jobs: typeof all) => jobs.slice(0, 5).map((j) => `${refOf(j.id)} - ${j.place} (${j.what})`);

    const command = parseTaskCommand(text);
    if (!command) {
      if (!all.length && !media.length && !mentionsTask(text)) return null;
      return staffHeldReply(await queue("STAFF_UPDATE"));
    }

    const closing = closesJob(command);
    let job: (typeof all)[number] | undefined;
    if (command.ref) {
      const named = [...all, ...stale].filter((j) => j.id.toLowerCase().endsWith(command.ref!));
      if (named.length !== 1) return staffHeldReply(await queue("STAFF_UPDATE"), "No open job of yours has that reference.");
      job = named[0];
    } else if (closing) {
      // A bare DONE acts only when there is exactly one open job, and it is the sender's own.
      if (all.length > 1 || (all.length === 1 && !mine.length)) return jobChoiceReply(command.verb, list(all), await queue("STAFF_UPDATE"));
      job = mine[0] ?? stale[0];
    } else {
      // A cleaning that cannot start yet (the guest is still in) comes after everything that can.
      const now = new Date();
      const waits = (t: (typeof tasks)[number]) => t.status === "PENDING" && startBlock(t, t.reservation, members.find((m) => m.id === t.assignedToId), now) !== null;
      const current = all.filter((j) => j.kind === "ticket" || j.task.reservationId);
      job = current.find((j) => j.kind === "ticket" || !waits(j.task)) ?? current[0] ?? all[0] ?? stale[0];
    }
    const teamMember = members.find((m) => m.id === (job?.kind === "ticket" ? job.ticket.assignedToId : job?.task.assignedToId)) ?? members[0];
    if (!job) return `Hello ${teamMember.name}! You currently have no active tasks or tickets. Enjoy your break!`;

    const photos = (current: unknown) => {
      if (!mediaUrl) return undefined;
      const list = Array.isArray(current) ? current : JSON.parse(current?.toString() || "[]");
      return JSON.stringify([...list, mediaUrl]);
    };

    if (job.kind === "ticket") {
      const ticket = job.ticket;
      if (command.verb === "ACCEPT") {
        await prisma.ticket.update({ where: { id: ticket.id }, data: { status: "ACKNOWLEDGED" } });
        return `✅ Ticket Acknowledged! When the work is finished, send only DONE. Messages typed here are not sent to the guest.`;
      }
      if (command.verb === "START") {
        await prisma.ticket.update({ where: { id: ticket.id }, data: { status: "IN_PROGRESS" } });
        return `✅ Ticket In Progress. When the work is finished, send only DONE.`;
      }
      // A stock alert needs a quantity, which is free text: it is entered in the OS.
      if (ticket.category === "INVENTORY") return STOCK_JOB;
      // Safety and emergency work is closed in the OS, never by a chat message.
      if (ticket.category === "SAFETY" || (await prisma.safetyIncident.count({ where: { ticketId: ticket.id, resolvedAt: null } }))) return SAFETY_JOB;

      const claimed = await prisma.ticket.updateMany({
        where: { id: ticket.id, status: UNFINISHED },
        data: { status: "RESOLVED", resolvedAt: new Date(), assignedToId: teamMember.id, attachments: photos(ticket.attachments) },
      });
      if (claimed.count !== 1) return `That ticket was already updated. Nothing was changed.`;

      const { eventBus } = await import("@/lib/events/bus");
      await eventBus.emit("TICKET_RESOLVED", { ticketId: ticket.id, propertyId: ticket.propertyId, unitId: ticket.unitId, priority: ticket.priority, status: "RESOLVED" });
      return `🎉 Great job, ${teamMember.name}! The ticket has been resolved${mediaUrl ? " with photo evidence" : ""}.`;
    }

    const task = job.task;
    if (!task.reservationId) return OLD_TASK;
    if (command.verb === "ACCEPT") {
      const accepted = `Task for Room ${task.unit.name} is already accepted. Send DONE when finished.`;
      if (task.status !== "PENDING") return accepted;
      // The same locked check as the admin's button, and only while the task is still this person's.
      const started = await startCleaning(task.id, new Date(), teamMember.id);
      if (!started.ok) return started.reason === "ALREADY_STARTED" ? accepted : cleaningNotStarted(task.unit.name, started.reason);
      return `✅ Task Accepted! You are now assigned to clean Room ${task.unit.name}. Send DONE when finished.`;
    }
    if (!closing) return `Command not recognized for your current task status. Please check your active task.`;
    if (task.status === "PENDING") return `Please ACCEPT the task for Room ${task.unit.name} first before completing it.`;

    const result = await completeCleaning(task.id, { photoUrls: photos(task.photoUrls) });
    if (!result.ok) return `That task was already updated. Nothing was changed.`;
    const evidence = mediaUrl ? " with photo evidence" : "";
    return result.roomAvailable
      ? `🌟 Amazing work, ${teamMember.name}! Room ${task.unit.name} is now marked as READY in the system${evidence}.`
      : `🌟 Amazing work, ${teamMember.name}! The cleaning of Room ${task.unit.name} is recorded${evidence}.`;
  } catch (error) {
    console.error("[Action Handler Error]", (error as Error)?.name);
    return null;
  }
}
