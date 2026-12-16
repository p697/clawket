/** Preserve every digit, including leading zeroes. Never turn a full
 * connection ticket or an arbitrary string into an accessibility label. */
export function spokenComparisonDigits(value: string | undefined): string | undefined {
  return value?.length === 6 && /^[0-9]{6}$/.test(value) ? value.split('').join(' ') : undefined;
}
