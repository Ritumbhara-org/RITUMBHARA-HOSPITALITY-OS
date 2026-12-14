// A team member's message is checked for safety before it can act as a task command. SERVER-ONLY.
//
// Only a message with no safety concern may close a task or be passed on to a guest. An urgent one takes the
// emergency path. An unclear one is held for a person. Every route to the task commands goes through here.

import { parseTaskCommand } from "@/lib/whatsapp/task-command"
import { assessMessage } from "./assess"
import type { Assessment } from "./detect"
import { escalate } from "./incidents"
import { teamHeldReply, teamUrgentReply, TEAM_UNREADABLE } from "./replies"
import { queueMessage } from "./review"

/** A bare command or an exact acknowledgement: there is nothing in it to judge. */
const BARE = /^\s*((accept|start|resolve|resolved|complete|completed|done|noted|fixed|reject)|ack\b[\s#:-]*[a-z0-9]{6})\s*[.!]*\s*$/i

export async function assessTeamMessage(text: string): Promise<Assessment> {
  return BARE.test(text) || parseTaskCommand(text) ? { level: "none", category: "OTHER" } : assessMessage(text)
}

export interface TeamMessage {
  phone: string
  text: string
  /** The provider's message id, so a repeat is recognised. */
  externalId: string
  media?: string[]
  mediaTypes?: string[]
  /** Already assessed by the caller. */
  verdict?: Assessment
  /** A voice note: its words cannot be checked. */
  unreadable?: boolean
}

/** The reply to send when the message must not reach the task commands, or null when it is an ordinary update. */
export async function screenTeamMessage(input: TeamMessage): Promise<string | null> {
  const { phone, text, externalId, media = [], mediaTypes = [] } = input
  const message = { phone, externalId, text, media, mediaTypes }
  if (input.unreadable && !text.trim()) {
    return (await queueMessage({ ...message, reason: "MEDIA" })) ? TEAM_UNREADABLE : teamHeldReply(false)
  }
  const verdict = input.verdict ?? (await assessTeamMessage(text))
  if (verdict.level === "none") return null
  if (verdict.level === "review") return teamHeldReply(await queueMessage({ ...message, reason: "SAFETY_CHECK" }))
  try {
    const { notified } = await escalate({ ...message, category: verdict.category })
    return teamUrgentReply(notified)
  } catch (error) {
    console.error("[Safety] a team member's urgent message could not be escalated:", (error as Error)?.name)
    return teamUrgentReply(false)
  }
}
