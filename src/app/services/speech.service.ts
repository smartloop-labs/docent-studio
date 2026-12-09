import { getLocalApiEndpoint } from '@/app/constants';
import { storageService } from '@/app/services/storage.service';

/**
 * Speech to text, done by the local framework (`/v1/audio/*`): Whisper runs
 * there, natively, so nothing said leaves the machine.
 */

/** What the framework's Whisper takes. */
export const SPEECH_SAMPLE_RATE = 16_000;

export type SpeechStatus = {
  /** This build of the framework can transcribe speech. */
  available: boolean;
  /** The speech model is on disk: the first sentence needs no download. */
  modelReady: boolean;
};

/** The speech model voice input uses, chosen in Settings. */
export const SPEECH_MODEL_SETTING = 'voice_input_model';
export const DEFAULT_SPEECH_MODEL = 'base';

export async function getSpeechModel(): Promise<string> {
  const saved = await storageService.getSetting(SPEECH_MODEL_SETTING);
  return typeof saved === 'string' && saved ? saved : DEFAULT_SPEECH_MODEL;
}

export async function setSpeechModel(id: string): Promise<void> {
  await storageService.setSetting(SPEECH_MODEL_SETTING, id);
}

/** The model replies are read aloud with, chosen in Settings. */
export const VOICE_MODEL_SETTING = 'voice_output_model';
export const DEFAULT_VOICE_MODEL = 'kokoro';

export async function getVoiceModel(): Promise<string> {
  const saved = await storageService.getSetting(VOICE_MODEL_SETTING);
  return typeof saved === 'string' && saved ? saved : DEFAULT_VOICE_MODEL;
}

export async function setVoiceModel(id: string): Promise<void> {
  await storageService.setSetting(VOICE_MODEL_SETTING, id);
}

/** The voice replies are read aloud in, chosen in Settings. */
export const VOICE_SETTING = 'voice_output_voice';
export const DEFAULT_VOICE = 'af_heart';

export async function getVoice(): Promise<string> {
  const saved = await storageService.getSetting(VOICE_SETTING);
  return typeof saved === 'string' && saved ? saved : DEFAULT_VOICE;
}

export async function setVoice(id: string): Promise<void> {
  await storageService.setSetting(VOICE_SETTING, id);
}

/** How fast replies are read, chosen in Settings: 1 is Kokoro's own pace. */
export const VOICE_SPEED_SETTING = 'voice_output_speed';
export const DEFAULT_VOICE_SPEED = 1;
export const VOICE_SPEED_RANGE = { min: 0.75, max: 1.5, step: 0.05 } as const;

export async function getVoiceSpeed(): Promise<number> {
  const saved = Number(await storageService.getSetting(VOICE_SPEED_SETTING));
  return Number.isFinite(saved) && saved >= VOICE_SPEED_RANGE.min && saved <= VOICE_SPEED_RANGE.max
    ? saved
    : DEFAULT_VOICE_SPEED;
}

export async function setVoiceSpeed(speed: number): Promise<void> {
  await storageService.setSetting(VOICE_SPEED_SETTING, speed);
}

const query = (model: string) => `?model=${encodeURIComponent(model)}`;

/** A failure whose message is already fit to show. */
export class SpeechError extends Error {}

const endpoint = async () => {
  const base = await getLocalApiEndpoint();
  if (!base) throw new SpeechError('Docent is still starting. Try again in a moment.');
  return base;
};

/** The framework's own words for what went wrong, when it gave any. */
const failure = async (response: Response) => {
  const body = await response.json().catch(() => null);
  const detail = typeof body?.detail === 'string' ? body.detail : '';
  // An older framework has no such route.
  if (response.status === 404) return new SpeechError("Voice input isn't part of this build.");
  return new SpeechError(detail || 'Voice input failed. Try again.');
};

export async function speechStatus(model: string): Promise<SpeechStatus> {
  const response = await fetch(`${await endpoint()}/v1/audio/status${query(model)}`);
  if (!response.ok) throw await failure(response);
  const body = await response.json();
  return { available: !!body.available, modelReady: !!body.model_ready };
}

/** Fetch the speech model if it isn't on disk yet, and load it. */
export async function prepareSpeech(model: string): Promise<void> {
  const response = await fetch(`${await endpoint()}/v1/audio/prepare${query(model)}`, { method: 'POST' });
  if (!response.ok) throw await failure(response);
}

/** Mono samples as a 16-bit WAV file. */
function wav(samples: Float32Array): Blob {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SPEECH_SAMPLE_RATE, true);
  view.setUint32(28, SPEECH_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([view], { type: 'audio/wav' });
}

/** What `samples` (mono, 16 kHz) say. */
export async function transcribeSpeech(samples: Float32Array, model: string): Promise<string> {
  const form = new FormData();
  form.append('file', wav(samples), 'speech.wav');
  form.append('model', model);
  const response = await fetch(`${await endpoint()}/v1/audio/transcriptions`, { method: 'POST', body: form });
  if (!response.ok) throw await failure(response);
  return String((await response.json()).text ?? '').trim();
}
