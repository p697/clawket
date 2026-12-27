import * as Audio from 'expo-audio';
import { createVoiceSession } from './voice-session';
import { voiceCapture } from '../services/speech/voiceCapture';

jest.mock('../services/speech/speechRecordings', () => require('../services/speech/__tests__/recording-store.fixture'));
jest.mock('../services/speech/speechStream', () => ({ speechServiceUrl: 'wss://speech.example/v1/speech', connectSpeech: jest.fn() }));
jest.mock('../services/analytics/events', () => ({ analyticsEvents: { chatVoiceInputTapped: jest.fn(), chatVoiceInputFailed: jest.fn() } }));
jest.mock('../services/haptics', () => ({ triggerLightImpact: jest.fn() }));
jest.mock('../services/speech/voiceCapture', () => ({
  voiceCaptureAvailable: true,
  voiceCapture: { start: jest.fn(), stop: jest.fn(), onBuffer: () => ({ remove() {} }), onStatus: () => ({ remove() {} }) },
}));

it('cannot open the mic if a press was cancelled before the permission prompt answered', async () => {
  let grant!: () => void;
  const pending = new Promise<{ granted: boolean }>(resolve => { grant = () => resolve({ granted: true }); });
  (Audio.getRecordingPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false });
  (Audio.requestRecordingPermissionsAsync as jest.Mock).mockReturnValueOnce(pending);
  const transcript = jest.fn();
  const session = createVoiceSession(() => ({
    t: key => key, scope: 'test', phase: jest.fn(), level: jest.fn(), recovery: jest.fn(), saved: jest.fn(), transcript,
  }));
  const detach = session.attach();
  session.startVoiceInput();
  await Promise.resolve();
  expect(Audio.requestRecordingPermissionsAsync).toHaveBeenCalled();
  session.cancelVoiceInput();
  grant();
  await pending;
  for (let i = 0; i < 10; ++i) await Promise.resolve();
  expect(session.busy()).toBe(false);
  expect(voiceCapture.start).not.toHaveBeenCalled();
  expect(transcript).not.toHaveBeenCalled();
  detach();
});
