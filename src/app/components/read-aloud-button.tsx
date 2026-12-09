import { useEffect, useRef, useState } from 'react';
import { CircularProgress, Tooltip } from '@mui/material';
import VolumeUpOutlinedIcon from '@mui/icons-material/VolumeUpOutlined';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import { readAloud, warmReadAloud, type Reading, type ReadingPhase } from '@/app/services/read-aloud';

/**
 * Reads a reply aloud (Kokoro, in the framework), starting with its first
 * sentence. Click to start; click again, or start another reply, to stop.
 */
export default function ReadAloudButton({ text }: { text: string }) {
  const [phase, setPhase] = useState<ReadingPhase>('idle');
  const [error, setError] = useState('');
  const reading = useRef<Reading | null>(null);

  // Leaving the conversation stops what this reply was reading.
  useEffect(() => () => reading.current?.stop(), []);

  const start = () => {
    setError('');
    reading.current = readAloud(text, setPhase, setError);
  };

  const title = error || (phase === 'loading' ? 'Preparing…' : phase === 'playing' ? 'Stop' : 'Read aloud');
  return (
    <Tooltip title={title} arrow placement="top">
      <button
        type="button"
        aria-label={phase === 'idle' ? 'Read aloud' : 'Stop reading'}
        onClick={() => (phase === 'idle' ? start() : reading.current?.stop())}
        // About to be pressed: have the voice loaded by then.
        onMouseEnter={warmReadAloud}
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
