import { describe, expect, it } from 'vitest';
import { dropdownOf, effectiveWeb, storedOf, webTag } from '@/lib/brokerWebStatus';

describe('effectiveWeb', () => {
  it('goes by the notes when nothing is set', () => expect(effectiveWeb(undefined, 'Triumph')).toBe('Triumph'));
  it('lets the team choice win', () => {
    expect(effectiveWeb('ePay', 'Triumph')).toBe('ePay');
    expect(effectiveWeb('none', 'Triumph')).toBeNull();
    expect(effectiveWeb('web', null)).toBe('web');
  });
});

describe('webTag', () => {
  it('names the service', () => {
    expect(webTag('web')).toBe('WEB');
    expect(webTag('Triumph')).toBe('WEB-Triumph');
  });
});

describe('dropdown', () => {
  it('maps stored values to choices', () => {
    expect(dropdownOf(undefined)).toEqual({ choice: '', other: '' });
    expect(dropdownOf('triumph')).toEqual({ choice: 'Triumph', other: '' });
    expect(dropdownOf('Echo Pay')).toEqual({ choice: 'other', other: 'Echo Pay' });
  });
  it('maps choices to stored values', () => {
    expect(storedOf('', '')).toEqual({ value: null });
    expect(storedOf('Triumph', '')).toEqual({ value: 'Triumph' });
    expect(storedOf('other', ' Echo Pay ')).toEqual({ value: 'Echo Pay' });
    expect(storedOf('other', ' ')).toHaveProperty('error');
  });
});
