/** @type {import('jest').Config} */
const config = {
  // Owner rule (root AGENTS.md, Local Test Resource Rule): never run at full
  // parallelism. The default of one worker per core froze the development machine.
  maxWorkers: 2,
  testMatch: ['**/*.test.ts', '**/*.test.tsx'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', {
      tsconfig: 'tsconfig.jest.json',
      diagnostics: false,
    }],
    // ESM-only dependencies used by host tests need CommonJS lowering.
    'node_modules/@react-navigation/routers/.*\\.js$': 'babel-jest',
    'node_modules[/\\\\]remend[/\\\\]dist[/\\\\]index\\.js$': 'babel-jest',
    'node_modules[/\\\\]@noble[/\\\\].*\\.js$': 'babel-jest',
    // The history window regression exercises FlashList's installed tracker,
    // rather than a second implementation of its engaged-row calculation.
    'node_modules[/\\\\]@shopify[/\\\\]flash-list[/\\\\]dist[/\\\\](recyclerview/helpers/(EngagedIndicesTracker|ConsecutiveNumbers)|native/config/PlatformHelper)\\.js$': 'babel-jest',
  },
  transformIgnorePatterns: [
    'node_modules/(?!(tweetnacl|js-sha256|remend|@noble|@react-navigation/routers)/|@shopify/flash-list/src/|@shopify/flash-list/dist/(recyclerview/helpers/(EngagedIndicesTracker|ConsecutiveNumbers)|native/config/PlatformHelper)\\.js$)',
  ],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
  setupFiles: ['./jest.setup.ts'],
  setupFilesAfterEnv: ['./jest.setup-after-env.ts'],
  testEnvironment: 'node',
  moduleNameMapper: {
    // remend exposes only an `import` export condition, which Jest's CommonJS resolver skips.
    '^remend$': ['<rootDir>/node_modules/remend/dist/index.js', '<rootDir>/../../node_modules/remend/dist/index.js'],
    '^react-native$': '<rootDir>/__mocks__/react-native.ts',
    '^@mattermost/react-native-paste-input$': '<rootDir>/__mocks__/react-native-paste-input.tsx',
  },
};

module.exports = config;
