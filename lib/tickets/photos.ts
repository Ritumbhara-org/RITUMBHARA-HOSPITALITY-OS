// Photos staff send with DONE. The ticket stores the provider's link, which needs our credentials to open, so the OS
// fetches it for a signed-in admin (app/api/tickets/[id]/photos/[index]). No server imports.

/** The links saved on a ticket. Older rows hold them as JSON text. */
export function photoLinks(attachments: unknown): string[] {
  let list = attachments
  if (typeof list === "string") {
    try {
      list = JSON.parse(list)
    } catch {
      return []
    }
  }
  return Array.isArray(list) ? list.filter((u): u is string => typeof u === "string") : []
}

/** Only Twilio's own media address is ever fetched: the credentials must not go anywhere else. */
export function isTwilioMedia(link: string): boolean {
  try {
    const url = new URL(link)
    return url.protocol === "https:" && url.hostname === "api.twilio.com" && !url.port && !url.username && /^\/2010-04-01\/Accounts\/AC\w+\/Messages\/\w+\/Media\/\w+$/.test(url.pathname)
  } catch {
    return false
  }
}
