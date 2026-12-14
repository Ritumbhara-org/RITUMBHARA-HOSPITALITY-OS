// The only staff messages that act on a job: the command word, on its own or with a job reference.
// Anything else, however it starts, changes nothing. No server imports.

const COMMAND = /^\s*(done|resolve|accept|start)(?:\s+#?([a-z0-9]{4}|[a-z0-9]{6}))?\s*$/i

export interface TaskCommand {
  verb: "DONE" | "RESOLVE" | "ACCEPT" | "START"
  /** The end of the job's id: the board shows four characters, replies here show six. */
  ref: string | null
}

export function parseTaskCommand(text: string): TaskCommand | null {
  const m = COMMAND.exec(text)
  return m ? { verb: m[1].toUpperCase() as TaskCommand["verb"], ref: m[2]?.toLowerCase() ?? null } : null
}

export const closesJob = (command: TaskCommand) => command.verb === "DONE" || command.verb === "RESOLVE"

/** A message that looks like it is about a job, even when the sender has none open. */
export const mentionsTask = (text: string) =>
  /\b(done|resolved?|completed?|noted|fixed|accept(ed)?|start(ed)?|reject(ed)?|ho ga+ya)\b|हो गया/i.test(text)
