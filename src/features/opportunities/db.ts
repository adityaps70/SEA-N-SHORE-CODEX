import type { QueryResultRow } from 'pg'
import { query as databaseQuery, withTransaction as databaseTransaction, type DatabaseQueryClient } from '@/lib/db/client'

export type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>
/** `client` is the same transaction, for repositories that take a DatabaseQueryClient (messaging, network). */
export type Transaction = <T>(work: (query: Query, client: DatabaseQueryClient) => Promise<T>) => Promise<T>
export type RepositoryInput = { query?: Query; transaction?: Transaction }

export const runtimeQuery: Query = (text, values) => databaseQuery<QueryResultRow>(text, values)

export function runtimeTransaction<T>(work: (query: Query, client: DatabaseQueryClient) => Promise<T>) {
  return databaseTransaction((client: DatabaseQueryClient) => work(
    async (text, values) => (await client.query(text, values ? [...values] : undefined)).rows,
    client,
  ))
}

export function iso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString()
  return typeof value === 'string' && value ? new Date(value).toISOString() : null
}

/** bigint columns arrive as text; the app caps money far below the safe integer limit. */
export function money(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value)
}
