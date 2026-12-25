import { useState } from "react"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { updateTicketStatus, assignTicket, verifyGuestReport } from "@/app/actions/operations"
import { assignHousekeepingTask, completeHousekeepingTask, startHousekeepingTask } from "@/app/actions/housekeeping"
import { toast } from "sonner"
import { formatDistanceToNow, isPast, addMinutes, differenceInMinutes } from "date-fns"
import { AlertCircle, Clock, CheckCircle2, User, Wrench, Building, History, TimerReset } from "lucide-react"
import { TicketStatus } from "@prisma/client"
import { format } from "date-fns"
import { isTwilioMedia, photoLinks } from "@/lib/tickets/photos"
import { useTr } from "@/components/i18n/language-provider"

function mapCategoryToDepartment(category: string): string {
  switch (category) {
    case "HOUSEKEEPING": return "Housekeeping";
    case "MAINTENANCE": return "Maintenance";
    case "GUEST_REQUEST": return "Front Desk";
    case "GUEST_COMPLAINT": return "Management";
    case "INVENTORY": return "Inventory";
    case "IT_SYSTEM": return "IT";
    case "PROPERTY": return "Property";
    case "SAFETY": return "Security";
    default: return "General";
  }
}

const TASK_STATUS: Record<string, string> = { OPEN: "To Do", ASSIGNED: "In Progress", IN_PROGRESS: "In Progress", RESOLVED: "Completed" }
const START_HINT: Record<string, string> = {
  GUEST_NOT_LEFT: "The guest has not checked out yet.",
  NO_HOUSEKEEPER: "Assign an active housekeeper first.",
  BOOKING_CHANGED: "The booking was cancelled or moved to another room.",
}

/** The one step a cleaning task can take next: start it, or mark the room as cleaned (asked twice: it cannot be undone). */
function CleaningProgress({ task, onDone }: { task: { id: string; status: string; startBlock: string | null; canComplete: boolean }, onDone: () => void }) {
  const tr = useTr()
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)

  const start = async () => {
    setBusy(true)
    const result = await startHousekeepingTask(task.id)
    setBusy(false)
    if (!result.success) return void toast.error(tr(result.error))
    toast.success(tr("Cleaning started"))
    onDone()
  }

  const complete = async () => {
    setBusy(true)
    const result = await completeHousekeepingTask(task.id)
    setBusy(false)
    if (!result.success) return void toast.error(tr(result.error))
    toast.success(tr("Cleaning completed"), { description: result.roomAvailable ? tr("The room is now available.") : tr("The room status was not changed.") })
    onDone()
  }

  const button = "w-full rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50"
  const primary = `${button} bg-primary text-primary-foreground`
  const waiting = START_HINT[task.startBlock ?? ""]
  return (
    <div className="grid gap-2 content-start">
      <span className="text-xs font-medium text-muted-foreground">{tr("Status")}: {tr(TASK_STATUS[task.status] ?? task.status)}</span>
      {(task.startBlock === null || waiting) && (
        <button type="button" disabled={busy || !!waiting} onClick={start} className={primary}>{tr("Start cleaning")}</button>
      )}
      {waiting && <p className="text-xs text-muted-foreground">{tr(waiting)}</p>}
      {task.canComplete && !confirming && (
        <button type="button" disabled={busy} onClick={() => setConfirming(true)} className={primary}>{tr("Mark as cleaned")}</button>
      )}
      {task.canComplete && confirming && (
        <>
          <p className="text-xs text-muted-foreground">{tr("Is the cleaning finished? This cannot be undone.")}</p>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => setConfirming(false)} className={`${button} border border-border`}>{tr("Cancel")}</button>
            <button type="button" disabled={busy} onClick={complete} className={primary}>{tr("Yes, cleaned")}</button>
          </div>
        </>
      )}
    </div>
  )
}

export function TicketDetailsModal({ 
  ticket, 
  isOpen, 
  onClose,
  teamMembers
}: { 
  ticket: any | null, 
  isOpen: boolean, 
  onClose: () => void,
  teamMembers: any[]
}) {
  const tr = useTr()
  const [isUpdating, setIsUpdating] = useState(false)
  const [verification, setVerification] = useState("")

  if (!ticket) return null

  const handleStatusChange = async (newStatus: string) => {
    setIsUpdating(true)
    await updateTicketStatus(ticket.id, newStatus as TicketStatus)
    setIsUpdating(false)
  }

  const handleAssignmentChange = async (teamMemberId: string) => {
    setIsUpdating(true)
    if (ticket.isAutoTask) {
      const result = await assignHousekeepingTask(ticket.id, teamMemberId)
      setIsUpdating(false)
      if (!result.success) return void toast.error(tr(result.error))
      toast.success(tr("Housekeeper assigned"))
      return onClose()
    }
    await assignTicket(ticket.id, teamMemberId)
    setIsUpdating(false)
  }

  const handleVerify = async () => {
    setIsUpdating(true)
    const result = await verifyGuestReport(ticket.id, verification)
    setIsUpdating(false)
    if (!result.success) return void toast.error(result.error)
    toast.success(tr("Guest verified"))
    setVerification("")
    onClose()
  }

  const slaDeadline = ticket.slaDeadline ? new Date(ticket.slaDeadline) : new Date()
  const isOverdue = ticket.slaDeadline ? (isPast(slaDeadline) && ticket.status !== 'RESOLVED' && ticket.status !== 'CLOSED') : false

  const getPriorityBadge = () => {
    switch(ticket.priority) {
      case 'CRITICAL': return 'bg-red-500/10 text-red-600 border-red-500/20'
      case 'HIGH': return 'bg-orange-500/10 text-orange-600 border-orange-500/20'
      case 'MEDIUM': return 'bg-amber-500/10 text-amber-600 border-amber-500/20'
      default: return 'bg-blue-500/10 text-blue-600 border-blue-500/20'
    }
  }

  // Filter team members by property and department
  const expectedDepartment = mapCategoryToDepartment(ticket.category);
  const eligibleMembers = teamMembers.filter(m => 
    m.propertyId === ticket.propertyId && 
    m.department?.toLowerCase() === expectedDepartment.toLowerCase()
  );

  // Calculate timeout for ASSIGNED status
  let timeoutMinutesLeft = 0;
  if (ticket.status === 'ASSIGNED' && ticket.updatedAt) {
     const assignedAt = new Date(ticket.updatedAt);
     const timeoutAt = addMinutes(assignedAt, 10);
     timeoutMinutesLeft = differenceInMinutes(timeoutAt, new Date());
  }

  const isAutoTask = !!ticket.isAutoTask;
  const photos = photoLinks(ticket.attachments).flatMap((link, i) => (isTwilioMedia(link) ? [`/api/tickets/${ticket.id}/photos/${i}`] : []));

  // Calculate assignee display name safely outside of JSX
  let assigneeDisplayName = ticket.assignedToId;
  if (ticket.assignedToId && ticket.assignedToId !== "unassigned") {
    const member = teamMembers.find(m => m.id === ticket.assignedToId) || ticket.assignedTo;
    if (member && member.name) {
      assigneeDisplayName = `${member.name.split(' ')[0]} (${ticket.assignedToId.substring(ticket.assignedToId.length - 4)})`;
    }
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[700px] sm:max-h-[85vh] overflow-y-auto sm:rounded-2xl">
        <DialogHeader>
          <div className="flex justify-between items-start pr-6">
            <div>
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <span className={`px-2.5 py-0.5 text-xs font-bold uppercase tracking-wider rounded-lg border ${getPriorityBadge()}`}>
                  {tr(ticket.priority)}
                </span>
                <span className="text-xs text-muted-foreground font-mono">#{ticket.id.substring(ticket.id.length - 4)}</span>
                
                {ticket.status === 'ASSIGNED' && timeoutMinutesLeft > 0 && (
                  <span className="flex items-center gap-1 px-2.5 py-0.5 text-xs font-bold uppercase tracking-wider rounded-lg border bg-amber-500/10 text-amber-600 border-amber-500/20">
                    <TimerReset className="w-3.5 h-3.5" />
                    Timeout in {timeoutMinutesLeft}m
                  </span>
                )}
                {ticket.status === 'ASSIGNED' && timeoutMinutesLeft <= 0 && (
                  <span className="flex items-center gap-1 px-2.5 py-0.5 text-xs font-bold uppercase tracking-wider rounded-lg border bg-red-500/10 text-red-600 border-red-500/20">
                    <TimerReset className="w-3.5 h-3.5" />
                    {tr("Escalating Soon")}
                  </span>
                )}
              </div>
              <DialogTitle className="text-lg sm:text-xl font-bold leading-snug">
                {ticket.description ? (ticket.description.match(/\[(.*?)\]/)?.[1] || ticket.title || ticket.category) : (ticket.title || ticket.category)}
              </DialogTitle>
            </div>
          </div>
        </DialogHeader>

        <div className="grid gap-6 py-4">
          {ticket.subcategory === "EMERGENCY_UNVERIFIED" && (
            <div className="grid gap-3 p-4 rounded-xl border border-red-500/30 bg-red-500/5">
              <p className="text-sm font-semibold text-red-600">{tr("UNVERIFIED: sent without a WhatsApp code")}</p>
              <p className="text-xs text-muted-foreground">{tr("Deal with the danger first. Confirm the guest and booking before sharing anything or letting anyone in.")}</p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  value={verification}
                  onChange={(e) => setVerification(e.target.value)}
                  maxLength={300}
                  placeholder={tr("How did you check? e.g. called the booking's number")}
                  className="flex-1 min-w-0 rounded-xl border border-border bg-background px-3 py-2 text-sm"
                />
                <button type="button" disabled={isUpdating || verification.trim().length < 5} onClick={handleVerify} className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50">
                  {tr("Mark guest verified")}
                </button>
              </div>
            </div>
          )}
          <div className="text-sm leading-relaxed text-foreground/80 bg-muted/30 p-4 rounded-xl border border-border/40">
            {ticket.description ? ticket.description.replace(/\[.*?\]\s*/, '') : tr("No description provided.")}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="flex flex-col gap-1.5 p-3 rounded-xl border border-border/40 bg-card">
              <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{tr("Location")}</span>
              <div className="flex items-center gap-2 font-medium text-sm">
                {ticket.unit ? (
                  <><Building className="w-4 h-4 text-muted-foreground" /> {ticket.unit.name}{ticket.property?.name ? `, ${ticket.property.name}` : ''}</>
                ) : (
                  <><Building className="w-4 h-4 text-muted-foreground" /> Property-wide{ticket.property?.name ? ` (${ticket.property.name})` : ''}</>
                )}
              </div>
            </div>
            
            {ticket.slaDeadline ? (
              <div className={`flex flex-col gap-1.5 p-3 rounded-xl border ${isOverdue ? 'border-red-500/30 bg-red-500/5' : 'border-border/40 bg-card'}`}>
                <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{tr("SLA Deadline")}</span>
                <div className={`flex items-center gap-2 font-medium text-sm ${isOverdue ? 'text-red-600' : ''}`}>
                  <Clock className="w-4 h-4" /> 
                  {isOverdue ? tr("Overdue by ") : tr("Due in ")}
                  {formatDistanceToNow(slaDeadline)}
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5 p-3 rounded-xl border border-border/40 bg-card">
                <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{tr("Task Type")}</span>
                <div className="flex items-center gap-2 font-medium text-sm">
                  <Clock className="w-4 h-4" /> {tr("Automated Task")}
                </div>
              </div>
            )}
          </div>

          <div className="grid gap-4 pt-4 border-t border-border/40">
            <h4 className="font-semibold text-sm">Ticket Management {isAutoTask && <span className="text-xs font-normal text-muted-foreground ml-2">{!ticket.canAssign && !ticket.canComplete && tr("(Read-only for Auto Tasks)")}</span>}</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="grid gap-2">
                <label className="text-xs font-medium text-muted-foreground">
                  {tr("Assignee")} <span className="italic opacity-60">({expectedDepartment})</span>
                </label>
                <Select disabled={isUpdating || (isAutoTask && !ticket.canAssign)} value={ticket.assignedToId || "unassigned"} onValueChange={handleAssignmentChange}>
                  <SelectTrigger className="w-full rounded-xl">
                    <SelectValue placeholder={tr("Select team member")}>
                      {ticket.assignedToId && ticket.assignedToId !== "unassigned" ? assigneeDisplayName : tr("Select team member")}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unassigned" disabled={isAutoTask} className="text-muted-foreground italic">{tr("Unassigned")}</SelectItem>
                    {eligibleMembers.map((member) => (
                      <SelectItem key={member.id} value={member.id}>
                        {member.name.split(' ')[0]} ({member.id.substring(member.id.length - 4)})
                      </SelectItem>
                    ))}
                    {ticket.assignedToId && !eligibleMembers.find(m => m.id === ticket.assignedToId) && (
                      <SelectItem value={ticket.assignedToId}>
                        {assigneeDisplayName}
                      </SelectItem>
                    )}
                    {eligibleMembers.length === 0 && !ticket.assignedToId && (
                      <div className="px-2 py-2 text-xs text-muted-foreground italic">No members found in {expectedDepartment}</div>
                    )}
                  </SelectContent>
                </Select>
              </div>

              {isAutoTask ? (
                <CleaningProgress key={ticket.id} task={ticket} onDone={onClose} />
              ) : (
              <div className="grid gap-2">
                <label className="text-xs font-medium text-muted-foreground">{tr("Status")}</label>
                <Select disabled={isUpdating} value={ticket.status} onValueChange={handleStatusChange}>
                  <SelectTrigger className="w-full rounded-xl">
                    <SelectValue placeholder={tr("Update status")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="OPEN">{tr("Open")}</SelectItem>
                    <SelectItem value="TRIAGED">{tr("Triaged")}</SelectItem>
                    <SelectItem value="ASSIGNED">{tr("Assigned")}</SelectItem>
                    <SelectItem value="ACKNOWLEDGED">{tr("Acknowledged")}</SelectItem>
                    <SelectItem value="IN_PROGRESS">{tr("In Progress")}</SelectItem>
                    <SelectItem value="RESOLVED">{tr("Resolved")}</SelectItem>
                    <SelectItem value="CLOSED">{tr("Closed")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              )}
            </div>
          </div>
          
          {photos.length > 0 && (
            <div className="pt-4 border-t border-border/40">
              <h4 className="font-semibold text-sm mb-3">{tr("Staff photos")}</h4>
              <div className="flex flex-wrap gap-3">
                {photos.map((src) => (
                  <a key={src} href={src} target="_blank" rel="noreferrer">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={src} alt={tr("Photo sent by staff")} className="h-40 rounded-xl border border-border/40 object-cover" />
                  </a>
                ))}
              </div>
            </div>
          )}

          {/* Audit Logs Timeline */}
          {ticket.auditLogs && ticket.auditLogs.length > 0 && (
            <div className="pt-4 border-t border-border/40">
              <h4 className="font-semibold text-sm flex items-center gap-2 mb-4">
                <History className="w-4 h-4 text-muted-foreground" />
                {tr("History & Audit Logs")}
              </h4>
              <div className="space-y-4 pl-2 border-l-2 border-muted relative">
                {ticket.auditLogs.map((log: any, idx: number) => (
                  <div key={log.id} className="relative pl-4">
                    {/* Timeline dot */}
                    <div className="absolute -left-[21px] top-1.5 w-2 h-2 rounded-full bg-primary ring-4 ring-background" />
                    
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium">{log.action.replace(/_/g, ' ')}</span>
                        <span className="text-muted-foreground">{format(new Date(log.createdAt), 'MMM d, h:mm a')}</span>
                      </div>
                      {log.notes && (
                        <p className="text-xs text-muted-foreground bg-muted/40 p-2 rounded-md mt-1">
                          {log.notes}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          
          <div className="pt-2 border-t border-border/40">
             <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <User className="w-3.5 h-3.5 text-muted-foreground mr-1" />
                Reported by {
                  ticket.reporterType === 'GUEST' 
                    ? (ticket.guest?.name || tr("Guest")) 
                    : ticket.reporterType === 'TEAM' 
                      ? (() => {
                          const reporter = teamMembers.find(m => m.id === ticket.reporterId);
                          return reporter 
                            ? `${reporter.name} (${reporter.department} - ${reporter.id.substring(reporter.id.length - 4)})` 
                            : 'Staff';
                        })()
                      : 'Management'
                } &bull; {formatDistanceToNow(new Date(ticket.createdAt))} ago
             </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
