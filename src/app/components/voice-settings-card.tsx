import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, MenuItem, Select } from '@mui/material';
import SpeechModelPicker from '@/app/components/speech-model-picker';
import { settingsAction } from '@/app/components/settings-action';
import MicNoneIcon from '@mui/icons-material/MicNone';
import MicNoneOutlinedIcon from '@mui/icons-material/MicNoneOutlined';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import CheckIcon from '@mui/icons-material/Check';
import {
  getSavedMicrophone,
  listMicrophones,
  openMicrophone,
  resolveMicrophone,
  setSavedMicrophone,
  type Microphone,
  type SavedMicrophone,
} from '@/app/services/microphone';

const BARS = 32;
const SAMPLE_MS = 50;
/** Below this the meter reads empty. */
const FLOOR_DB = -50;
/** Seconds of nothing above this before the meter says so. */
const QUIET_DB = -45;
const QUIET_AFTER_MS = 2000;
const DEFAULT_VALUE = '__default__';
/** The microphone list and the test controls under it share one width, so
 *  the right-hand column lines up; the meter's bars spread to fill theirs. */
const CONTROL_WIDTH = 'w-72';
/** A test left running stops by itself after this long. */
const TEST_MS = 30_000;

type Meter =
  | { state: 'starting' }
  | { state: 'live'; bars: number[]; quiet: boolean }
  | { state: 'error'; message: string };

/**
 * The chosen microphone, live, while a test is on: the level rises at once
 * and falls slowly, on a -50..0 dB scale. Opening it is also what gives the
 * device list its names. An error outlives the test, so it stays readable.
 */
function useMicLevel(saved: SavedMicrophone | undefined, active: boolean, onOpened: () => void, onFailed: () => void) {
  const [meter, setMeter] = useState<Meter>({ state: 'starting' });
  const opened = useRef(onOpened);
  opened.current = onOpened;
  const failed = useRef(onFailed);
  failed.current = onFailed;

  useEffect(() => {
    if (saved === undefined || !active) return;
    setMeter({ state: 'starting' });
    let dead = false;
    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;

    (async () => {
      try {
        const result = await openMicrophone(saved);
        stream = result.stream;
        if (dead) return;
        context = new AudioContext();
        const analyser = context.createAnalyser();
        analyser.fftSize = 2048;
        context.createMediaStreamSource(stream).connect(analyser);
        const buffer = new Float32Array(analyser.fftSize);
        let level = 0;
        let bars = new Array(BARS).fill(0);
        let lastHeard = performance.now();
        opened.current();

        timer = setInterval(() => {
          analyser.getFloatTimeDomainData(buffer);
          let peak = 0;
          for (let i = 0; i < buffer.length; i++) peak = Math.max(peak, Math.abs(buffer[i]));
          const db = peak > 0 ? 20 * Math.log10(peak) : -Infinity;
          if (db > QUIET_DB) lastHeard = performance.now();
          const next = Math.min(1, Math.max(0, (db - FLOOR_DB) / -FLOOR_DB));
          level = next > level ? next : level * 0.85 + next * 0.15;
          bars = [...bars.slice(1), level];
          setMeter({ state: 'live', bars, quiet: performance.now() - lastHeard > QUIET_AFTER_MS });
        }, SAMPLE_MS);
      } catch (err: any) {
        if (dead) return;
        const denied = err?.name === 'NotAllowedError' || err?.name === 'SecurityError';
        setMeter({
          state: 'error',
          message: denied
            ? 'Microphone access is off. Allow it for Docent Studio in System Settings.'
            : 'No microphone was found.',
        });
        failed.current();
      }
    })();

    return () => {
      dead = true;
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
      if (context && context.state !== 'closed') void context.close();
    };
  }, [saved, active]);

  return meter;
}

export default function VoiceSettingsCard({
  onSaved,
  onStorageChanged,
}: {
  onSaved?: (ok: boolean) => void;
  onStorageChanged?: () => void;
}) {
  /** `undefined` until read from settings. */
  const [saved, setSaved] = useState<SavedMicrophone | undefined>(undefined);
  const [devices, setDevices] = useState<Microphone[]>([]);
  const [defaultLabel, setDefaultLabel] = useState('');

  const refresh = useCallback(async () => {
    try {
      const list = await listMicrophones();
      setDevices(list.devices);
      setDefaultLabel(list.defaultLabel);
    } catch (err) {
      console.error('Voice settings: could not list microphones', err);
    }
  }, []);

  useEffect(() => {
    void getSavedMicrophone().then(setSaved);
    void refresh();
    // A microphone plugged in or out while the card is open.
    navigator.mediaDevices.addEventListener('devicechange', refresh);
    return () => navigator.mediaDevices.removeEventListener('devicechange', refresh);
  }, [refresh]);

  // The microphone is only open while testing: an open one shows the macOS
  // mic indicator and drops Bluetooth headsets into call quality.
  const [testing, setTesting] = useState(false);
  useEffect(() => {
    if (!testing) return;
    const timer = setTimeout(() => setTesting(false), TEST_MS);
    return () => clearTimeout(timer);
  }, [testing]);

  // Names only appear once a microphone has been opened, so list again then.
  const meter = useMicLevel(saved, testing, refresh, () => setTesting(false));

  const missing = saved && devices.length > 0 && resolveMicrophone(saved, devices).fellBack;
  const resolvedId = saved ? resolveMicrophone(saved, devices).id : undefined;
  const value = saved === undefined ? '' : resolvedId ?? (saved ? saved.id : DEFAULT_VALUE);
  const defaultRow = defaultLabel ? `System default (${defaultLabel})` : 'System default';

  const choose = async (id: string) => {
    const device = devices.find((d) => d.id === id);
    const next: SavedMicrophone = device ? { id: device.id, label: device.label } : null;
    setSaved(next);
    try {
      await setSavedMicrophone(next);
      onSaved?.(true);
    } catch {
      onSaved?.(false);
    }
  };

  const labelFor = (id: string) =>
    id === DEFAULT_VALUE ? defaultRow : devices.find((d) => d.id === id)?.label ?? saved?.label ?? defaultRow;

  const status =
    meter.state === 'error' ? meter.message
      : !testing ? 'Press Test, then talk: the bars should move.'
        : meter.state === 'live' && meter.quiet
          ? `No sound from ${missing ? defaultRow : labelFor(value || DEFAULT_VALUE)}: is it muted, or used by a call?`
          : 'Talk normally: the bars should move.';

  return (
    <Box className="mb-6 md:mb-8 p-4 md:p-6 rounded-xl" sx={{ bgcolor: 'var(--sl-bg-surface-1)', border: '1px solid var(--sl-border-default)' }}>
      <Box className="flex items-center gap-2 mb-4 md:mb-6">
        <MicNoneIcon sx={{ color: 'var(--sl-brand-primary)', fontSize: { xs: 20, md: 24 } }} />
        <h2 className="text-lg md:text-xl font-semibold" style={{ color: 'var(--sl-text-primary)' }}>Voice input</h2>
      </Box>

      <Box className="flex flex-col gap-4 p-4" sx={{ bgcolor: 'var(--sl-white-alpha-5)', borderRadius: '12px', border: '1px solid var(--sl-border-subtle)' }}>
        <Box className="flex items-center justify-between gap-4">
          <Box className="min-w-0">
            <h3 className="text-sm font-medium mb-1" style={{ color: 'var(--sl-text-primary)' }}>Microphone</h3>
            <p className="text-xs" style={{ color: 'var(--sl-text-disabled)' }}>
              {missing ? `${saved!.label} isn't connected. Using the system default until it is.` : 'Used when you dictate a prompt'}
            </p>
          </Box>
          <Select
            size="small"
            value={value}
            onOpen={() => void refresh()}
            onChange={(e) => void choose(String(e.target.value))}
            renderValue={(v) => <span className="truncate">{labelFor(String(v))}</span>}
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
                  bgcolor: 'var(--sl-bg-surface-1)',
                  border: '1px solid var(--sl-border-default)',
                  color: 'var(--sl-text-primary)',
                  '& .MuiMenuItem-root': { fontSize: 13, gap: 1 },
                  '& .MuiMenuItem-root.Mui-selected': { bgcolor: 'var(--sl-white-alpha-5)' },
                },
              },
            }}
          >
            {[{ id: DEFAULT_VALUE, label: defaultRow }, ...devices].map((d) => (
              <MenuItem key={d.id} value={d.id}>
                <CheckIcon sx={{ fontSize: 16, color: 'var(--sl-brand-primary)', visibility: d.id === value ? 'visible' : 'hidden' }} />
                <span className="truncate">{d.label}</span>
              </MenuItem>
            ))}
            {/* A saved device that is unplugged stays chosen, so it is listed too. */}
            {saved && !resolvedId && (
              <MenuItem value={saved.id} disabled>
                <CheckIcon sx={{ fontSize: 16, color: 'var(--sl-brand-primary)' }} />
                <span className="truncate">{saved.label} (not connected)</span>
              </MenuItem>
            )}
          </Select>
        </Box>

        {/* The test, laid out like the row above: what to do (or what is
            wrong) on the left; on the right the meter, flat until a test runs,
            then the button, under the list. */}
        <Box className="flex items-center justify-between gap-4">
          <span
            className={`text-xs min-w-0 ${meter.state === 'error' ? 'text-[var(--sl-status-error)]' : 'text-[var(--sl-text-disabled)]'}`}
            role="status"
          >
            {status}
          </span>
          <Box className={`flex items-center gap-3 shrink-0 ${CONTROL_WIDTH}`}>
            <span className={`flex flex-1 items-center justify-between h-5 ${testing ? '' : 'opacity-40'}`} role="meter" aria-label="Microphone level">
              {(testing && meter.state === 'live' ? meter.bars : new Array(BARS).fill(0)).map((level, i) => (
                <span
                  key={i}
                  className="w-[3px] rounded-full transition-[height] duration-75 ease-linear bg-[var(--sl-brand-primary)]"
                  style={{ height: `${Math.max(2, Math.round(level * 20))}px` }}
                />
              ))}
            </span>
            {testing ? (
              <button type="button" onClick={() => setTesting(false)} className={`${settingsAction.brand} w-24`}>
                <StopRoundedIcon sx={{ fontSize: 16 }} />
                Stop
              </button>
            ) : (
              <button type="button" disabled={saved === undefined} onClick={() => setTesting(true)} className={`${settingsAction.brand} w-24`}>
                <MicNoneOutlinedIcon sx={{ fontSize: 16 }} />
                Test
              </button>
            )}
          </Box>
        </Box>
      </Box>

      <Box className="mt-3 p-4" sx={{ bgcolor: 'var(--sl-white-alpha-5)', borderRadius: '12px', border: '1px solid var(--sl-border-subtle)' }}>
        <SpeechModelPicker onSaved={onSaved} onStorageChanged={onStorageChanged} />
      </Box>
    </Box>
  );
}
