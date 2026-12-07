
import { useMemo } from 'react';
import { useSettings } from '../../context/SettingsContext';
import type { TelegramFolder } from '../../types/files';

interface StorageDestinationSetupProps {
  accountId: string;
  folders: TelegramFolder[];
}

export function StorageDestinationSetup({
  accountId,
  folders,
}: StorageDestinationSetupProps) {
  const { settings, updateSetting } = useSettings();

  const destinationId = settings.telegramStorageDestinations[accountId] ?? '';

  const availableFolders = useMemo(
    () => [...folders].sort((a, b) => a.name.localeCompare(b.name)),
    [folders],
  );

  const selectedFolder = availableFolders.find(
    folder => String(folder.id) === String(destinationId),
  );

  const saveDestination = (value: string) => {
    const next = { ...settings.telegramStorageDestinations };

    if (!value) {
      delete next[accountId];
    } else {
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed)) return;
      next[accountId] = parsed;
    }

    updateSetting('telegramStorageDestinations', next);
  };

  return (
    <section className="w-full rounded-2xl border border-white/10 bg-white/5 p-4 shadow-lg backdrop-blur-xl">
      <div className="mb-3">
        <h2 className="text-base font-semibold text-[var(--text-primary)]">
          Cloud storage destination
        </h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Choose the Telegram channel where new uploads should be stored.
          This setting applies only to this Telegram account.
        </p>
      </div>

      {availableFolders.length === 0 ? (
        <div className="rounded-xl border border-white/10 bg-black/5 p-3 text-sm text-[var(--text-secondary)]">
          No synced Telegram channels are available. Connect Telegram and sync
          your folders before selecting a storage destination.
        </div>
      ) : (
        <>
          <label
            htmlFor="cloudplus-storage-destination"
            className="mb-2 block text-sm font-medium text-[var(--text-primary)]"
          >
            Default upload channel
          </label>

          <select
            id="cloudplus-storage-destination"
            value={destinationId === '' ? '' : String(destinationId)}
            onChange={event => saveDestination(event.target.value)}
            className="w-full rounded-xl border border-white/15 bg-[var(--surface-secondary)] px-3 py-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
          >
            <option value="">Use the currently open folder</option>
            {availableFolders.map(folder => (
              <option key={folder.id} value={String(folder.id)}>
                {folder.name}
                {folder.username ? ` (@${folder.username})` : ''}
              </option>
            ))}
          </select>

          <p className="mt-2 text-xs text-[var(--text-secondary)]">
            {selectedFolder
              ? `New uploads will go to ${selectedFolder.name}.`
              : 'No default channel selected. Uploads will use the folder currently open in Cloud Plus.'}
          </p>
        </>
      )}
    </section>
  );
}
