import { describe, expect, it } from 'vitest';
import { errorMessage } from './errorMessage';

describe('errorMessage', () => {
  it('reads an Error and a string', () => {
    expect(errorMessage(new Error('Nope'))).toBe('Nope');
    expect(errorMessage('Plain')).toBe('Plain');
  });

  it('reads a database error object instead of showing [object Object]', () => {
    expect(errorMessage({ message: 'new row violates row-level security policy for table "loans"', code: '42501' })).toBe('new row violates row-level security policy for table "loans" (42501)');
    expect(errorMessage({ message: 'x', details: 'Key is duplicated.', hint: 'Use another.' })).toBe('x Key is duplicated. Use another.');
  });

  it('explains a save that matched no row', () => {
    expect(errorMessage({ message: 'Cannot coerce the result to a single JSON object', code: 'PGRST116' })).toMatch(/not yours to change/);
  });

  it('never returns [object Object]', () => {
    expect(errorMessage({ a: 1 })).toBe('{"a":1}');
    expect(errorMessage(undefined)).toBe('Something went wrong.');
  });
});
