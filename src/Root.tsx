import { useCallback, useEffect, useMemo, useState } from 'react';
import { onSessionExpired } from './api';
import { SettingsDialog } from './components/Settings';
import { Workspace } from './components/Workspace';
import { AppContext, useAppLoader } from './settings';

/** Root shell: loads identity & per-user settings, renders the live Workspace and modals. */
export function Root() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);

  useEffect(() => onSessionExpired(() => setSessionExpired(true)), []);

  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const loaded = useAppLoader();

  const ctx = useMemo(() => loaded && { ...loaded, openSettings }, [loaded, openSettings]);

  if (!ctx) return null;

  return (
    <AppContext value={ctx}>
      {sessionExpired && (
        <div className="session-expired-banner" role="alert">
          <span>Session expired — reload to sign in again.</span>
          <button type="button" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      )}
      <Workspace />
      {settingsOpen && <SettingsDialog onClose={closeSettings} />}
    </AppContext>
  );
}
