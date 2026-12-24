// Fixed replies. An urgent message is never answered by the model.

export const URGENT_NOTIFIED =
  "We have received your message and alerted our team. If anyone is in immediate danger, call 112 now. You can also call us on 9503002629.\nखतरा हो तो तुरंत 112 पर कॉल करें।"

export const URGENT_UNCONFIRMED =
  "We have received your message, but we could not confirm that our team has been alerted. Please call 9503002629 now. If anyone is in immediate danger, call 112.\nखतरा हो तो तुरंत 112 पर कॉल करें।"

export const urgentReply = (notified: boolean) => (notified ? URGENT_NOTIFIED : URGENT_UNCONFIRMED)

// Team members: say plainly that no task moved. Many read Hindi.
const NOTHING_CHANGED = "No task was changed and nothing was sent to the guest.\nकोई टास्क बंद नहीं हुआ।"
export const teamUrgentReply = (notified: boolean) => `${urgentReply(notified)}\n${NOTHING_CHANGED}`
export const teamHeldReply = (saved: boolean) =>
  `This may be about safety. ${NOTHING_CHANGED}\n` +
  (saved ? "It is saved for the team to check." : "We could not save it, so please call 9503002629.") +
  " If anyone is in danger call 112. If it was only a task update, reply DONE on its own."
/** Staff text that is not an exact command. Nothing has moved. */
export const staffHeldReply = (saved: boolean, why?: string) =>
  `${why ? why + " " : ""}${NOTHING_CHANGED}\n` +
  (saved ? "Your message is saved for the team to read." : "We could not save it, so please call 9503002629.") +
  " To close a job send only DONE."

export const jobChoiceReply = (verb: string, jobs: string[], saved: boolean) =>
  staffHeldReply(saved, "Which job? Send the word with its reference, for example " + verb + " " + jobs[0].slice(0, 6) + ".") + "\n" + jobs.join("\n")

export const STOCK_JOB = "A stock alert needs the quantity added. Please record it in the OS under Inventory. Nothing was changed."
export const SAFETY_JOB = "Safety jobs, and jobs with an open safety alert, are closed in the OS, not here. Nothing was changed."

/** A cleaning task from before Week 9 (no booking) is a record: no command changes it. */
export const OLD_TASK = "This is an old cleaning task, so it cannot be changed. Nothing was changed. Please ask the admin if the room needs cleaning."

/** Why ACCEPT did not start a cleaning task. The reasons are the ones the admin's button has (startBlock). */
export const cleaningNotStarted = (room: string, reason: string) =>
  reason === "GUEST_NOT_LEFT" ? `The guest in Room ${room} has not checked out yet. Nothing was changed.`
  : reason === "BOOKING_CHANGED" ? `The booking of Room ${room} was cancelled or moved. Nothing was changed.`
  : reason === "NO_HOUSEKEEPER" ? `The cleaning of Room ${room} can only be started by a housekeeper of that property. Nothing was changed.`
  : "That task was already updated. Nothing was changed."

export const TEAM_UNREADABLE = `Voice note saved for the team to check. It cannot be read automatically. ${NOTHING_CHANGED}\nIf anyone is in danger call 112.`

const HELP = "If it is urgent, call 9503002629. In immediate danger, call 112."

export const MEDIA_SAVED = `Thank you. We have saved your voice note or file for our team to check. We cannot read it automatically, so please also type your message. ${HELP}`
export const MEDIA_UNSAVED = `Sorry, we could not save your voice note or file. Please type your message. ${HELP}`
export const STAFF_MEDIA = "Photo or voice note received without a caption, so no task was changed. It is saved for review in the OS. To close a task, send it with only the caption DONE."
export const LOCATION_SAVED = `Thank you. We have saved your location for our team to see. Please also type what you need. ${HELP}`
export const LOCATION_UNSAVED = `Sorry, we could not save your location. Please type your message. ${HELP}`

/** A guest message that may be about safety: a fixed reply, never a model's. It does not say anyone has been alerted. */
export const guestHeldReply = (saved: boolean) =>
  (saved ? "We have saved your message for our team to check." : "We could not save your message.") +
  " If anyone is hurt or in danger, call 112 now. You can also call us on 9503002629.\nखतरा हो तो तुरंत 112 पर कॉल करें।"

/** What a guest sees when the assistant fails. No provider or system detail, ever. */
export const AI_UNAVAILABLE = `Sorry, I could not answer that just now. Our team can help. ${HELP}`
