// Which column of the Operations board a ticket status belongs to. Every status has exactly one, so no ticket can
// drop off the board. Pure.

export type BoardColumn = "open" | "inProgress" | "resolved"

export const BOARD_COLUMNS: Record<BoardColumn, string[]> = {
  // Escalated and reopened tickets need someone to pick them up again.
  open: ["ESCALATED", "REOPENED", "OPEN", "TRIAGED"],
  inProgress: ["ASSIGNED", "ACKNOWLEDGED", "IN_PROGRESS"],
  resolved: ["RESOLVED", "VERIFIED", "CLOSED"],
}

export function boardColumn(status: string): BoardColumn {
  return (Object.keys(BOARD_COLUMNS) as BoardColumn[]).find((c) => BOARD_COLUMNS[c].includes(status)) ?? "open"
}
