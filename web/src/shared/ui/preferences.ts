import { useEffect } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * UI-only state (TAD 4.5): theme, density, nav. Filters and views are NOT here —
 * the URL is their source of truth.
 */
export type ThemePreference = 'light' | 'dark' | 'system';
export type Density = 'comfortable' | 'compact';

interface PreferencesState {
  theme: ThemePreference;
  density: Density;
  navExpanded: boolean;
  setTheme: (theme: ThemePreference) => void;
  setDensity: (density: Density) => void;
  toggleNav: () => void;
}

export const usePreferences = create<PreferencesState>()(
  persist(
    (set) => ({
      theme: 'system',
      density: 'comfortable',
      navExpanded: true,
      setTheme: (theme) => set({ theme }),
      setDensity: (density) => set({ density }),
      toggleNav: () => set((state) => ({ navExpanded: !state.navExpanded })),
    }),
    { name: 'medro.ui', version: 1 },
  ),
);

/** Applies theme and density to <html>; follows the OS when the preference is "system". */
export function useApplyPreferences(): void {
  const theme = usePreferences((state) => state.theme);
  const density = usePreferences((state) => state.density);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.theme = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme;
    };
    apply();
    if (theme !== 'system') return undefined;
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.density = density;
  }, [density]);
}
