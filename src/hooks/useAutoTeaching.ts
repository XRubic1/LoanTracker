/** Teaching the reader from the portal's own load numbers and amounts during a learning run (see lib/autoTeach.ts). */
import { useCallback, useRef, useState } from 'react';
import { AutoTeacher, KNOWN_FIELDS, type TaughtRule } from '@/lib/autoTeach';
import { teachPages, type ReadPage, type Reading, type RuleBook } from '@/lib/batchReading';
import { saveRule } from '@/lib/rateConRulesDb';
import { brokerKey } from '@/lib/rateConRules';

export function useAutoTeaching(getRules: () => RuleBook, onTaught?: () => Promise<void>) {
  const teacher = useRef(new AutoTeacher());
  const [taught, setTaught] = useState<TaughtRule[]>([]);

  /** Start a run afresh. */
  const reset = useCallback(() => {
    teacher.current = new AutoTeacher();
    setTaught([]);
  }, []);

  /** Look at one invoice that has been read. `billed` and `portalLoad` are the portal's own figures. */
  const consider = useCallback(
    (input: { brokerName: string; invoiceKey: number; pages: ReadPage[]; reading: Reading | null; portalLoad: string; billed: number }) => {
      if (!input.reading) return;
      const shown = teachPages(input.pages);
      if (shown.length === 0) return;
      const rules = getRules()[brokerKey(input.brokerName)];
      for (const field of KNOWN_FIELDS) {
        teacher.current.consider({
          brokerName: input.brokerName,
          invoiceKey: input.invoiceKey,
          field,
          pages: shown,
          known: field === 'load' ? input.portalLoad.trim() : input.billed,
          current: field === 'load' ? input.reading.rateCon.load : input.reading.rateCon.amount,
          rules,
        });
      }
    },
    [getRules]
  );

  /** Save the places enough invoices agree on. A rule that cannot be saved is offered again at the next flush. */
  const flush = useCallback(async () => {
    let saved = 0;
    for (const t of teacher.current.ready()) {
      try {
        await saveRule(t.brokerName, t.field, t.rule);
        teacher.current.saved(t.brokerName, t.field);
        setTaught((list) => [...list, t]);
        saved += 1;
      } catch {
        // Not saved: tried again next time.
      }
    }
    if (saved > 0) await onTaught?.().catch(() => {});
  }, [onTaught]);

  return { taught, reset, consider, flush };
}
