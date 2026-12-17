import { describe, expect, it } from 'vitest';
import { isModelId } from '@/lib/aiModel';
import { holdsInvoice, mergeResults, policiesFor, readChanges, readResults, type Policy } from '@/lib/policies';

const policy = (id: number, carrier = '', active = true): Policy => ({ id, title: `Rule ${id}`, document: 'bol', carrier, rule: 'Signed', active });

describe('AI policies', () => {
  it('applies rules for every carrier and for this one, when switched on', () => {
    const all = [policy(1), policy(2, '3 ML'), policy(3, 'Other Co'), policy(4, '', false)];
    expect(policiesFor(all, '3 ml').map((p) => p.id)).toEqual([1, 2]);
  });
  it('keeps only changes that make sense', () => {
    const changes = readChanges([{ action: 'add', title: 'New', rule: 'Do it' }, { action: 'update', id: 1, rule: 'Changed' }, { action: 'remove', id: 99 }, { action: 'add', title: 'No rule' }], [policy(1)]);
    expect(changes).toEqual([
      { action: 'add', policy: { title: 'New', document: 'any', carrier: '', rule: 'Do it', active: true } },
      { action: 'update', id: 1, policy: { title: 'Rule 1', document: 'bol', carrier: '', rule: 'Changed', active: true } },
    ]);
  });
  it('never passes a rule the AI did not answer', () => {
    const results = readResults([{ id: 1, status: 'pass', picture: 2 }], [policy(1), policy(2)]);
    expect(results.map((r) => [r.status, r.picture])).toEqual([['pass', 2], ['unsure', null]]);
  });
  it('takes only model names of the two services', () => {
    expect(['claude-sonnet-5-5', 'gpt-4o', 'o3'].every(isModelId)).toBe(true);
    expect(['', 'llama-3', 'gpt-4o; drop'].some(isModelId)).toBe(false);
  });
});

describe('pages checked in groups', () => {
  it('keeps a failure from any group, else a pass', () => {
    const asked = [policy(1), policy(2)];
    const merged = mergeResults([
      readResults([{ id: 1, status: 'pass' }, { id: 2, status: 'unsure' }], asked),
      readResults([{ id: 1, status: 'fail' }, { id: 2, status: 'pass' }], asked),
      readResults([], asked),
    ]);
    expect(merged.map((r) => r.status)).toEqual(['fail', 'pass']);
  });
});

describe('what a failed rule does', () => {
  it('holds only when the rule says so', () => {
    expect(holdsInvoice({ rule: 'If a BOL is missing a signature, put the invoice on hold.' })).toBe(true);
    expect(holdsInvoice({ rule: 'If the weight differs, flag it for review.' })).toBe(false);
    expect(holdsInvoice({ rule: "Flag a late delivery but don't put it on hold." })).toBe(false);
  });
});
