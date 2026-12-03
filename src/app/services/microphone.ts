import { storageService } from '@/app/services/storage.service';

/**
 * Which microphone voice input listens to. Kept as id and name, so a device
 * whose id changed is still found by name; `null` is the system default and
 * follows whatever the OS default is at the time.
 */
export type SavedMicrophone = { id: string; label: string } | null;

export type Microphone = { id: string; label: string };

export const MIC_SETTING = 'voice_input_device';

export async function getSavedMicrophone(): Promise<SavedMicrophone> {
  const saved = await storageService.getSetting(MIC_SETTING);
  return saved && typeof saved.id === 'string' ? { id: saved.id, label: String(saved.label ?? '') } : null;
}

export async function setSavedMicrophone(mic: SavedMicrophone): Promise<void> {
  await storageService.setSetting(MIC_SETTING, mic);
}

/** Chromium lists the default (and on Windows the communications) device a
 *  second time under these ids; they are rows of their own, not devices. */
const ALIASES = new Set(['default', 'communications']);

/** The input devices, and the name of the one the OS uses by default.
 *  Names are blank until the microphone has been opened once. */
export async function listMicrophones(): Promise<{ devices: Microphone[]; defaultLabel: string }> {
  const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  const alias = all.find((d) => d.deviceId === 'default');
  const devices = all
    .filter((d) => !ALIASES.has(d.deviceId))
    .map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` }));
  const defaultLabel = alias?.label.replace(/^Default\s*-\s*/, '') ?? '';
  return { devices, defaultLabel };
}

/** The device to open for what was saved: by id, then by name, else the default. */
export function resolveMicrophone(saved: SavedMicrophone, devices: Microphone[]): { id?: string; fellBack: boolean } {
  if (!saved) return { fellBack: false };
  const match = devices.find((d) => d.id === saved.id) ?? devices.find((d) => saved.label && d.label === saved.label);
  return match ? { id: match.id, fellBack: false } : { fellBack: true };
}

const constraints = (id?: string): MediaStreamConstraints => ({
  audio: {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    ...(id ? { deviceId: { exact: id } } : {}),
  },
});

/** Open the saved microphone, or the default when it isn't there. */
export async function openMicrophone(saved: SavedMicrophone): Promise<{ stream: MediaStream; fellBack: boolean }> {
  // macOS asks once, in the main process; a refusal is reported there.
  const allowed = await window.electronAPI?.requestMicrophone?.();
  if (allowed === false) throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });

  const { id, fellBack } = resolveMicrophone(saved, (await listMicrophones()).devices);
  try {
    return { stream: await navigator.mediaDevices.getUserMedia(constraints(id)), fellBack };
  } catch (err: any) {
    // Unplugged between listing and opening.
    if (!id || (err?.name !== 'OverconstrainedError' && err?.name !== 'NotFoundError')) throw err;
    return { stream: await navigator.mediaDevices.getUserMedia(constraints()), fellBack: true };
  }
}
