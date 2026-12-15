import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SUPPORTED_LOCALES } from '../../i18n/supported-locales';
import { sampleTask } from './sample-task';

it.each(SUPPORTED_LOCALES)('keeps the sample and screen reader wording localized in $code', ({ code }) => {
  const file = join(__dirname, '../../i18n/locales', code, 'config.json');
  const catalog: Record<string, string> = JSON.parse(readFileSync(file, 'utf8'));
  const sample = sampleTask((key, options) => {
    expect(options?.ns).toBe('config');
    const value = catalog[key];
    expect(value?.trim()).toBeTruthy();
    if (code !== 'en') expect(value).not.toBe(key);
    return value;
  });
  expect(sample.question).toContain('12');
  expect(sample.result).toContain('12');
});
