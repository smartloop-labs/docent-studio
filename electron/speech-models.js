// Speech models: Whisper for voice input (kind `transcribe`) and Kokoro for
// reading replies aloud (kind `speak`). List what the framework offers,
// download one with progress, cancel, remove, and read text aloud. The
// framework does the work (`/v1/audio/*`); this relays it to the renderer.

const { toSpeakable } = require('./speakable-text');

// Latest progress per download in flight, so a Settings page opened
// mid-download picks up where it is instead of showing 0%.
const progressById = new Map();

function registerSpeechModelHandlers({ ipcMain, getBaseUrl, getWindow }) {
  const send = (payload) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('speech-model-progress', payload);
  };

  const call = async (method, path) => {
    const baseUrl = getBaseUrl();
    if (!baseUrl) return { success: false, error: 'Docent is still starting. Try again in a moment.' };
    try {
      const response = await fetch(`${baseUrl}${path}`, { method });
      const body = await response.json().catch(() => null);
      if (!response.ok) return { success: false, error: body?.detail || `HTTP ${response.status}` };
      return { success: true, data: body };
    } catch (err) {
      return { success: false, error: err.message };
    }
  };

  ipcMain.handle('speech-models-list', async (_event, kind = 'transcribe') => {
    const result = await call('GET', `/v1/audio/models?kind=${encodeURIComponent(kind)}`);
    if (!result.success) return result;
    const models = result.data.map((m) => {
      const progress = progressById.get(m.id);
      return progress && m.downloading ? { ...m, percent: progress.percent } : m;
    });
    return { success: true, models };
  });

  ipcMain.handle('speech-model-download', async (_event, id) => {
    const baseUrl = getBaseUrl();
    if (!baseUrl) return { success: false, error: 'Docent is still starting. Try again in a moment.' };
    progressById.set(id, { id, percent: 0 });
    send({ id, status: 'downloading', percent: 0 });
    try {
      const response = await fetch(`${baseUrl}/v1/audio/models/${encodeURIComponent(id)}/download`, { method: 'POST' });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.detail || `HTTP ${response.status}`);
      }
      // SSE: frames split by a blank line, each `event:` + `data:`.
      const decoder = new TextDecoder();
      let buffer = '';
      let outcome = null;
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let cut;
        while ((cut = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const event = /^event: (.*)$/m.exec(frame)?.[1];
          const data = /^data: (.*)$/m.exec(frame)?.[1];
          if (!event || !data) continue;
          const payload = JSON.parse(data);
          if (event === 'progress') {
            progressById.set(id, { id, percent: payload.percent ?? 0 });
            send({ id, status: 'downloading', percent: payload.percent ?? 0, downloaded: payload.downloaded, total: payload.total });
          } else {
            outcome = { event, payload };
          }
        }
      }
      progressById.delete(id);
      if (outcome?.event === 'completed') {
        send({ id, status: 'completed', percent: 100 });
        return { success: true };
      }
      if (outcome?.event === 'cancelled') {
        send({ id, status: 'cancelled' });
        return { success: false, cancelled: true };
      }
      throw new Error(outcome?.payload?.message || 'The download stopped.');
    } catch (err) {
      console.error(`[Speech] download of ${id} failed:`, err);
      progressById.delete(id);
      send({ id, status: 'error', error: err.message });
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('speech-model-cancel', (_event, id) =>
    call('DELETE', `/v1/audio/models/${encodeURIComponent(id)}/download`));

  ipcMain.handle('speech-model-delete', (_event, id) =>
    call('DELETE', `/v1/audio/models/${encodeURIComponent(id)}`));

  // A reply read aloud: its markdown made plain, then a WAV file back.
  ipcMain.handle('speech-speak', async (_event, { text, model, voice } = {}) => {
    const baseUrl = getBaseUrl();
    if (!baseUrl) return { success: false, error: 'Docent is still starting. Try again in a moment.' };
    const input = toSpeakable(text);
    if (!input) return { success: false, error: 'There is nothing in this reply to read aloud.' };
    try {
      const response = await fetch(`${baseUrl}/v1/audio/speech`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input, model, voice }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        return { success: false, error: body?.detail || `HTTP ${response.status}` };
      }
      return { success: true, audio: new Uint8Array(await response.arrayBuffer()) };
    } catch (err) {
      console.error('[Speech] read aloud failed:', err);
      return { success: false, error: err.message };
    }
  });
}

module.exports = { registerSpeechModelHandlers };
