const { execFileSync } = require('node:child_process');
const { withDangerousMod } = require('expo/config-plugins');

// Prebuild must create the iOS resource folder before pod install. The native build
// repeats this step, because a local build need not run prebuild first.
module.exports = function withClientBundle(config) {
  for (const platform of ['ios', 'android']) {
    config = withDangerousMod(config, [platform, async (mod) => {
      execFileSync(process.execPath, ['scripts/build-client.mjs', platform], {
        cwd: mod.modRequest.projectRoot, stdio: 'inherit',
      });
      return mod;
    }]);
  }
  return config;
};
