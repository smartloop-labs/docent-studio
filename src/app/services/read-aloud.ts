import { getVoice, getVoiceModel } from '@/app/services/speech.service';

/** Where a reading is: making the audio, playing it, or done. */
export type ReadingPhase = 'idle' | 'loading' | 'playing';

export type Reading = { stop: () => void };

/** What is being read now: one reading at a time across the whole app. */
type Playback = {
  context: AudioContext;
  source?: AudioBufferSourceNode;
  stopped: boolean;
  onPhase: (phase: ReadingPhase) => void;
};
let active: Playback | null = null;

function stop(playback: Playback) {
  if (playback.stopped) return;
  playback.stopped = true;
  if (active === playback) active = null;
  try {
    playback.source?.stop();
  } catch {
    // Not started yet.
  }
  void playback.context.close();
  playback.onPhase('idle');
}

/**
 * Read `text` (a reply's markdown) aloud with the model and voice chosen in
 * Settings, or `voice` in its place. Stops whatever else was reading.
 * `onPhase` hears each change; `onError` a message fit to show.
 */
export function readAloud(
  text: string,
  onPhase: (phase: ReadingPhase) => void,
  onError: (message: string) => void,
  voice?: string,
): Reading {
  if (active) stop(active);
  const playback: Playback = { context: new AudioContext(), stopped: false, onPhase };
  active = playback;
  onPhase('loading');
  void (async () => {
    const [model, chosen] = await Promise.all([getVoiceModel(), voice ?? getVoice()]);
    const result = await window.electronAPI?.speakText(text, model, chosen);
    if (playback.stopped) return;
    if (!result?.success || !result.audio) {
      onError(result?.error ?? 'This could not be read aloud.');
      stop(playback);
      return;
    }
    const bytes = result.audio;
    const audio = await playback.context.decodeAudioData(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
    if (playback.stopped) return;
    const source = playback.context.createBufferSource();
    source.buffer = audio;
    source.connect(playback.context.destination);
    source.onended = () => stop(playback);
    playback.source = source;
    source.start();
    onPhase('playing');
  })();
  return { stop: () => stop(playback) };
}
