// Reads the OS bookings for the comparison page. SERVER-ONLY and READ-ONLY.
//
// Uses its own connection, RECONCILE_DATABASE_URL, and never the app's DATABASE_URL. It should be a PostgreSQL login
// that can only SELECT. Whatever the login may do, every read runs in a transaction that PostgreSQL itself was told is
// read-only, and nothing is read unless it confirms that. A write in here would fail with "read-only transaction".

import { PrismaClient } from "@prisma/client"
import { withPgBouncer } from "@/lib/db/preview-isolation"

if (typeof window !== "undefined") {
  throw new Error("lib/reconcile/os-readonly is server-only and must not be imported in browser code.")
}

type Env = Record<string, string | undefined>
export const readonlyDatabaseSet = (env: Env = process.env) => /^postgres(ql)?:\/\//i.test((env.RECONCILE_DATABASE_URL || "").trim())

export interface OsUnit { id: string; name: string; hostexPropertyId: number | null }
export interface OsBooking {
  id: string
  hostexReservationCode: string | null
  unitId: string
  guestId: string
  checkIn: Date
  checkOut: Date
  status: string
  source: string
  sourceDetail: string | null
  totalAmount: number
  paidAmount: number | null
  bookingNotes: string | null
  guest: { name: string; phone: string }
}
export interface OsSnapshot { units: OsUnit[]; bookings: OsBooking[] }

/** The only database calls this module can make. */
export interface ReadOnlyTx {
  $executeRaw(query: TemplateStringsArray): Promise<number>
  $queryRaw<T>(query: TemplateStringsArray): Promise<T>
  unit: { findMany(args: object): Promise<unknown> }
  reservation: { findMany(args: object): Promise<unknown> }
}
export interface ReadOnlyDb {
  $transaction<T>(fn: (tx: ReadOnlyTx) => Promise<T>, options?: { maxWait?: number; timeout?: number }): Promise<T>
}

let client: PrismaClient | null = null
function database(): ReadOnlyDb {
  if (!readonlyDatabaseSet()) throw new Error("RECONCILE_DATABASE_URL is not set")
  client ??= new PrismaClient({ datasourceUrl: withPgBouncer(process.env.RECONCILE_DATABASE_URL!.trim()), log: [] })
  return client as unknown as ReadOnlyDb
}

export async function readOsSnapshot(db: ReadOnlyDb = database()): Promise<OsSnapshot> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    const [mode] = await tx.$queryRaw<{ transaction_read_only: string }[]>`SHOW transaction_read_only`
    if (mode?.transaction_read_only !== "on") throw new Error("The database did not confirm a read-only transaction")
    const units = (await tx.unit.findMany({ select: { id: true, name: true, hostexPropertyId: true } })) as OsUnit[]
    const bookings = (await tx.reservation.findMany({
      select: {
        id: true, hostexReservationCode: true, unitId: true, guestId: true, checkIn: true, checkOut: true, status: true,
        source: true, sourceDetail: true, totalAmount: true, paidAmount: true, bookingNotes: true,
        guest: { select: { name: true, phone: true } },
      },
    })) as OsBooking[]
    // A login without row access sees empty tables, and every booking would then look missing.
    if (!units.length || !bookings.length) throw new Error("The database login cannot see the units or bookings")
    return { units, bookings }
  }, { maxWait: 10_000, timeout: 20_000 })
}
