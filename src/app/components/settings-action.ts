/**
 * The Settings page's action button, as Clean up's Clean draws it: outlined,
 * on a faint fill, icon at 16px. `brand` is the action the row is for;
 * `neutral` is a secondary one (Cancel, Remove). Each has an icon and a word.
 */
const base =
  'flex items-center justify-center gap-2 py-1.5 rounded-lg text-sm font-medium shrink-0 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-default bg-[var(--sl-white-alpha-5)] border';

export const settingsAction = {
  brand: `${base} px-4 border-[var(--sl-brand-alpha-30)] text-[var(--sl-brand-primary)]`,
  neutral: `${base} px-4 border-[var(--sl-border-default)] text-[var(--sl-text-muted)] hover:text-[var(--sl-text-primary)]`,
};
