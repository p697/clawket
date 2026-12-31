const fs = require('node:fs');
const path = require('node:path');
const { withAndroidManifest, withEntitlementsPlist, withInfoPlist, withXcodeProject } = require('expo/config-plugins');
const { SUPPORTED_LOCALES } = require('../src/i18n/supported-locales');
const NAME = 'ClawketNotice';
const DEFAULT = '$(AppIdentifierPrefix)$(CFBundleIdentifier)';
const APP = 'com.p697.clawket';
const groupOf = id => '$(AppIdentifierPrefix)' + id + '.push';

/** The store app and the separate QA app may be notified, each with keys the other cannot read. */
function identity(id, environment, qa) {
  if (id === APP || (qa && id === APP + '.qa' && environment === 'development')) return { bundle: id + '.notice', group: groupOf(id) };
  throw Error('The signed notification group belongs only to Clawket, or to its QA app in development');
}

function entitlements(input, environment, group = groupOf(APP)) {
  if (!['development', 'production'].includes(environment)) throw Error('Set an explicit iOS push environment.');
  const existing = input['keychain-access-groups'] || [];
  if (!Array.isArray(existing) || existing[0] === group) throw Error('Unexpected primary Keychain group');
  return {
    ...input, 'aps-environment': environment,
    'keychain-access-groups': [...new Set([...(existing.length ? existing : [DEFAULT]), group])],
  };
}

function words(locale) {
  const read = name => JSON.parse(fs.readFileSync(path.join(__dirname, '../../../packages', name, 'src/locales', locale + '.json')));
  const inbox = read('inbox');
  const ui = read('ui');
  const entries = { 'notify.other': inbox['notify.other'], 'notify.notSent': inbox['notify.notSent'],
    'notify.alreadyHandled': inbox['notify.alreadyHandled'], 'conv.unsureWhy': ui['conv.unsureWhy'], 'composer.send': ui['composer.send'] };
  return Object.entries(entries).map(([name, value]) => {
    if (!value) throw Error('Missing phone notification phrase in ' + locale);
    return JSON.stringify(name) + ' = ' + JSON.stringify(value) + ';';
  }).join('\n') + '\n';
}

function create(project, bundle) {
  const main = project.getFirstTarget()?.uuid;
  if (!main || !project.pbxNativeTargetSection()[main]) throw Error('Missing application target for notification extension');
  const found = Object.entries(project.pbxNativeTargetSection()).find(([, t]) => t?.name?.replaceAll('"', '') === NAME);
  const existing = found?.[0];
  const uuid = existing || project.addTarget(NAME, 'app_extension', NAME, bundle).uuid;
  if (!existing) {
    project.addBuildPhase(['NotificationService.swift', 'NotifySeal.swift', 'PushKeys.swift'].map(file => NAME + '/' + file),
      'PBXSourcesBuildPhase', 'Sources', uuid);
    project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', uuid);
    project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', uuid);
    // Expo can run this plugin before widgets. xcode requires a logical Resources group.
    if (!project.pbxGroupByName('Resources')) {
      const group = project.addPbxGroup([], 'Resources');
      project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);
      delete project.pbxGroupByName('Resources').path;
    }
    const variant = project.pbxCreateVariantGroup('Localizable.strings');
    project.addToPbxGroup(variant, project.getFirstProject().firstProject.mainGroup);
    for (const target of [uuid, main]) {
      const resource = { uuid: project.generateUuid(), fileRef: variant, basename: 'Localizable.strings', target };
      project.addToPbxBuildFileSection(resource);
      project.addToPbxResourcesBuildPhase(resource);
    }
    for (const { code } of SUPPORTED_LOCALES) {
      const folder = code + '.lproj';
      const file = project.addResourceFile(NAME + '/' + folder + '/Localizable.strings', { variantGroup: true, target: uuid }, variant);
      if (!file) throw Error('Could not register notification language ' + code);
      project.pbxFileReferenceSection()[file.fileRef].name = JSON.stringify(code);
      project.addKnownRegion(code);
    }
  }
  const target = project.pbxNativeTargetSection()[uuid];
  const list = project.pbxXCConfigurationList()[target.buildConfigurationList]?.buildConfigurations;
  if (!list?.length) throw Error('Missing notification build configuration');
  return list.map(({ value }) => {
    const settings = project.pbxXCBuildConfigurationSection()[value]?.buildSettings;
    if (!settings) throw Error('Missing notification target settings');
    return settings;
  });
}

module.exports = function withNotificationService(config) {
  if (process.env.CLAWKET_ANDROID_PUSH === '1') {
    config = withAndroidManifest(config, mod => {
      const manifest = mod.modResults.manifest;
      const app = manifest.application?.[0];
      if (!app) throw Error('Missing application for the phone notification service');
      manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
      const name = 'expo.modules.notifications.service.ExpoFirebaseMessagingService';
      app.service = [...(app.service || []).filter(row => row.$['android:name'] !== name),
        { $: { 'android:name': name, 'tools:node': 'remove' } }];
      return mod;
    });
  }
  const environment = process.env.CLAWKET_IOS_PUSH_ENV;
  if (!environment) return config;
  const { bundle, group } = identity(config.ios.bundleIdentifier, environment, process.env.CLAWKET_IOS_QA === '1');
  const extensions = config.extra?.eas?.build?.experimental?.ios?.appExtensions;
  if (extensions && !extensions.some(entry => entry.targetName === NAME)) extensions.push({
    targetName: NAME, bundleIdentifier: bundle, entitlements: { 'keychain-access-groups': [group] },
  });
  config = withEntitlementsPlist(config, mod => {
    mod.modResults = entitlements(mod.modResults, environment, group);
    return mod;
  });
  config = withInfoPlist(config, mod => {
    mod.modResults.ClawketPushGroup = group;
    mod.modResults.UIBackgroundModes = [...new Set([...(mod.modResults.UIBackgroundModes || []), 'remote-notification'])];
    return mod;
  });
  return withXcodeProject(config, mod => {
    const { projectRoot: root, platformProjectRoot } = mod.modRequest;
    const dst = path.join(platformProjectRoot, NAME);
    fs.mkdirSync(dst, { recursive: true });
    for (const file of ['PushKeys.swift', 'NotifySeal.swift', 'NotificationService.swift']) {
      const base = file === 'NotificationService.swift' ? 'native-notice/ios' : 'modules/clawket-push/ios';
      fs.copyFileSync(path.join(root, base, file), path.join(dst, file));
    }
    for (const { code } of SUPPORTED_LOCALES) {
      const folder = path.join(dst, code + '.lproj');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'Localizable.strings'), words(code));
    }
    fs.writeFileSync(path.join(dst, 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
      '<key>CFBundleIdentifier</key><string>$(PRODUCT_BUNDLE_IDENTIFIER)</string><key>CFBundlePackageType</key><string>XPC!</string>' +
      '<key>CFBundleExecutable</key><string>$(EXECUTABLE_NAME)</string><key>CFBundleName</key><string>ClawketNotice</string>' +
      '<key>CFBundleShortVersionString</key><string>$(MARKETING_VERSION)</string><key>CFBundleVersion</key><string>$(CURRENT_PROJECT_VERSION)</string>' +
      '<key>ClawketPushGroup</key><string>' + group + '</string><key>NSExtension</key><dict>' +
      '<key>NSExtensionPointIdentifier</key><string>com.apple.usernotifications.service</string>' +
      '<key>NSExtensionPrincipalClass</key><string>$(PRODUCT_MODULE_NAME).NotificationService</string></dict></dict></plist>');
    fs.writeFileSync(path.join(dst, NAME + '.entitlements'), '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
      '<key>keychain-access-groups</key><array><string>' + group + '</string></array></dict></plist>');
    for (const settings of create(mod.modResults, bundle)) Object.assign(settings, {
      PRODUCT_BUNDLE_IDENTIFIER: JSON.stringify(bundle), CODE_SIGN_ENTITLEMENTS: NAME + '/' + NAME + '.entitlements',
      INFOPLIST_FILE: NAME + '/Info.plist', GENERATE_INFOPLIST_FILE: 'NO', SWIFT_VERSION: '5.0',
      IPHONEOS_DEPLOYMENT_TARGET: '16.4', TARGETED_DEVICE_FAMILY: '"1,2"', APPLICATION_EXTENSION_API_ONLY: 'YES',
      CODE_SIGN_STYLE: 'Automatic', CURRENT_PROJECT_VERSION: mod.ios.buildNumber || '1', MARKETING_VERSION: mod.version,
      ...(mod.ios.appleTeamId ? { DEVELOPMENT_TEAM: mod.ios.appleTeamId } : {}),
    });
    return mod;
  });
};
module.exports.entitlements = entitlements;
module.exports.create = create;
module.exports.identity = identity;
module.exports.words = words;
