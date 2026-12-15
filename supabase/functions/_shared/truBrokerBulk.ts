/**
 * Read brokers from FactorSoft by name, for the Brokers page's "fill from FactorSoft": each name is searched in the
 * portal's broker search, and only a broker whose name is the same (case and punctuation aside) is taken. The full
 * record is read too, so what is kept matches what an MC Check lookup keeps. Logs in once with the lookup's own login.
 */
import { brokerRowFrom, readDebtorRecord, sameBrokerName, type SearchRow } from './debtorRecord.ts'

export type BulkKept = ReturnType<typeof brokerRowFrom>

export interface BulkResult {
  kept: BulkKept[]
  /** Names FactorSoft has no broker of that exact name for. */
  missing: string[]
  /** Names FactorSoft has more than one broker of: none is taken, so no broker is given another's data. */
  ambiguous: string[]
  /** Names whose search failed; they can be tried again. */
  failed: string[]
}

const AT_ONCE = 3

const env = (name: string): string | undefined => Deno.env.get(name)?.trim() || undefined

export async function readBrokersByName(names: string[]): Promise<BulkResult> {
  const username = env('TRUFUNDING_USERNAME')
  const password = env('TRUFUNDING_PASSWORD')
  if (!username || !password) throw new Error('TruFunding is not configured (TRUFUNDING_USERNAME / TRUFUNDING_PASSWORD).')
  const base = env('TRUFUNDING_BASE_URL') ?? 'https://clients.trufunding.net'

  const login = await fetch(`${base}/api/UserLogin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      data: JSON.stringify({ username, password, ModuleName: 'FACTORSOFTLOGISTIC', CallerId: 'FactorSoftClientWeb', code_in: 'dnCFStezzga' }),
    }),
  })
  const session = (await login.json()) as { StatusResponse?: string; InfoResponse?: string; Token?: string; ClientNo?: string | number }
  if (!login.ok || session.StatusResponse !== '1' || !session.Token) {
    throw new Error(session.InfoResponse || `TruFunding login failed (${login.status})`)
  }

  const result: BulkResult = { kept: [], missing: [], ambiguous: [], failed: [] }

  const one = async (name: string) => {
    try {
      const response = await fetch(`${base}/api/brokersearch_trufunding?source=brokersearch&data=`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ data: JSON.stringify({ mc: '', company: name, name: '', phone: '', username, token: session.Token }) }),
      })
      if (!response.ok) throw new Error(`search ${response.status}`)
      const rows = (await response.json()) as SearchRow[]
      const same = (Array.isArray(rows) ? rows : []).filter((r) => r.DebtorKey && sameBrokerName(String(r.company ?? ''), name))
      const keys = new Set(same.map((r) => String(r.DebtorKey)))
      if (keys.size === 0) return void result.missing.push(name)
      if (keys.size > 1) return void result.ambiguous.push(name)
      const row = same[0]
      let record = null
      if (session.ClientNo) {
        const info = await fetch(
          `${base}/api/debtorinfo_trufunding?source=getdebtorinfo&data=${encodeURIComponent(
            JSON.stringify({ DebtorKey: Number(row.DebtorKey), username, token: session.Token, ClientNo: session.ClientNo })
          )}`,
          { headers: { Accept: 'application/json' } }
        ).catch(() => null)
        record = info?.ok ? readDebtorRecord(await info.json().catch(() => null)) : null
      }
      result.kept.push(brokerRowFrom(row, record))
    } catch {
      result.failed.push(name)
    }
  }

  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, names.length) }, async () => {
      while (next < names.length) await one(names[next++])
    })
  )
  return result
}
