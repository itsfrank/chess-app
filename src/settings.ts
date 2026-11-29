import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { DEFAULT_USER_SETTINGS, type MeInfo, type UserSettings } from '../shared/protocol';
import { fetchMe, fetchSettings, saveSettings } from './api';

export type AppContextValue = {
  me: MeInfo | null;
  settings: UserSettings;
  save: (changes: Partial<UserSettings>) => Promise<UserSettings>;
  openSettings: () => void;
};

export const AppContext = createContext<AppContextValue>({
  me: null,
  settings: DEFAULT_USER_SETTINGS,
  save: async () => DEFAULT_USER_SETTINGS,
  openSettings: () => {},
});

export const useAppContext = () => useContext(AppContext);

/** Loads caller identity (`/api/me`) and per-user settings (`/api/settings`) once on startup. */
export function useAppLoader(): Omit<AppContextValue, 'openSettings'> | null {
  const [state, setState] = useState<{ me: MeInfo | null; settings: UserSettings } | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      const [me, settings] = await Promise.all([
        fetchMe().catch(() => null),
        fetchSettings().catch(() => DEFAULT_USER_SETTINGS),
      ]);
      if (active) setState({ me, settings });
    })();
    return () => {
      active = false;
    };
  }, []);

  const save = useCallback(async (changes: Partial<UserSettings>) => {
    const updated = await saveSettings(changes);
    setState(prev => (prev ? { ...prev, settings: updated } : { me: null, settings: updated }));
    return updated;
  }, []);

  return state && { ...state, save };
}
