import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checker = readFileSync(path.join(appRoot, 'scripts', 'check-ui-style.mjs'), 'utf8');
const failures = [];
let checked = 0;

function run({
  baseline = {},
  source = 'export const styles = {};\n',
  screenSource = 'export const screen = {};\n',
  screenFile = 'SelfTestScreen.tsx',
  componentFile = 'SelfTest.tsx',
  appSource = 'export default function App() { return null; }\n',
  dependencies = {},
  args = [],
  omitBaseline = false,
  omitScreensDirectory = false,
  omitComponentsDirectory = false,
  omitComponentFile = false,
}) {
  const sandbox = mkdtempSync(path.join(appRoot, '.check-ui-style-selftest-'));
  try {
    mkdirSync(path.join(sandbox, 'scripts'), { recursive: true });
    if (!omitComponentsDirectory) {
      mkdirSync(path.join(sandbox, 'src', 'components'), { recursive: true });
    }
    if (!omitScreensDirectory) {
      mkdirSync(path.join(sandbox, 'src', 'screens'), { recursive: true });
    }
    writeFileSync(path.join(sandbox, 'scripts', 'check-ui-style.mjs'), checker);
    if (!omitBaseline) {
      writeFileSync(
        path.join(sandbox, 'scripts', 'ui-style-baseline.json'),
        typeof baseline === 'string' ? baseline : `${JSON.stringify(baseline)}\n`,
      );
    }
    if (!omitComponentsDirectory && !omitComponentFile) {
      const componentPath = path.join(sandbox, 'src', 'components', componentFile);
      mkdirSync(path.dirname(componentPath), { recursive: true });
      writeFileSync(componentPath, source);
    }
    if (!omitScreensDirectory) {
      const screenPath = path.join(sandbox, 'src', 'screens', screenFile);
      mkdirSync(path.dirname(screenPath), { recursive: true });
      writeFileSync(screenPath, screenSource);
    }
    writeFileSync(path.join(sandbox, 'App.tsx'), appSource);
    writeFileSync(path.join(sandbox, 'package.json'), JSON.stringify({ dependencies }));
    return spawnSync(
      process.execPath,
      [path.join(sandbox, 'scripts', 'check-ui-style.mjs'), ...args],
      { encoding: 'utf8' },
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

function expectPass(label, input, marker = 'ui-style check passed') {
  checked += 1;
  const result = run(input);
  if (
    result.status !== 0
    || !result.stdout.includes(marker)
    || !result.stdout.includes('[check-ui-style] scanned 2 UI source files')
    || !result.stdout.includes('[check-ui-style] canonical token coverage:')
    || !result.stdout.includes('[check-ui-style] M5 tracked debt:')
  ) {
    failures.push(`${label}: expected pass, got ${result.status}: ${(result.stdout + result.stderr).trim()}`);
  }
}

function expectFailure(label, input, marker) {
  checked += 1;
  const result = run(input);
  const output = result.stdout + result.stderr;
  if (result.status === 0 || !output.includes('[check-ui-style] failed') || !output.includes(marker)) {
    failures.push(`${label}: expected ${marker} failure, got ${result.status}: ${output.trim()}`);
  }
}

expectPass('matching per-file baseline', {
  baseline: { 'src/components/SelfTest.tsx': { 'font-size-literal': 1 } },
  source: 'export const styles = { label: { fontSize: 12 } };\n',
});

expectFailure('one fixed rule cannot offset a different regression', {
  baseline: { 'src/components/SelfTest.tsx': { 'font-size-literal': 1 } },
  source: "export const styles = { label: { color: '#fff' } };\n",
}, 'hardcoded-color');

expectFailure('baseline update cannot trade one improvement for another regression', {
  baseline: { 'src/components/SelfTest.tsx': { 'font-size-literal': 1 } },
  source: "export const styles = { label: { color: '#fff' } };\n",
  args: ['--update'],
}, 'baseline update refused');

expectPass('baseline update accepts a strict decrease', {
  baseline: { 'src/components/SelfTest.tsx': { 'font-size-literal': 1 } },
  args: ['--update'],
}, 'ui-style baseline updated');

expectFailure('local numeric aliases remain visible', {
  source: 'const LABEL = 14; export const styles = { label: { fontSize: LABEL } };\n',
}, 'font-size-literal');

expectFailure('removed structural token aliases fail closed', {
  source: "import { FontSize } from '../theme/tokens'; export const size = FontSize.md;\n",
}, 'FontSize.md is not a canonical 3.0 token');

expectFailure('removed spring motion alias fails closed', {
  source: "import { SpringPreset } from '../theme/tokens'; export const motion = SpringPreset.sheet;\n",
}, 'SpringPreset is a removed token alias');

expectFailure('removed timing motion alias fails closed', {
  source: "import { TimingPreset } from '../theme/tokens'; export const motion = TimingPreset.fast;\n",
}, 'TimingPreset is a removed token alias');

expectFailure('removed semantic color aliases fail closed', {
  source: 'export const color = (colors) => colors.primary;\n',
}, 'primary is a removed theme color alias');

expectFailure('aliased theme colors cannot bypass the semantic color gate', {
  source: 'export const color = (theme) => { const c = theme.colors as Record<string, string>; return c.primary; };\n',
}, 'primary is a removed theme color alias');

expectFailure('destructured theme colors cannot bypass the semantic color gate', {
  source: 'export const color = (theme) => { const { primary: action } = theme.colors; return action; };\n',
}, 'primary is a removed theme color alias');

expectFailure('the removed legacy theme type cannot return', {
  source: 'export type LegacyThemeColorAliases = { primary: string };\n',
}, 'LegacyThemeColorAliases is removed');

expectFailure('native keyboard avoider is ratcheted', {
  source: "import { KeyboardAvoidingView } from 'react-native'; export const x = KeyboardAvoidingView;\n",
}, 'native-keyboard-avoider');

const chatKeyboardFallback = `
import { KeyboardAvoidingView as NativeKeyboardAvoidingView, Platform } from 'react-native';
import { AndroidChatKeyboardAvoider } from '../../components/chat/AndroidChatKeyboardAvoider';
export function ThreadView() {
  const KeyboardAvoidingView = Platform.OS === 'ios' ? NativeKeyboardAvoidingView : AndroidChatKeyboardAvoider;
  return <KeyboardAvoidingView behavior="padding" />;
}`;
expectPass('only the reviewed platform chat padding exception is permitted', {
  screenFile: 'Thread/ThreadView.tsx', screenSource: chatKeyboardFallback,
});
expectFailure('chat keyboard padding must retain the reviewed iOS branch', {
  screenFile: 'Thread/ThreadView.tsx', screenSource: chatKeyboardFallback.replace("=== 'ios'", "=== 'android'"),
}, 'native-keyboard-avoider');
expectFailure('chat keyboard padding must retain the scoped Android component', {
  screenFile: 'Thread/ThreadView.tsx', screenSource: chatKeyboardFallback.replace(': AndroidChatKeyboardAvoider;', ': NativeKeyboardAvoidingView;'),
}, 'native-keyboard-avoider');
expectFailure('chat keyboard padding cannot be reassigned', {
  screenFile: 'Thread/ThreadView.tsx', screenSource: chatKeyboardFallback.replace('const KeyboardAvoidingView', 'let KeyboardAvoidingView'),
}, 'native-keyboard-avoider');
expectFailure('chat keyboard padding requires the reviewed padding behavior', {
  screenFile: 'Thread/ThreadView.tsx', screenSource: chatKeyboardFallback.replace('behavior="padding"', 'behavior="height"'),
}, 'native-keyboard-avoider');
expectFailure('chat keyboard padding cannot also import a controller avoider', {
  screenFile: 'Thread/ThreadView.tsx', screenSource: chatKeyboardFallback
    + "\nimport { KeyboardAvoidingView as ControllerKeyboardAvoidingView } from 'react-native-keyboard-controller';\n",
}, 'native-keyboard-avoider');
expectFailure('the native keyboard exception does not apply to other screens', {
  source: chatKeyboardFallback,
}, 'native-keyboard-avoider');
expectFailure('a valid chat fallback cannot authorize a second native alias', {
  screenFile: 'Thread/ThreadView.tsx', screenSource: chatKeyboardFallback
    + "\nimport { KeyboardAvoidingView as UnsafeAvoider } from 'react-native';\n",
}, 'native-keyboard-avoider');
expectFailure('a valid chat fallback cannot authorize direct native rendering', {
  screenFile: 'Thread/ThreadView.tsx', screenSource: chatKeyboardFallback.replace('<KeyboardAvoidingView behavior="padding" />', '<NativeKeyboardAvoidingView behavior="padding" />'),
}, 'native-keyboard-avoider');
expectFailure('the stable choice must belong to the actual chat component', {
  screenFile: 'Thread/ThreadView.tsx', screenSource: chatKeyboardFallback.replace('function ThreadView()', 'function UnusedExample()'),
}, 'native-keyboard-avoider');

expectFailure('native bottom-tab dependency is forbidden', {
  dependencies: { 'react-native-bottom-tabs': '^1.1.0' },
}, 'react-native-bottom-tabs');

expectFailure('native bottom-tab adapter import is forbidden', {
  appSource: "import { createNativeBottomTabNavigator } from '@bottom-tabs/react-navigation';\n",
}, '@bottom-tabs/react-navigation');

expectFailure('native bottom-tab adapter import is forbidden below src', {
  screenSource: "import { createNativeBottomTabNavigator } from '@bottom-tabs/react-navigation';\nexport const Tabs = createNativeBottomTabNavigator();\n",
}, 'src/screens/SelfTestScreen.tsx imports @bottom-tabs/react-navigation');

expectFailure('screen content cannot reserve JS tab height again', {
  source: "import { useTabBarHeight } from '../hooks/useTabBarHeight'; export const x = useTabBarHeight;\n",
}, 'useTabBarHeight is not allowed after the single-root-stack migration');

expectFailure('native switches cannot bypass the themed control', {
  source: "import { Switch } from 'react-native'; export const x = <Switch value />;\n",
}, 'native Switch is reserved');

expectFailure('native text inputs cannot bypass shared field chrome', {
  source: "import { TextInput } from 'react-native'; export const x = <TextInput />;\n",
}, 'native TextInput is reserved');

expectFailure('aliased native text inputs cannot bypass composition safety', {
  source: "import { TextInput as NativeInput, View } from 'react-native'; export const x = <><NativeInput /><View /></>;\n",
}, 'native TextInput is reserved');

expectFailure('namespace native text inputs cannot bypass composition safety', {
  source: "import * as RN from 'react-native'; export const x = <RN.TextInput />;\n",
}, 'native TextInput is reserved');

expectPass('TextInput type references are not mistaken for native JSX hosts', {
  source: "import type { TextInput } from 'react-native'; export type Ref = TextInput;\n",
});

expectPass('CompositionSafeTextInput owns the sole native input host', {
  componentFile: 'ui/CompositionSafeTextInput.tsx',
  source: "import { TextInput } from 'react-native'; export const x = <TextInput />;\n",
});

expectFailure('business components cannot assemble sheet chrome from the UI barrel', {
  componentFile: 'chat/ModelPickerModal.tsx',
  source: "import { SheetHeader as Header } from '../ui'; export const x = <Header closeAccessibilityLabel='Close' onClose={() => {}} />;\n",
}, 'sheet chrome primitive SheetHeader is reserved');

expectFailure('business components cannot import sheet chrome modules directly', {
  componentFile: 'chat/ModelPickerModal.tsx',
  source: "import { SheetBackdrop } from '../ui/SheetBackdrop'; export const x = SheetBackdrop;\n",
}, 'sheet chrome primitive SheetBackdrop is reserved');

expectFailure('namespace imports cannot bypass sheet chrome ownership', {
  componentFile: 'chat/ModelPickerModal.tsx',
  source: "import * as UI from '../ui'; export const x = UI.AdaptiveBottomSheetModal;\n",
}, 'sheet chrome primitive AdaptiveBottomSheetModal is reserved');

expectPass('canonical UI primitives may own sheet chrome', {
  componentFile: 'ui/Sheet.tsx',
  source: "import { SheetHeader } from './SheetHeader'; export const x = SheetHeader;\n",
});

expectFailure('sheet header actions cannot hand-roll a FloatingButton', {
  componentFile: 'chat/ModelPickerModal.tsx',
  source: "import { FloatingButton, Sheet } from '../ui'; export const x = <Sheet headerRight={<FloatingButton onPress={() => {}} />} />;\n",
}, 'FloatingButton inside headerRight');

expectFailure('sheet header actions cannot hide a FloatingButton behind a conditional', {
  componentFile: 'chat/ModelPickerModal.tsx',
  source: "import { FloatingButton, Sheet } from '../ui'; export const x = (ok: boolean) => <Sheet headerRight={ok ? <FloatingButton onPress={() => {}} /> : undefined} />;\n",
}, 'FloatingButton inside headerRight');

expectFailure('sheet header actions cannot use a namespaced floating button', {
  componentFile: 'chat/ModelPickerModal.tsx',
  source: "import * as UI from '../ui'; export const x = <UI.Sheet headerRight={<UI.FloatingButton onPress={() => {}} />} />;\n",
}, 'FloatingButton inside headerRight');

expectPass('sheet header actions use SheetHeaderButton', {
  componentFile: 'chat/ModelPickerModal.tsx',
  source: "import { Sheet, SheetHeaderButton } from '../ui'; export const x = <Sheet headerRight={<SheetHeaderButton onPress={() => {}} />} />;\n",
});

expectFailure('sheet bodies cannot scroll a stock ScrollView', {
  componentFile: 'chat/RunSheet.tsx',
  source: "import { ScrollView } from 'react-native'; import { Sheet } from '../ui'; export const x = <Sheet><ScrollView><></></ScrollView></Sheet>;\n",
}, 'ScrollView inside Sheet');

expectFailure('sheet bodies cannot hide a stock list behind an import alias or a conditional', {
  componentFile: 'chat/OptionSheet.tsx',
  source: "import { FlatList as List } from 'react-native'; import { Sheet } from '../ui'; export const x = (ok: boolean) => <Sheet>{ok ? <List data={[]} renderItem={() => null} /> : null}</Sheet>;\n",
}, 'FlatList inside Sheet');

expectPass('sheet bodies scroll through the Gorhom-integrated scrollables', {
  componentFile: 'chat/RunSheet.tsx',
  source: "import { BottomSheetScrollView } from '@gorhom/bottom-sheet'; import { Sheet } from '../ui'; export const x = <Sheet snapPoints={['68%', '92%']}><BottomSheetScrollView><></></BottomSheetScrollView></Sheet>;\n",
});

expectPass('a horizontal strip inside a sheet and a page scroll view are unaffected', {
  componentFile: 'chat/Panel.tsx',
  source: "import { ScrollView } from 'react-native'; import { Sheet } from '../ui'; export const x = <><ScrollView><></></ScrollView><Sheet><ScrollView horizontal><></></ScrollView></Sheet></>;\n",
});

expectFailure('a corrupted sheet body fails closed instead of passing the scrollable rule', {
  componentFile: 'chat/RunSheet.tsx',
  source: "import { ScrollView } from 'react-native'; import { Sheet } from '../ui'; export const x = <Sheet><ScrollView></Sheet>;\n",
}, 'parse failed');

expectPass('a page-level headerRight slot is not a sheet header', {
  componentFile: 'chat/SectionScreen.tsx',
  source: "import { FloatingButton } from '../ui'; import { Layout } from './Layout'; export const x = <Layout headerRight={<FloatingButton onPress={() => {}} />} />;\n",
});

expectPass('a FloatingButton outside the header slot is unaffected', {
  componentFile: 'chat/ModelPickerModal.tsx',
  source: "import { FloatingButton, Sheet } from '../ui'; export const x = <Sheet headerRight={undefined}><FloatingButton onPress={() => {}} /></Sheet>;\n",
});

expectFailure('business components cannot use the avatar-only agent palette', {
  componentFile: 'chat/ModelPickerModal.tsx',
  source: "import { agentPalette } from '../../theme/theme'; export const color = agentPalette[0];\n",
}, 'agentPalette is reserved for AgentAvatar');

expectPass('AgentAvatar owns the deterministic agent palette', {
  componentFile: 'ui/AgentAvatar.tsx',
  source: "import { agentPalette } from '../../theme/theme'; export const color = agentPalette[0];\n",
});

expectFailure('raw shadows cannot bypass dark-mode surface semantics', {
  source: "import { Shadow } from '../theme/tokens'; export const x = <View style={Shadow.md} />;\n",
}, 'raw Shadow tokens must go through');

expectFailure('list rows cannot use a hairline borderWidth', {
  componentFile: 'ui/RosterRow.tsx',
  source: [
    "import { StyleSheet } from 'react-native';",
    'export const styles = StyleSheet.create({',
    '  container: { borderWidth: StyleSheet.hairlineWidth },',
    '});',
    '',
  ].join('\n'),
}, 'list-row-border-width');

expectPass('non-row semantic surfaces may still use a hairline borderWidth', {
  source: [
    "import { StyleSheet } from 'react-native';",
    'export const styles = StyleSheet.create({',
    '  statusRing: { borderWidth: StyleSheet.hairlineWidth },',
    '});',
    '',
  ].join('\n'),
});

expectFailure('emoji literals cannot stand in for interface icons', {
  source: "const SEARCH_ICON = '🔎'; export const icon = SEARCH_ICON;\n",
}, 'emoji-icon-literal');

expectPass('emoji-bearing protocol text is not mistaken for an icon', {
  source: "export const imagePlaceholder = '📷 Image';\n",
});

expectPass('screens may use three distinct FontSize tokens', {
  screenSource: [
    "import { FontSize } from '../theme/tokens';",
    'export const styles = {',
    '  title: { fontSize: FontSize.title },',
    '  body: { fontSize: FontSize.body },',
    '  caption: { fontSize: FontSize.caption },',
    '};',
    '',
  ].join('\n'),
});

expectFailure('screens cannot use four distinct FontSize tokens', {
  screenSource: [
    "import { FontSize } from '../theme/tokens';",
    'export const styles = {',
    '  display: { fontSize: FontSize.display },',
    '  title: { fontSize: FontSize.title },',
    '  body: { fontSize: FontSize.body },',
    '  caption: { fontSize: FontSize.caption },',
    '};',
    '',
  ].join('\n'),
}, 'screen-font-size-budget');

expectFailure('malformed baseline fails loudly', {
  baseline: '{ broken json',
}, 'Missing or invalid baseline');

expectFailure('missing baseline fails loudly', {
  omitBaseline: true,
}, 'Missing or invalid baseline');

expectFailure('empty baseline file fails loudly', {
  baseline: '',
}, 'baseline file is empty');

expectFailure('empty per-file baseline counts fail loudly', {
  baseline: { 'src/components/SelfTest.tsx': {} },
}, 'empty counts');

expectFailure('missing scan root fails loudly', {
  omitScreensDirectory: true,
}, 'src/screens');

expectFailure('empty scan root fails loudly', {
  omitComponentFile: true,
}, 'contains no TypeScript UI sources');

expectFailure('empty UI source fails loudly', {
  source: '',
}, 'UI source file is empty');

expectFailure('malformed UI source fails loudly', {
  source: 'export const broken = <View>;\n',
}, 'parse failed');

expectFailure('corrupted token source fails closed', {
  source: "import { FontSize } from '../theme/tokens'; export const broken = FontSize.;\n",
}, 'canonical token validation parse failed');

expectPass('comfortable settings rows use the scoped canonical metric', {
  source: 'export const row = { minHeight: ControlSize.settingsRowComfortable };\n',
});

if (failures.length) {
  console.error('[check-ui-style-selftest] failed');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`[check-ui-style-selftest] ok (${checked} checker outcomes verified)`);
