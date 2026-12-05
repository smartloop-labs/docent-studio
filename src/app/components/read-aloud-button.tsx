import { useEffect, useRef, useState } from 'react';
import { CircularProgress, Tooltip } from '@mui/material';
import VolumeUpOutlinedIcon from '@mui/icons-material/VolumeUpOutlined';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import { getVoiceModel } from '@/app/services/speech.service';

/** What is being read now: one reply at a time across the whole app. */
type Playback = { context: AudioContext; source?: AudioBufferSourceNode; stopped: boolean; done: () => void };
let active: Playback | null = null;

function stop(playback: Playback | null) {
  if (!playback || playback.stopped) return;
  playback.stopped = true;
  if (active === playback) active = null;
  try {
    playback.source?.stop();
  } catch {
    // Not started yet.
  }
  void playback.context.close();
  playback.done();
}

/**
 * Reads a reply aloud (Kokoro, in the framework, via main). Click to start;
 * click again, or start another reply, to stop.
 */
export default function ReadAloudButton({ text }: { text: string }) {
  const [phase, setPhase] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [error, setError] = useState('');
  const mine = useRef<Playback | null>(null);

  // Leaving the conversation stops what this reply was reading.
  useEffect(() => () => stop(mine.current), []);

  const start = async () => {
    stop(active);
    setError('');
    const playback: Playback = { context: new AudioContext(), stopped: false, done: () => setPhase('idle') };
    active = mine.current = playback;
    setPhase('loading');
    const result = await window.electronAPI?.speakText(text, await getVoiceModel());
    if (playback.stopped) return;
    if (!result?.success || !result.audio) {
      setError(result?.error ?? 'This reply could not be read aloud.');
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
    setPhase('playing');
  };

  const title = error || (phase === 'loading' ? 'Preparing…' : phase === 'playing' ? 'Stop' : 'Read aloud');
  return (
    <Tooltip title={title} arrow placement="top">
      <button
        type="button"
        aria-label={phase === 'idle' ? 'Read aloud' : 'Stop reading'}
        onClick={() => (phase === 'idle' ? void start() : stop(mine.current))}
        className="flex items-center justify-center w-7 h-7 rounded border transition-colors"
        style={{
          color: error ? 'var(--sl-status-warning)' : phase === 'idle' ? 'var(--sl-text-muted)' : 'var(--sl-brand-primary)',
          borderColor: 'var(--sl-border-subtle)',
          background: 'transparent',
        }}
      >
        {phase === 'loading' ? (
          <CircularProgress size={12} sx={{ color: 'var(--sl-brand-primary)' }} />
        ) : phase === 'playing' ? (
          <StopRoundedIcon sx={{ fontSize: 14 }} />
        ) : (
          <VolumeUpOutlinedIcon sx={{ fontSize: 14 }} />
        )}
      </button>
    </Tooltip>
  );
}
