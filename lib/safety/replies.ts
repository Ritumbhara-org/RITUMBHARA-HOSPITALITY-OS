// Fixed replies. An urgent message is never answered by the model.

export const URGENT_NOTIFIED =
  "We have received your message and alerted our team. If anyone is in immediate danger, call 112 now. You can also call us on 9503002629.\nखतरा हो तो तुरंत 112 पर कॉल करें।"

export const URGENT_UNCONFIRMED =
  "We have received your message, but we could not confirm that our team has been alerted. Please call 9503002629 now. If anyone is in immediate danger, call 112.\nखतरा हो तो तुरंत 112 पर कॉल करें।"

export const urgentReply = (notified: boolean) => (notified ? URGENT_NOTIFIED : URGENT_UNCONFIRMED)

const HELP = "If it is urgent, call 9503002629. In immediate danger, call 112."

export const MEDIA_SAVED = `Thank you. We have saved your voice note or file for our team to check. We cannot read it automatically, so please also type your message. ${HELP}`
export const MEDIA_UNSAVED = `Sorry, we could not save your voice note or file. Please type your message. ${HELP}`
export const STAFF_MEDIA = "Photo or voice note received without a caption, so no task was changed. It is saved for review in the OS. To close a task, send it with the caption DONE."
export const LOCATION_SAVED = `Thank you. We have saved your location for our team to see. Please also type what you need. ${HELP}`
export const LOCATION_UNSAVED = `Sorry, we could not save your location. Please type your message. ${HELP}`

/** What a guest sees when the assistant fails. No provider or system detail, ever. */
export const AI_UNAVAILABLE = `Sorry, I could not answer that just now. Our team can help. ${HELP}`
