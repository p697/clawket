const baseConfig = require('./app.json');
const packageJson = require('./package.json');

function computeAndroidVersionCode(version) {
  const coreVersion = String(version || '0.0.0').split('-')[0];
  const parts = coreVersion.split('.').map((part) => {
    const value = Number.parseInt(part, 10);
    return Number.isFinite(value) ? value : 0;
  });
  while (parts.length < 3) {
    parts.push(0);
  }
  return (parts[0] * 10000) + (parts[1] * 100) + parts[2];
}

function resolveAndroidVersionCode(version) {
  const override = process.env.EXPO_ANDROID_VERSION_CODE?.trim();
  if (override) {
    const parsed = Number.parseInt(override, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }

    throw new Error(`Invalid EXPO_ANDROID_VERSION_CODE: ${override}`);
  }

  return computeAndroidVersionCode(version);
}

module.exports = ({ config }) => {
  let expoConfig = config ?? baseConfig.expo ?? {};
  if (process.env.CLAWKET_IOS_QA === '1') {
    if (process.env.CLAWKET_OFFICIAL_BUILD !== '0') throw new Error('iOS QA requires an explicit non-official build.');
    // Keep the app, its share extension, its group and its deep links separate from an installed store copy.
    expoConfig = structuredClone(expoConfig);
    const id = 'com.p697.clawket.qa';
    expoConfig.scheme = 'clawket-qa';
    expoConfig.ios = {
      ...expoConfig.ios,
      bundleIdentifier: id,
      associatedDomains: [],
      infoPlist: { ...expoConfig.ios?.infoPlist, CFBundleDisplayName: 'Clawket QA' },
    };
    const extensions = expoConfig.extra?.eas?.build?.experimental?.ios?.appExtensions ?? [];
    for (const extension of extensions) {
      if (extension.targetName !== 'expo-sharing-extension') continue;
      extension.bundleIdentifier = id + '.expo-sharing-extension';
      extension.entitlements['com.apple.security.application-groups'] = ['group.' + id];
    }
  }
  if (process.env.CLAWKET_ANDROID_QA === '1' && process.env.EXPO_PUBLIC_CLIENT_DEMO === '1') {
    if (process.env.CLAWKET_OFFICIAL_BUILD !== '0') throw new Error('Android demo requires an explicit non-official build.');
    // Gradle supplies the .qa application ID. Never offer this example for the store app's links.
    expoConfig = { ...expoConfig, scheme: 'clawket-qa', android: { ...expoConfig.android, intentFilters: [] } };
  }
  const version = String(packageJson.version || '0.0.0');
  const appleTeamId = process.env.EXPO_APPLE_TEAM_ID?.trim();
  const easOwner = process.env.EXPO_EAS_OWNER?.trim();
  const easProjectId = process.env.EXPO_EAS_PROJECT_ID?.trim();

  return {
    ...expoConfig,
    version,
    ...(easOwner ? { owner: easOwner } : {}),
    extra: {
      ...expoConfig.extra,
      eas: {
        ...expoConfig.extra?.eas,
        ...(easProjectId ? { projectId: easProjectId } : {}),
      },
    },
    ios: {
      ...expoConfig.ios,
      ...(appleTeamId ? { appleTeamId } : {}),
    },
    android: {
      ...expoConfig.android,
      versionCode: resolveAndroidVersionCode(version),
    },
  };
};
