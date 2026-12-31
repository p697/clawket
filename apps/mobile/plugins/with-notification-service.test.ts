import { SUPPORTED_LOCALES } from '../src/i18n/supported-locales';

const { create, entitlements, identity, words } = require('./with-notification-service');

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

test('only the store app and its development QA copy are notified, with separate keys', () => {
  const store = { bundle: 'com.p697.clawket.notice', group: '$(AppIdentifierPrefix)com.p697.clawket.push' };
  expect(identity('com.p697.clawket', 'production', false)).toEqual(store);
  expect(identity('com.p697.clawket', 'development', false)).toEqual(store);
  const qa = identity('com.p697.clawket.qa', 'development', true);
  expect(qa).toEqual({ bundle: 'com.p697.clawket.qa.notice', group: '$(AppIdentifierPrefix)com.p697.clawket.qa.push' });
  expect(entitlements({}, 'development', qa.group)['keychain-access-groups']).toEqual(['$(AppIdentifierPrefix)$(CFBundleIdentifier)', qa.group]);
  expect(() => identity('com.p697.clawket.qa', 'development', false)).toThrow('belongs only');
  expect(() => identity('com.p697.clawket.qa', 'production', true)).toThrow('belongs only');
  expect(() => identity('com.example.app', 'development', true)).toThrow('belongs only');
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

test('a clean app project needs no earlier widget pass, and a second pass does not duplicate the extension', () => {
  const targets: Record<string, object> = { main: {} };
  let group: { path?: string } | undefined;
  const resources: string[] = [];
  const references: Record<string, object> = {};
  const project = {
    getFirstTarget: () => ({ uuid: 'main' }),
    getFirstProject: () => ({ firstProject: { mainGroup: 'root' } }),
    pbxNativeTargetSection: () => targets,
    addTarget(name: string) { targets.notice = { name, buildConfigurationList: 'configs' }; return { uuid: 'notice' }; },
    addBuildPhase: jest.fn(),
    pbxGroupByName: () => group,
    addPbxGroup: () => { group = { path: 'undefined' }; return { uuid: 'resources' }; },
    addToPbxGroup: jest.fn(), pbxCreateVariantGroup: () => 'words',
    generateUuid: () => String(resources.length),
    addToPbxBuildFileSection: jest.fn(),
    addToPbxResourcesBuildPhase: ({ target }: { target: string }) => resources.push(target),
    addKnownRegion: jest.fn(),
    addResourceFile: (fileRef: string) => {
      if (!group) throw Error('Missing resources group');
      references[fileRef] = {};
      return { fileRef };
    },
    pbxFileReferenceSection: () => references,
    pbxXCConfigurationList: () => ({ configs: { buildConfigurations: [{ value: 'debug' }] } }),
    pbxXCBuildConfigurationSection: () => ({ debug: { buildSettings: {} } }),
  };
  create(project, 'example.notice');
  create(project, 'example.notice');
  expect(group).toEqual({});
  expect(resources).toEqual(['notice', 'main']);
  expect(Object.keys(references)).toHaveLength(SUPPORTED_LOCALES.length);
  expect(project.addBuildPhase).toHaveBeenCalledTimes(3);
});
