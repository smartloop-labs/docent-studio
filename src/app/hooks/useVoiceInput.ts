import { useCallback, useEffect, useRef, useState } from 'react';
import { prepareSpeech, speechStatus, transcribeSpeech, SpeechError, SPEECH_SAMPLE_RATE } from '@/app/services/speech.service';
import captureUrl from '@/app/workers/pcm-capture.worklet.js?url&no-inline';

/**
 * Speaking into the composer.
 *
 * Click once to start and again to stop. The words appear while they are
 * spoken: Whisper (run by the local framework, see speech.service) does not
 * stream, so the sentence in progress is transcribed again as it grows and
 * its text replaced,
 * and a sentence is settled, and its audio let go of, at the pause after it.
 * `onTranscript` is handed everything said so far each time it changes. The
 * text goes into the prompt rather than being sent, because a mishear is
 * cheap to fix there and expensive after.
 */

export type VoiceState =
  | { phase: 'idle' }
  /** `loading` is set while the speech model is still being fetched (first use). */
  /** `wave` is how loud the last couple of seconds were, oldest first, 0 to 1. */
  | { phase: 'listening'; level: number; wave: number[]; loading?: boolean }
  /** Stopped; the last words are being written. */
  | { phase: 'transcribing'; loading?: boolean }
  | { phase: 'error'; message: string };

const SAMPLE_RATE = SPEECH_SAMPLE_RATE;
/** Shorter than this is a slip of the finger, not speech. */
const MIN_SECONDS = 0.3;
/** Quieter than this throughout is silence (a muted or wrong microphone).
 *  Whisper does not return nothing for silence: it writes "you". */
const SILENCE_PEAK = 0.02;
/** How much more must be said before the sentence in progress is read again. */
const STEP_SECONDS = 0.5;
/** A gap this long ends a sentence. */
const PAUSE_SECONDS = 0.7;
/** A sentence with no pause in it is settled at this length anyway, so a pass
 *  stays inside Whisper's 30 s window. */
const MAX_SECONDS = 24;
/** Silence kept ahead of the next sentence, so its first sound isn't clipped. */
const LEAD_SECONDS = 0.3;
/** How many tenths of a second the wave shows. */
export const WAVE_BARS = 16;

const describe = (err: any): string => {
  const name = err?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Microphone access is off. Allow it for Docent Studio in System Settings.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found.';
  if (err instanceof SpeechError) return err.message;
  return 'Voice input failed. Try again.';
};

const peakOf = (samples: Float32Array, from = 0) => {
  let peak = 0;
  for (let i = Math.max(0, from); i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  return peak;
};

const join = (a: string, b: string) => (a && b ? `${a} ${b}` : a || b);

/** One press of the button, start to stop. */
type Session = {
  context: AudioContext;
  stream: MediaStream;
  /** The sentence in progress: everything heard since the last one settled. */
  audio: Float32Array;
  /** How much of `audio` the last pass read. */
  read: number;
  settled: string;
  interim: string;
  heard: boolean;
  busy: boolean;
  stopped: boolean;
  /** Set when the composer went away or the session failed: nothing more is reported. */
  dead: boolean;
  level: number;
  wave: number[];
  loading?: boolean;
};

export function useVoiceInput(onTranscript: (text: string) => void) {
  const [state, setState] = useState<VoiceState>({ phase: 'idle' });
  const session = useRef<Session | null>(null);
  const deliver = useRef(onTranscript);
  deliver.current = onTranscript;

  const release = useCallback((s: Session) => {
    s.stream.getTracks().forEach((track) => track.stop());
    if (s.context.state !== 'closed') void s.context.close();
  }, []);

  // The microphone is let go of when the composer goes away mid-sentence.
  useEffect(() => () => {
    const s = session.current;
    if (!s) return;
    s.dead = true;
    release(s);
    session.current = null;
  }, [release]);

  const show = useCallback((s: Session) => {
    if (s.dead) return;
    setState(s.stopped
      ? { phase: 'transcribing', loading: s.loading }
      : { phase: 'listening', level: s.level, wave: s.wave, loading: s.loading });
  }, []);

  const finish = useCallback((s: Session) => {
    if (s.dead) return;
    s.dead = true;
    session.current = null;
    setState(s.heard || s.settled
      ? { phase: 'idle' }
      : { phase: 'error', message: "Didn't hear anything. Check your microphone." });
  }, []);

  /** Read the sentence in progress again, if there is enough new to read. */
  const pump = useCallback(async (s: Session) => {
    if (s.busy || s.dead) return;
    const last = s.stopped;
    const audio = s.audio;
    const pause = SAMPLE_RATE * PAUSE_SECONDS;

    const speech = peakOf(audio) >= SILENCE_PEAK;
    if (!speech || audio.length < SAMPLE_RATE * MIN_SECONDS) {
      // Nothing said yet: don't let the silence before a sentence pile up.
      if (!speech && audio.length > SAMPLE_RATE * 2) {
        s.audio = audio.slice(audio.length - SAMPLE_RATE * LEAD_SECONDS);
        s.read = 0;
      }
      if (last) finish(s);
      return;
    }
    s.heard = true;

    const paused = audio.length > pause && peakOf(audio, audio.length - pause) < SILENCE_PEAK;
    const settle = last || paused || audio.length > SAMPLE_RATE * MAX_SECONDS;
    if (!settle && audio.length - s.read < SAMPLE_RATE * STEP_SECONDS) return;

    const settleNow = (text: string) => {
      s.settled = join(s.settled, text);
      s.interim = '';
      // What arrived during the pass belongs to the next sentence. After a
      // pause a little silence is kept ahead of it; cut mid-speech, nothing
      // is, or a word would be read twice.
      const lead = paused ? SAMPLE_RATE * LEAD_SECONDS : 0;
      s.audio = s.audio.slice(Math.max(0, audio.length - lead));
      s.read = 0;
    };

    try {
      // Nothing was said since the last pass: its text stands.
      if (settle && s.interim && s.read > 0 && peakOf(audio, s.read) < SILENCE_PEAK) {
        settleNow(s.interim);
      } else {
        s.busy = true;
        const text = await transcribeSpeech(audio);
        s.busy = false;
        if (s.dead) return;
        if (settle) settleNow(text);
        else {
          s.interim = text;
          s.read = audio.length;
        }
      }
      deliver.current(join(s.settled, s.interim));
      if (last) {
        finish(s);
        return;
      }
      // A stop, or more speech, that arrived during the pass.
      void pump(s);
    } catch (err) {
      console.error('Voice input: transcription failed', err);
      s.busy = false;
      if (s.dead) return;
      s.dead = true;
      release(s);
      session.current = null;
      setState({ phase: 'error', message: describe(err) });
    }
  }, [finish, release]);

  const start = useCallback(async () => {
    let media: MediaStream | null = null;
    let context: AudioContext | null = null;
    try {
      // macOS asks once, in the main process; a refusal is reported there.
      const allowed = await (window as any).electronAPI?.requestMicrophone?.();
      if (allowed === false) throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });

      media = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      // The context resamples the microphone to what Whisper takes.
      context = new AudioContext({ sampleRate: SAMPLE_RATE });
      await context.audioWorklet.addModule(captureUrl);

      const s: Session = {
        context,
        stream: media,
        audio: new Float32Array(0),
        read: 0,
        settled: '',
        interim: '',
        heard: false,
        busy: false,
        stopped: false,
        dead: false,
        level: 0,
        wave: new Array(WAVE_BARS).fill(0),
      };
      const capture = new AudioWorkletNode(context, 'pcm-capture');
      capture.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (s.stopped || s.dead) return;
        const block = event.data;
        const grown = new Float32Array(s.audio.length + block.length);
        grown.set(s.audio);
        grown.set(block, s.audio.length);
        s.audio = grown;
        // How loud the voice is, for the button to show it is being heard.
        s.level = Math.min(1, peakOf(block) * 4);
        s.wave = [...s.wave.slice(1), s.level];
        show(s);
        void pump(s);
      };
      context.createMediaStreamSource(media).connect(capture);
      session.current = s;
      show(s);
      // The model is fetched (first use) and loaded while the first words are
      // said; a failure here is reported by the transcription that follows.
      void speechStatus().then(async (status) => {
        if (!status.available) throw new SpeechError("Voice input isn't part of this build.");
        if (!status.modelReady) {
          s.loading = true;
          show(s);
        }
        await prepareSpeech();
        s.loading = undefined;
        show(s);
      }).catch((err) => {
        console.error('Voice input: could not get ready', err);
        if (s.dead) return;
        s.dead = true;
        release(s);
        session.current = null;
        setState({ phase: 'error', message: describe(err) });
      });
    } catch (err) {
      console.error('Voice input: could not start', err);
      media?.getTracks().forEach((track) => track.stop());
      if (context && context.state !== 'closed') void context.close();
      setState({ phase: 'error', message: describe(err) });
    }
  }, [pump, release, show]);

  /** Start listening, or stop and write the last words. */
  const toggle = useCallback(() => {
    const s = session.current;
    if (s) {
      if (s.stopped) return;
      s.stopped = true;
      release(s);
      show(s);
      void pump(s);
      return;
    }
    void start();
  }, [pump, release, show, start]);

  return { state, toggle };
}
