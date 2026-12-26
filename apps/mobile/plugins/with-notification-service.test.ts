import { SUPPORTED_LOCALES } from '../src/i18n/supported-locales';

const { create, entitlements, words } = require('./with-notification-service');

test('the default Keychain group stays first and only the push group is added', () => {
  const initial = { 'keychain-access-groups': ['existing.first', 'existing.second'], legacy: true };
  const one = entitlements(initial, 'development');
  expect(one).toMatchObject({
    'aps-environment': 'development', legacy: true,
    'keychain-access-groups': ['existing.first', 'existing.second', '$(AppIdentifierPrefix)com.p697.clawket.push'],
  });
  expect(entitlements(one, 'development')).toEqual(one);
  expect(entitlements({}, 'production')['keychain-access-groups'][0]).toBe('$(AppIdentifierPrefix)$(CFBundleIdentifier)');
  expect(() => entitlements({}, 'guess')).toThrow();
  expect(() => entitlements({ 'keychain-access-groups': ['$(AppIdentifierPrefix)com.p697.clawket.push'] }, 'production')).toThrow();
});

test('the extension does not silently skip missing Xcode targets', () => {
  expect(() => create({ getFirstTarget: () => null }, 'example.notice')).toThrow('Missing application target');
});

test('native fallback and action strings cover each app language', () => {
  expect(SUPPORTED_LOCALES.length).toBe(19);
  for (const { code } of SUPPORTED_LOCALES) {
    const text = words(code);
    for (const name of ['notify.other', 'notify.notSent', 'composer.send']) expect(text).toContain('"' + name + '" = "');
    expect(text).not.toContain('undefined');
  }
});
