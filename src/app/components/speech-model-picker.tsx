import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, CircularProgress, LinearProgress, Tooltip } from '@mui/material';
import RadioButtonCheckedIcon from '@mui/icons-material/RadioButtonChecked';
import RadioButtonUncheckedIcon from '@mui/icons-material/RadioButtonUnchecked';
import DownloadIcon from '@mui/icons-material/Download';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import CloseIcon from '@mui/icons-material/Close';
import type { SpeechModel } from '@/electron';
import { settingsAction } from '@/app/components/settings-action';
import { DEFAULT_SPEECH_MODEL, getSpeechModel, setSpeechModel } from '@/app/services/speech.service';

/** Download, Cancel and Remove take turns in each row's action slot, and
 *  the rows stack, so all three are one width and the column lines up. */
const ACTION_WIDTH = 'w-36';

const megabytes = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;


/**
 * Which Whisper model voice input transcribes with. The default ships with
 * the app; a larger one is downloaded here first (as in screenforge), and
 * can be removed again to free the space.
 */
export default function SpeechModelPicker({
  onSaved,
  onStorageChanged,
}: {
  onSaved?: (ok: boolean) => void;
  /** A model was removed or a download ended, so disk usage moved. */
  onStorageChanged?: () => void;
}) {
  const api = window.electronAPI?.speechModels;
  const [models, setModels] = useState<SpeechModel[] | null>(null);
  const [chosen, setChosen] = useState<string>(DEFAULT_SPEECH_MODEL);
  const [percent, setPercent] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  // Through a ref so a new callback each parent render doesn't resubscribe.
  const storageChanged = useRef(onStorageChanged);
  storageChanged.current = onStorageChanged;

  const refresh = useCallback(async () => {
    const result = await api?.list();
    if (!result?.success) {
      setError(result?.error ?? 'Speech models are not available.');
      return;
    }
    setError('');
    setModels(result.models ?? []);
    // A Settings page opened mid-download picks up its progress.
    setPercent((prev) => {
      const next = { ...prev };
      for (const m of result.models ?? []) if (m.downloading && m.percent !== undefined) next[m.id] = m.percent;
      return next;
    });
  }, [api]);

  useEffect(() => {
    void getSpeechModel().then(setChosen);
    void refresh();
    return api?.onProgress((p) => {
      if (p.status === 'downloading') {
        setPercent((prev) => ({ ...prev, [p.id]: p.percent ?? 0 }));
        return;
      }
      setPercent((prev) => {
        const { [p.id]: _done, ...rest } = prev;
        return rest;
      });
      if (p.status === 'error') setError(p.error ?? 'The download failed.');
      // A picker that was left and opened again mid-download didn't start it,
      // but should show it chosen (the one that started it saves that).
      if (p.status === 'completed') setChosen(p.id);
      void refresh();
      storageChanged.current?.();
    });
  }, [api, refresh]);

  const choose = async (id: string) => {
    setChosen(id);
    await setSpeechModel(id);
    onSaved?.(true);
  };

  const download = async (id: string) => {
    setError('');
    setPercent((prev) => ({ ...prev, [id]: 0 }));
    setModels((prev) => prev?.map((m) => (m.id === id ? { ...m, downloading: true } : m)) ?? prev);
    const result = await api?.download(id);
    // Use what was just downloaded: that is why it was fetched.
    if (result?.success) await choose(id);
  };

  const remove = async (id: string) => {
    setBusy(id);
    const result = await api?.remove(id);
    setBusy(null);
    if (!result?.success) {
      setError(result?.error ?? 'The model could not be removed.');
      return;
    }
    // Saved now, not as this picker read it: another one may have changed it.
    if ((await getSpeechModel()) === id) await choose(DEFAULT_SPEECH_MODEL);
    await refresh();
    storageChanged.current?.();
  };

  return (
    <Box className="flex flex-col gap-3">
      <Box>
        <h3 className="text-sm font-medium mb-1" style={{ color: 'var(--sl-text-primary)' }}>Speech model</h3>
        <p className="text-xs" style={{ color: 'var(--sl-text-disabled)' }}>
          Transcribed on this computer with Whisper. Larger models hear more accurately, and take longer to load.
        </p>
      </Box>

      {models === null && !error && <CircularProgress size={16} sx={{ color: 'var(--sl-brand-primary)' }} />}

      <Box className="flex flex-col gap-1">
        {models?.map((m, _i, all) => {
          const downloading = m.downloading || percent[m.id] !== undefined;
          // The default is fetched by the first dictation if need be.
          const canChoose = (m.downloaded || m.default) && !downloading;
          // A saved model that isn't on disk: dictation uses the default, so show that.
          const usable = all.some((o) => o.id === chosen && (o.downloaded || o.default));
          const selected = (usable ? chosen : DEFAULT_SPEECH_MODEL) === m.id && canChoose;
          return (
            <Box
              key={m.id}
              className="flex items-center gap-3 px-3 py-2 rounded-lg"
              sx={{ border: '1px solid', borderColor: selected ? 'var(--sl-brand-alpha-30)' : 'var(--sl-border-subtle)' }}
            >
              <Tooltip title={canChoose ? '' : 'Download it first'} placement="top" arrow>
                <span className="inline-flex">
                  <button
                    type="button"
                    disabled={!canChoose}
                    onClick={() => void choose(m.id)}
                    aria-label={`Use ${m.label}`}
                    className="flex items-center gap-2 cursor-pointer disabled:cursor-default"
                  >
                    {selected ? (
                      <RadioButtonCheckedIcon sx={{ fontSize: 18, color: 'var(--sl-brand-primary)' }} />
                    ) : (
                      <RadioButtonUncheckedIcon sx={{ fontSize: 18, color: canChoose ? 'var(--sl-text-muted)' : 'var(--sl-text-faint)' }} />
                    )}
                    <span className="text-sm" style={{ color: canChoose ? 'var(--sl-text-primary)' : 'var(--sl-text-muted)' }}>{m.label}</span>
                  </button>
                </span>
              </Tooltip>
              <span className="text-[11px] font-mono" style={{ color: 'var(--sl-text-muted)' }}>{megabytes(m.bytes)}</span>
              {m.default && (
                <span
                  className="text-[9px] px-1.5 py-0.5 rounded font-semibold uppercase"
                  style={{ border: '1px solid var(--sl-border-default)', color: 'var(--sl-text-faint)' }}
                >
                  Default
                </span>
              )}

              <Box className="flex items-center gap-2 ml-auto">
                {downloading ? (
                  <>
                    <LinearProgress
                      variant={percent[m.id] ? 'determinate' : 'indeterminate'}
                      value={percent[m.id] ?? 0}
                      className="w-28 rounded"
                      sx={{ bgcolor: 'var(--sl-white-alpha-5)', '& .MuiLinearProgress-bar': { bgcolor: 'var(--sl-brand-primary)' } }}
                    />
                    <span className="text-[11px] font-mono w-10 text-left" style={{ color: 'var(--sl-text-muted)' }}>
                      {Math.round(percent[m.id] ?? 0)}%
                    </span>
                    <button type="button" onClick={() => void api?.cancel(m.id)} className={`${settingsAction.neutral} ${ACTION_WIDTH}`}>
                      <CloseIcon sx={{ fontSize: 16 }} />
                      Cancel
                    </button>
                  </>
                ) : !m.downloaded ? (
                  <button type="button" onClick={() => void download(m.id)} className={`${settingsAction.brand} ${ACTION_WIDTH}`}>
                    <DownloadIcon sx={{ fontSize: 16 }} />
                    Download
                  </button>
                ) : !m.bundled ? (
                  <Tooltip title={`Remove ${m.label} to free ${megabytes(m.bytes)}`} placement="top" arrow>
                    <span className="inline-flex">
                      <button
                        type="button"
                        disabled={busy === m.id}
                        onClick={() => void remove(m.id)}
                        className={`${settingsAction.neutral} ${ACTION_WIDTH}`}
                      >
                        <DeleteOutlineIcon sx={{ fontSize: 16 }} />
                        Remove
                      </button>
                    </span>
                  </Tooltip>
                ) : null}
              </Box>
            </Box>
          );
        })}
      </Box>

      {error && <p className="text-xs" style={{ color: 'var(--sl-status-warning)' }}>{error}</p>}
    </Box>
  );
}
