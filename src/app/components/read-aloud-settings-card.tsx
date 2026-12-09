import { useEffect, useRef, useState } from 'react';
import { Box, ListSubheader, MenuItem, Select, Slider } from '@mui/material';
import SpeechModelPicker from '@/app/components/speech-model-picker';
import { settingsAction } from '@/app/components/settings-action';
import VolumeUpOutlinedIcon from '@mui/icons-material/VolumeUpOutlined';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import CheckIcon from '@mui/icons-material/Check';
import type { SpeechVoice } from '@/electron';
import {
  DEFAULT_VOICE, DEFAULT_VOICE_SPEED, VOICE_SPEED_RANGE, getVoice, getVoiceSpeed, setVoice, setVoiceSpeed,
} from '@/app/services/speech.service';
import { readAloud, type Reading, type ReadingPhase } from '@/app/services/read-aloud';

/** The voice list and the preview under it share one width, as in Voice input. */
const CONTROL_WIDTH = 'w-72';

/** The voices in the list's order: American then British, women then men. */
const GROUPS: { accent: SpeechVoice['accent']; gender: SpeechVoice['gender']; title: string }[] = [
  { accent: 'american', gender: 'female', title: 'American · female' },
  { accent: 'american', gender: 'male', title: 'American · male' },
  { accent: 'british', gender: 'female', title: 'British · female' },
  { accent: 'british', gender: 'male', title: 'British · male' },
];

const sample = (name: string) => `Hi, I'm ${name}. This is how replies will sound when they're read aloud.`;

/**
 * Settings for reading replies aloud: the voice, how fast it reads, a
 * preview of both, and the model (Kokoro) it is read with.
 */
export default function ReadAloudSettingsCard({
  onSaved,
  onStorageChanged,
}: {
  onSaved?: (ok: boolean) => void;
  onStorageChanged?: () => void;
}) {
  const [voices, setVoices] = useState<SpeechVoice[] | null>(null);
  const [chosen, setChosen] = useState(DEFAULT_VOICE);
  const [speed, setSpeed] = useState<number>(DEFAULT_VOICE_SPEED);
  const [phase, setPhase] = useState<ReadingPhase>('idle');
  const [error, setError] = useState('');
  const reading = useRef<Reading | null>(null);

  useEffect(() => {
    void getVoice().then(setChosen);
    void getVoiceSpeed().then(setSpeed);
    // Every Kokoro model reads with the same voices.
    void window.electronAPI?.speechModels.list('speak').then((result) => {
      if (!result.success) {
        setError(result.error ?? 'Voices are not available.');
        return;
      }
      setVoices(result.models?.[0]?.voices ?? []);
    });
    return () => reading.current?.stop();
  }, []);

  // A saved voice no longer offered reads as the default.
  const value = voices && !voices.some((v) => v.id === chosen) ? DEFAULT_VOICE : chosen;
  const current = voices?.find((v) => v.id === value);
  const labelFor = (v?: SpeechVoice) => (v ? `${v.name} · ${v.accent === 'british' ? 'British' : 'American'} ${v.gender}` : '');

  const choose = async (id: string) => {
    reading.current?.stop();
    setChosen(id);
    await setVoice(id);
    onSaved?.(true);
  };

  const saveSpeed = async (value: number) => {
    reading.current?.stop();
    await setVoiceSpeed(value);
    onSaved?.(true);
  };

  const preview = () => {
    if (!current) return;
    setError('');
    reading.current = readAloud(sample(current.name), setPhase, setError, current.id);
  };

  const status = error || (phase === 'loading' ? 'Preparing…' : phase === 'playing' ? `Playing ${current?.name ?? ''}…` : 'Press Preview to hear the voice at this speed.');

  return (
    <Box className="mb-6 md:mb-8 p-4 md:p-6 rounded-xl" sx={{ bgcolor: 'var(--sl-bg-surface-1)', border: '1px solid var(--sl-border-default)' }}>
      <Box className="flex items-center gap-2 mb-4 md:mb-6">
        <VolumeUpOutlinedIcon sx={{ color: 'var(--sl-brand-primary)', fontSize: { xs: 20, md: 24 } }} />
        <h2 className="text-lg md:text-xl font-semibold" style={{ color: 'var(--sl-text-primary)' }}>Read aloud</h2>
      </Box>

      <Box className="flex flex-col gap-4 p-4" sx={{ bgcolor: 'var(--sl-white-alpha-5)', borderRadius: '12px', border: '1px solid var(--sl-border-subtle)' }}>
        <Box className="flex items-center justify-between gap-4">
          <Box className="min-w-0">
            <h3 className="text-sm font-medium mb-1" style={{ color: 'var(--sl-text-primary)' }}>Voice</h3>
            <p className="text-xs" style={{ color: 'var(--sl-text-disabled)' }}>
              Used when you press the speaker under a reply
            </p>
          </Box>
          <Select
            size="small"
            value={voices ? value : ''}
            disabled={!voices?.length}
            onChange={(e) => void choose(String(e.target.value))}
            renderValue={() => <span className="truncate">{labelFor(current)}</span>}
            displayEmpty
            className={`${CONTROL_WIDTH} shrink-0`}
            sx={{
              fontSize: 13,
              color: 'var(--sl-text-primary)',
              bgcolor: 'var(--sl-bg-surface-1)',
              '& .MuiOutlinedInput-notchedOutline': { borderColor: 'var(--sl-border-default)' },
              '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: 'var(--sl-brand-alpha-30)' },
              '&.Mui-focused .MuiOutlinedInput-notchedOutline': { borderColor: 'var(--sl-brand-primary)', borderWidth: 1 },
              '& .MuiSelect-icon': { color: 'var(--sl-text-muted)' },
            }}
            MenuProps={{
              PaperProps: {
                sx: {
                  maxHeight: 360,
                  bgcolor: 'var(--sl-bg-surface-1)',
                  border: '1px solid var(--sl-border-default)',
                  color: 'var(--sl-text-primary)',
                  '& .MuiListSubheader-root': {
                    bgcolor: 'var(--sl-bg-surface-1)',
                    color: 'var(--sl-text-disabled)',
                    fontSize: 11,
                    lineHeight: '28px',
                  },
                  '& .MuiMenuItem-root': { fontSize: 13, gap: 1 },
                  '& .MuiMenuItem-root.Mui-selected': { bgcolor: 'var(--sl-white-alpha-5)' },
                },
              },
            }}
          >
            {GROUPS.flatMap((g) => {
              const members = (voices ?? []).filter((v) => v.accent === g.accent && v.gender === g.gender);
              if (!members.length) return [];
              return [
                <ListSubheader key={g.title}>{g.title}</ListSubheader>,
                ...members.map((v) => (
                  <MenuItem key={v.id} value={v.id}>
                    <CheckIcon sx={{ fontSize: 16, color: 'var(--sl-brand-primary)', visibility: v.id === value ? 'visible' : 'hidden' }} />
                    <span className="truncate">{v.name}{v.default ? ' (default)' : ''}</span>
                  </MenuItem>
                )),
              ];
            })}
          </Select>
        </Box>

        <Box className="flex items-center justify-between gap-4">
          <Box className="min-w-0">
            <h3 className="text-sm font-medium mb-1" style={{ color: 'var(--sl-text-primary)' }}>Speed</h3>
            <p className="text-xs" style={{ color: 'var(--sl-text-disabled)' }}>
              {speed === DEFAULT_VOICE_SPEED ? 'The voice\'s own pace' : `${speed.toFixed(2)}× its own pace`}
            </p>
          </Box>
          <Box className={`flex items-center gap-3 shrink-0 ${CONTROL_WIDTH}`}>
            <span className="text-xs" style={{ color: 'var(--sl-text-disabled)' }}>Slower</span>
            <Slider
              size="small"
              aria-label="Reading speed"
              min={VOICE_SPEED_RANGE.min}
              max={VOICE_SPEED_RANGE.max}
              step={VOICE_SPEED_RANGE.step}
              marks={[{ value: DEFAULT_VOICE_SPEED }]}
              value={speed}
              onChange={(_e, v) => setSpeed(v as number)}
              onChangeCommitted={(_e, v) => void saveSpeed(v as number)}
              sx={{
                color: 'var(--sl-brand-primary)',
                '& .MuiSlider-mark': { bgcolor: 'var(--sl-text-muted)', height: 8, width: 2 },
              }}
            />
            <span className="text-xs" style={{ color: 'var(--sl-text-disabled)' }}>Faster</span>
          </Box>
        </Box>

        <Box className="flex items-center justify-between gap-4">
          <span
            className={`text-xs min-w-0 ${error ? 'text-[var(--sl-status-error)]' : 'text-[var(--sl-text-disabled)]'}`}
            role="status"
          >
            {status}
          </span>
          <Box className={`flex justify-end shrink-0 ${CONTROL_WIDTH}`}>
            {phase === 'idle' ? (
              <button type="button" disabled={!current} onClick={preview} className={`${settingsAction.brand} w-24`}>
                <VolumeUpOutlinedIcon sx={{ fontSize: 16 }} />
                Preview
              </button>
            ) : (
              <button type="button" onClick={() => reading.current?.stop()} className={`${settingsAction.brand} w-24`}>
                <StopRoundedIcon sx={{ fontSize: 16 }} />
                Stop
              </button>
            )}
          </Box>
        </Box>
      </Box>

      <Box className="mt-3 p-4" sx={{ bgcolor: 'var(--sl-white-alpha-5)', borderRadius: '12px', border: '1px solid var(--sl-border-subtle)' }}>
        <SpeechModelPicker kind="speak" onSaved={onSaved} onStorageChanged={onStorageChanged} />
      </Box>
    </Box>
  );
}
