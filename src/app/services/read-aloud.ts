import { getLocalApiEndpoint } from '@/app/constants';
import { toSpeakable } from '@/app/services/speakable-text';
import { getVoice, getVoiceModel, getVoiceSpeed } from '@/app/services/speech.service';

/** Where a reading is: making the first sentence, playing, or done. */
export type ReadingPhase = 'idle' | 'loading' | 'playing';

export type Reading = { stop: () => void };

/** What the framework reads aloud at: 16-bit mono PCM. */
const SAMPLE_RATE = 24_000;
/** A little lead before the first piece, so it never starts clipped. */
const LEAD_SECONDS = 0.05;

/** What is being read now: one reading at a time across the whole app. */
type Playback = {
  context: AudioContext;
  abort: AbortController;
  /** When the next piece starts, on the context's clock. */
  next: number;
  /** Pieces scheduled and not yet finished. */
  playing: number;
  /** The whole reply has arrived. */
  received: boolean;
  stopped: boolean;
  onPhase: (phase: ReadingPhase) => void;
};
let active: Playback | null = null;

function stop(playback: Playback) {
  if (playback.stopped) return;
  playback.stopped = true;
  if (active === playback) active = null;
  // Closing the request is what tells the framework to stop reading.
  playback.abort.abort();
  void playback.context.close();
  playback.onPhase('idle');
}

/** Play one piece of 16-bit little-endian samples after what is queued. */
function schedule(playback: Playback, bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = bytes.byteLength >> 1;
  if (!count) return;
  const buffer = playback.context.createBuffer(1, count, SAMPLE_RATE);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < count; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
  const source = playback.context.createBufferSource();
  source.buffer = buffer;
  source.connect(playback.context.destination);
  const at = Math.max(playback.next, playback.context.currentTime + LEAD_SECONDS);
  source.start(at);
  playback.next = at + buffer.duration;
  playback.playing += 1;
  source.onended = () => {
    playback.playing -= 1;
    if (playback.received && playback.playing === 0) stop(playback);
  };
}

/** The framework's words for a failed request, when it gave any. */
async function failure(response: Response): Promise<string> {
  const body = await response.json().catch(() => null);
  return typeof body?.detail === 'string' && body.detail ? body.detail : 'This could not be read aloud.';
}

/**
 * Read `text` (a reply's markdown) aloud with the model, voice and speed
 * chosen in Settings, or `voice` in place of the chosen one. Playing starts
 * with the first sentence, while the rest is still being made. Stops
 * whatever else was reading. `onPhase` hears each change; `onError` a
 * message fit to show.
 */
export function readAloud(
  text: string,
  onPhase: (phase: ReadingPhase) => void,
  onError: (message: string) => void,
  voice?: string,
): Reading {
  if (active) stop(active);
  const playback: Playback = {
    context: new AudioContext(),
    abort: new AbortController(),
    next: 0,
    playing: 0,
    received: false,
    stopped: false,
    onPhase,
  };
  active = playback;
  onPhase('loading');
  void (async () => {
    const input = toSpeakable(text);
    if (!input) throw new Error('There is nothing here to read aloud.');
    const [base, model, chosen, speed] = await Promise.all([
      getLocalApiEndpoint(),
      getVoiceModel(),
      voice ?? getVoice(),
      getVoiceSpeed(),
    ]);
    if (!base) throw new Error('Docent is still starting. Try again in a moment.');
    const response = await fetch(`${base}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input, model, voice: chosen, speed, response_format: 'pcm' }),
      signal: playback.abort.signal,
    });
    if (!response.ok) throw new Error(await failure(response));
    if (!response.body) throw new Error('This could not be read aloud.');
    const reader = response.body.getReader();
    // A sample split across two reads waits for its other byte.
    let carry: Uint8Array | null = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (playback.stopped) return;
      if (done) break;
      let bytes = value;
      if (carry) {
        bytes = new Uint8Array(carry.length + value.length);
        bytes.set(carry);
        bytes.set(value, carry.length);
        carry = null;
      }
      if (bytes.length % 2) {
        carry = bytes.slice(-1);
        bytes = bytes.subarray(0, bytes.length - 1);
      }
      const first = playback.playing === 0 && playback.next === 0;
      schedule(playback, bytes);
      if (first) onPhase('playing');
    }
    playback.received = true;
    if (playback.playing === 0) stop(playback);
  })().catch((err: unknown) => {
    if (playback.stopped) return;
    onError(err instanceof Error ? err.message : 'This could not be read aloud.');
    stop(playback);
  });
  return { stop: () => stop(playback) };
}

/** How long a warm-up is trusted: the framework keeps the voice loaded for
 *  five minutes after it was last used. */
const WARM_FOR_MS = 4 * 60_000;
let warmedAt = 0;

/**
 * Have the framework load the chosen voice model now, so the next reading
 * starts at once: when the speaker is about to be pressed, or after someone
 * talked to the chat. Cheap to call often; failures are left to the reading.
 */
export function warmReadAloud(): void {
  if (Date.now() - warmedAt < WARM_FOR_MS) return;
  warmedAt = Date.now();
  void (async () => {
    const [base, model] = await Promise.all([getLocalApiEndpoint(), getVoiceModel()]);
    if (!base) return;
    await fetch(`${base}/v1/audio/prepare?model=${encodeURIComponent(model)}`, { method: 'POST' });
  })().catch(() => {
    warmedAt = 0;
  });
}
