import { spokenComparisonDigits } from './comparison-digits';

it('reads the two screens in the same order, one digit at a time', () => {
  expect(spokenComparisonDigits('001024')).toBe('0 0 1 0 2 4');
  expect(spokenComparisonDigits('000000')).toBe('0 0 0 0 0 0');
  expect(spokenComparisonDigits('987654')).toBe('9 8 7 6 5 4');
});

it.each([undefined, '', '12345', '1234567', '123456\n', '12 345', 'CKD1-sample', 'CKW1-sample', 'ABC234'])(
  'never adds non-comparison input to a spoken label (%s)',
  value => expect(spokenComparisonDigits(value)).toBeUndefined(),
);
