import { useState } from 'react';

/**
 * An image in a reply.
 *
 * Sized to the message: never wider than the column, never taller than most of
 * the window, so a poster-sized drawing is seen whole rather than scrolled
 * through. Saved through the main process (a native save dialog), which is
 * where files are written in this app.
 */

/** A file name for the saved copy: the image's title, with the file's type. */
const fileNameFor = (src: string, alt?: string) => {
  const path = src.split(/[?#]/)[0];
  const ext = (path.match(/\.([a-z0-9]{2,5})$/i)?.[1] ?? 'svg').toLowerCase();
  const base = (alt ?? '').trim().replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60);
  return `${base && base.toLowerCase() !== 'image' ? base : 'image'}.${ext}`;
};

export default function ChatImage({ src, alt }: { src?: string; alt?: string }) {
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  if (!src || failed) {
    return <span className="text-[12px] italic text-sl-text-faint">Image not available</span>;
  }

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const bytes = await (await fetch(src)).arrayBuffer();
      await (window as any).electronAPI.saveBinaryFile(fileNameFor(src, alt), bytes);
    } catch (err) {
      console.error('Could not save the image', err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <span className="group relative inline-flex max-w-full my-2">
      <img
        src={src}
        alt={alt ?? ''}
        onError={() => setFailed(true)}
        className="block max-w-full max-h-[70vh] w-auto h-auto object-contain rounded-lg"
      />
      <button
        type="button"
        onClick={save}
        disabled={saving}
        title="Save image"
        aria-label="Save image"
        className="absolute top-2 right-2 flex items-center justify-center w-7 h-7 rounded-md border border-sl-border-subtle bg-sl-bg-surface-2 text-sl-text-secondary opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M8 2.5v7.2M5.2 7.1L8 9.9l2.8-2.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M3 11.2v1.3a1 1 0 001 1h8a1 1 0 001-1v-1.3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      </button>
    </span>
  );
}
