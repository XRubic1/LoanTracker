/**
 * A policy written as a short document: "## " lines are subtitles and "- " lines are its rules. A policy with no "- "
 * lines is one rule, as the first ones were written.
 */
import type { Policy } from '@/lib/policies';

export interface DocLine {
  kind: 'heading' | 'rule' | 'text' | 'gap';
  text: string;
}

export const parseLine = (line: string): DocLine => {
  const t = line.trim();
  if (!t) return { kind: 'gap', text: '' };
  if (/^#{1,4}\s/.test(t)) return { kind: 'heading', text: t.replace(/^#+\s*/, '') };
  if (/^[-*•]\s/.test(t)) return { kind: 'rule', text: t.slice(1).trim() };
  return { kind: 'text', text: t };
};

/** Each rule of each policy on its own, so the check answers (and holds) rule by rule. */
export function checkItems(policies: Policy[]): Policy[] {
  return policies.flatMap((p) => {
    let section = '';
    const rules: Policy[] = [];
    for (const line of p.rule.split('\n').map(parseLine)) {
      if (line.kind === 'heading') section = line.text;
      // A sentence written without a dash is a rule too: nothing a person wrote is left unchecked.
      else if (line.kind !== 'gap') rules.push({ ...p, id: p.id * 1000 + rules.length, title: section ? `${p.title} · ${section}` : p.title, rule: line.text });
    }
    return rules.length ? rules : [{ ...p, id: p.id * 1000 }];
  });
}

export interface DiffRow {
  text: string;
  changed: boolean;
}

/** The two versions line by line: what the old one loses and what the new one gains (longest common subsequence). */
export function diffLines(before: string, after: string): { before: DiffRow[]; after: DiffRow[] } {
  const a = before.split('\n');
  const b = after.split('\n');
  const same = (x: string, y: string) => x.trimEnd() === y.trimEnd();
  const length = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) length[i][j] = same(a[i], b[j]) ? length[i + 1][j + 1] + 1 : Math.max(length[i + 1][j], length[i][j + 1]);
  const left = a.map((text) => ({ text, changed: true }));
  const right = b.map((text) => ({ text, changed: true }));
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (same(a[i], b[j])) {
      left[i++].changed = false;
      right[j++].changed = false;
    } else if (length[i + 1][j] >= length[i][j + 1]) i++;
    else j++;
  }
  return { before: left, after: right };
}
