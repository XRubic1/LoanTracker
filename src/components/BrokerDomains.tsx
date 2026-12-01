/** How an invoice's broker check shows on the Batches page. */
import type { Review } from '@/hooks/useBrokerKnowledge';
import { describeShape, SUSPECT, type BrokerCheck, type DomainStatus } from '@/lib/brokerKnowledge';

const LOOK: Record<DomainStatus, { sign: string; tone: string; says: string }> = {
  verified: { sign: '✓', tone: 'text-green', says: 'Verified' },
  lookalike: { sign: '✗', tone: 'text-red', says: 'Look-alike' },
  rejected: { sign: '✗', tone: 'text-red', says: 'Rejected' },
  unusual: { sign: '✗', tone: 'text-red', says: 'Unusual characters' },
  doubtful: { sign: '!', tone: 'text-yellow', says: 'Check spelling' },
  'other-broker': { sign: '!', tone: 'text-yellow', says: 'Another broker’s' },
  free: { sign: '!', tone: 'text-yellow', says: 'Free email' },
  unverified: { sign: '?', tone: 'text-yellow', says: 'Unverified' },
  carrier: { sign: '·', tone: 'text-muted', says: 'Carrier' },
  ignored: { sign: '·', tone: 'text-muted', says: 'Ignored' },
};

/** The domains on one rate confirmation, each with what is known about it and the choices about it. */
export function DomainList({ check, brokerName, review, busy }: { check: BrokerCheck; brokerName: string; review: Review; busy: boolean }) {
  const action = 'underline disabled:opacity-50';
  return (
    <>
      {check.domains.length === 0 && <div className="text-muted">None on the RC</div>}
      {check.domains.map((d) => {
        const look = LOOK[d.status];
        const suspect = SUSPECT.includes(d.status);
        const ref = { brokerKey: check.brokerKey, brokerName, kind: 'domain' as const, value: d.domain };
        const open = !['verified', 'carrier', 'free'].includes(d.status);
        return (
          <div key={d.domain} className={suspect ? 'bg-tag-overdue px-2 py-1 text-tag-overdue-fg' : ''}>
            <div className="break-all">
              <span className={`mr-1 font-semibold ${suspect ? '' : look.tone}`} aria-hidden>
                {look.sign}
              </span>
              <span className={suspect ? 'font-semibold' : 'text-ink'}>{d.domain}</span>
              <span className={suspect ? '' : look.tone}> · {look.says}</span>
            </div>
            {d.detail && !['verified', 'unverified', 'free', 'ignored'].includes(d.status) && <div className="break-words">{d.detail}</div>}
            {open && check.brokerKey && (
              <div className="flex gap-3">
                <button type="button" disabled={busy} className={action} onClick={() => void review(ref, 'confirmed', true)}>
                  Trust
                </button>
                {d.status !== 'rejected' && (
                  <button
                    type="button"
                    disabled={busy}
                    className={action}
                    title="Wrong or fraudulent: flag it wherever it appears"
                    onClick={() => void review(ref, 'rejected')}
                  >
                    Reject
                  </button>
                )}
                {d.status === 'unverified' && (
                  <button
                    type="button"
                    disabled={busy}
                    className={action}
                    title="Harmless, but not the broker’s, such as a tracking service"
                    onClick={() => void review(ref, 'ignored')}
                  >
                    Ignore
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
      {check.status === 'missing' && (
        <div className="bg-tag-overdue px-2 py-1 text-tag-overdue-fg">
          ✗ Broker domain missing:
          <div className="break-all">{check.trusted.join(', ')}</div>
        </div>
      )}
    </>
  );
}

/** The broker verdict under an invoice's billing verdict. */
export function BrokerNote({ check }: { check: BrokerCheck }) {
  const domain =
    check.status === 'suspect'
      ? { tone: 'text-red font-semibold', text: '⚠ Suspect broker domain' }
      : check.status === 'missing'
        ? { tone: 'text-red', text: '✗ Broker domain not on the RC' }
        : check.status === 'doubtful'
          ? { tone: 'text-yellow font-semibold', text: '! Possible misspelled domain' }
          : check.status === 'verified'
          ? { tone: 'text-green', text: '✓ Broker domain verified' }
          : { tone: 'text-yellow', text: '? Broker domain unverified' };
  return (
    <div className="mt-1 space-y-0.5 text-xs">
      <div className={domain.tone}>{domain.text}</div>
      {check.load.status === 'misfit' && (
        <div className="text-yellow">
          ! Load # {check.load.number} is unusual for this broker
          {check.load.expected.length > 0 && ` (expected ${check.load.expected.map(describeShape).join(' or ')})`}
        </div>
      )}
      {check.load.status === 'fits' && <div className="text-muted">✓ Load # format fits</div>}
    </div>
  );
}
