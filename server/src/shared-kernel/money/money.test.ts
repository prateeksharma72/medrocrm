import { describe, expect, it } from 'vitest';
import {
  add,
  allocate,
  fromDecimalString,
  money,
  multiply,
  subtract,
  toBase,
  toDecimalString,
  zero,
} from './money.js';

describe('Money (TAD 3.1)', () => {
  it('round-trips the numeric(18,2) decimal form', () => {
    expect(toDecimalString(fromDecimalString('1234.56', 'INR'))).toBe('1234.56');
    expect(toDecimalString(fromDecimalString('0.05', 'AED'))).toBe('0.05');
    expect(toDecimalString(fromDecimalString('-99', 'USD'))).toBe('-99.00');
  });

  it('adds without the float error a naive implementation would carry', () => {
    const total = add(
      fromDecimalString('0.10', 'INR'),
      fromDecimalString('0.20', 'INR'),
    );
    expect(toDecimalString(total)).toBe('0.30');
  });

  it('refuses to combine different currencies rather than guessing a rate', () => {
    expect(() =>
      add(money(100, 'INR'), money(100, 'AED')),
    ).toThrow(/Cannot combine INR with AED/);
  });

  it('rejects more precision than the currency has', () => {
    expect(() => fromDecimalString('1.005', 'INR')).toThrow(/more precision/);
  });

  it('rounds half-up on multiplication, the way an invoice line does', () => {
    // 10.00 x 0.175 = 1.75 exactly
    expect(toDecimalString(multiply(fromDecimalString('10.00', 'INR'), '0.175')))
      .toBe('1.75');
    // 0.05 x 0.5 = 0.025, which rounds up to 0.03
    expect(toDecimalString(multiply(fromDecimalString('0.05', 'INR'), '0.5')))
      .toBe('0.03');
  });

  it('FR-04.2: converts to the INR base at the snapshotted rate', () => {
    const aed = fromDecimalString('1000.00', 'AED');
    const inr = toBase(aed, '23.45');
    expect(toDecimalString(inr)).toBe('23450.00');
    expect(inr.currency).toBe('INR');
  });

  it('leaves a base-currency amount untouched when converting', () => {
    const inr = fromDecimalString('500.00', 'INR');
    expect(toBase(inr, '99')).toEqual(inr);
  });

  it('FR-04.7: allocates without losing or inventing a paisa', () => {
    const parts = allocate(fromDecimalString('10.00', 'INR'), 3);
    expect(parts.map(toDecimalString)).toEqual(['3.34', '3.33', '3.33']);

    const total = parts.reduce(add, zero('INR'));
    expect(toDecimalString(total)).toBe('10.00');
  });

  it('allocates negative amounts symmetrically', () => {
    const parts = allocate(fromDecimalString('-10.00', 'INR'), 3);
    expect(parts.reduce(add, zero('INR')).minor).toBe(-1000n);
  });

  it('subtracts to an exact zero', () => {
    const a = fromDecimalString('99.99', 'USD');
    expect(toDecimalString(subtract(a, a))).toBe('0.00');
  });

  it('refuses a fractional minor unit, which is always a bug at the call site', () => {
    expect(() => money(10.5, 'INR')).toThrow(/whole minor units/);
  });
});
