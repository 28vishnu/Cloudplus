
import { useMemo } from 'react';
import { useSettings } from '../../context/SettingsContext';
import type { TelegramFolder } from '../../types/files';
import type { TelegramStorageDestination } from '../../types/settings';

interface StorageDestinationSetupProps {
  accountId: string;
  folders: TelegramFolder[];
}

export function StorageDestinationSetup({
  accountId,
  folders,
}: StorageDestinationSetupProps) {
  const { settings, updateSetting } = useSettings();

  const destination = settings.telegramStorageDestinations?.[accountId];

  const availableFolders = useMemo(
    () => [...folders].sort((a, b) => a.name.localeCompare(b.name)),
    [folders],
  );

  const selectedFolder = availableFolders.find(
    folder =>
      destination?.type === 'channel' &&
      folder.id === destination.peerId,
  );

  const saveDestination = (value: string) => {
    const next = {
      ...settings.telegramStorageDestinations,
    };

    if (!value) {
      delete next[accountId];
      updateSetting('telegramStorageDestinations', next);
      return;
    }

    const folder = availableFolders.find(
      item => String(item.id) === value,
    );

    if (!folder || !Number.isSafeInteger(folder.id)) return;

    const newDestination: TelegramStorageDestination = {
      type: 'channel',
      peerId: folder.id,
      input: folder.username
        ? `@${folder.username}`
        : String(folder.id),
      title: folder.name,
      verified: false,
      verifiedAt: null,
    };

    next[accountId] = newDestination;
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
          No synced Telegram channels are available. Connect Telegram and
          sync your folders before selecting a storage destination.
        </div>
      ) : (
        <>
          <label
            htmlFor={`cloudplus-storage-destination-${accountId}`}
            className="mb-2 block text-sm font-medium text-[var(--text-primary)]"
          >
            Default upload channel
          </label>

          <select
            id={`cloudplus-storage-destination-${accountId}`}
            value={
              destination?.type === 'channel' &&
              destination.peerId !== null
                ? String(destination.peerId)
                : ''
            }
            onChange={event => saveDestination(event.target.value)}
            className="w-full rounded-xl border border-white/15 bg-[var(--surface-secondary)] px-3 py-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
          >
            <option value="">
              Use the currently open folder
            </option>

            {availableFolders.map(folder => (
              <option key={folder.id} value={String(folder.id)}>
                {folder.name}
                {folder.username ? ` (@${folder.username})` : ''}
              </option>
            ))}
          </select>

          {selectedFolder && (
            <div className="mt-3 rounded-xl border border-white/10 bg-black/5 p-3">
              <p className="text-sm font-medium text-[var(--text-primary)]">
                {selectedFolder.name}
              </p>

              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                Telegram ID: {selectedFolder.id}
              </p>

              {destination?.verified ? (
                <p className="mt-2 text-xs text-green-500">
                  Verified destination
                </p>
              ) : (
                <p className="mt-2 text-xs text-amber-500">
                  Verification required. Uploads to this destination remain
                  disabled until Telegram access and posting permissions
                  are verified.
                </p>
              )}
            </div>
          )}

          {!destination && (
            <p className="mt-2 text-xs text-[var(--text-secondary)]">
              No default channel selected. Uploads will use the currently
              open folder.
            </p>
          )}
        </>
      )}
    </section>
  );
}
