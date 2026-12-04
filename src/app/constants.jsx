import React from 'react';

// Vite uses import.meta.env instead of process.env
const BASE_URL = import.meta.env.VITE_BASE_URL || "https://api.smartloop.ai";

export const API_ENDPOINT = `${BASE_URL}/v1`;
export const WS_ENDPOINT = `${BASE_URL}/ws`;
export const APP_URL = import.meta.env.VITE_APP_URL || "https://app.smartloop.ai";
export const API_BASE_URL = BASE_URL; // For OAuth app_url parameter
// Marketing-site changelog. Not linked from the UI yet — the docs page hasn't
// launched; the Settings version pane picks it back up in a future release.
export const CHANGELOG_URL = "https://smartloop.ai/docs/changelog";

// Legal pages linked from the sign-in screen. Different hosts on purpose —
// terms live on the app, the privacy policy on the marketing site — so neither
// is derived from the other's base URL.
export const TERMS_URL = `${APP_URL}/terms`;
// Accounts are created on the web; the app only signs an existing one in.
export const SIGNUP_URL = `${APP_URL}/signup`;
export const PRIVACY_URL = "https://smartloop.ai/privacy";

// Local SLP service endpoint (cached)
let _localApiUrl = null;
let _localApiUrlPromise = null;

// Listen for service-ready event to update cached URL
if (typeof window !== 'undefined' && window.electronAPI?.onSlpServiceReady) {
  window.electronAPI.onSlpServiceReady((data) => {
    if (data?.baseUrl) {
      console.log('[Constants] SLP service ready, updating URL to:', data.baseUrl);
      _localApiUrl = data.baseUrl;
      _localApiUrlPromise = null;
      // Notify any listeners
      window.dispatchEvent(new CustomEvent('slpServiceReady', { detail: data }));
    }
  });
}

/**
 * Get the local SLP API base URL (e.g. http://localhost:38383)
 * Fetches from Electron main process; updates when service comes online.
 */
export const getLocalApiEndpoint = async () => {
  if (_localApiUrl) return _localApiUrl;

  try {
    if (typeof window !== 'undefined' && window.electronAPI?.getLocalApiUrl) {
      const url = await window.electronAPI.getLocalApiUrl();
      if (url) {
        _localApiUrl = url;
        return url;
      }
    }
  } catch (e) {
    console.warn('[Constants] Failed to get local API URL from Electron:', e);
  }
  // Return null if service isn't ready — don't cache so next call retries
  return null;
};

export const APP_DESCRIPTION = (
  <>
    <strong style={{ color: 'var(--sl-brand-primary)' }}> <a href="https://smartloop.ai" target="_blank" rel="noopener noreferrer" className="no-underline" style={{ color: 'var(--sl-brand-primary)', textDecoration: 'none' }}>Smartloop</a></strong> is an SLM platform designed to fine-tune and inference models on edge. Get started for free to extract information from your documents using AI tailored for developers and businesses with privacy and security at its core.
  </>
);

// Available color options for project labels (ordered by priority: critical to normal)
export const PROJECT_COLORS = [
  { name: 'Red', value: '#EC999999' },      // Critical
  { name: 'Orange', value: '#FB923C99' },    // High priority
  { name: 'Brand', value: 'var(--sl-brand-alpha-60)' }, // Theme default
  { name: 'Yellow', value: '#FBBF2499' },    // Medium priority
  { name: 'Amber', value: '#FCD34D99' },     // Medium priority
  { name: 'Purple', value: '#C4B5FD99' },   // Normal
  { name: 'Indigo', value: '#818CF899' },   // Normal
  { name: 'Blue', value: '#93C5FD99' },     // Normal
  { name: 'Teal', value: '#5EEAD499' },      // Low priority
  { name: 'Green', value: '#A7F3D099' },    // Low priority
];

// Default color — uses theme brand; old pink hex kept for backwards-compat mapping
export const DEFAULT_COLOR = 'var(--sl-brand-alpha-60)';
export const LEGACY_PINK = '#F472B699';

// ── Model names ────────────────────────────────────────────────────────────
// Mirrors the framework's smartloop/constants.py, which is the source of truth.
// Kept here because no endpoint exposes it: /v1/models and /v1/models/workspace
// both filter the bootstrap model out of their results, and /health reports the
// model currently loaded rather than which name is the built-in one.
export const BOOTSTRAP_MODEL = 'sl-mini';

// Legacy short name still recorded in older workspaces and stored selections.
// The framework accepts it as an alias and normalizes on the way in, so the app
// has to recognize it too.
export const BOOTSTRAP_MODEL_ALIASES = ['slp-orchestra-mini'];

/**
 * Whether `name` is the built-in orchestrator, under its current or legacy name.
 * Matched exactly, not as a substring: a substring guard is what let the
 * slp-orchestra-mini → sl-mini rename pass unnoticed.
 */
export const isBootstrapModel = (name) => {
  if (!name) return false;
  const n = String(name).trim().toLowerCase();
  return n === BOOTSTRAP_MODEL || BOOTSTRAP_MODEL_ALIASES.includes(n);
};

// Product documentation, linked from the empty conversation's "Get started" card.
export const DOCS_URL = "https://smartloop.ai/docs/getting-started/";
