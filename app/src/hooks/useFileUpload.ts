
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import type { Store } from '@tauri-apps/plugin-store';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { useConfirm } from '../context/ConfirmContext';
import { useSettings } from '../context/SettingsContext';
import { useUploadChoice, type UploadChoice } from '../context/UploadChoiceContext';
import i18n from '../i18n';
import {
    clearTerminalTransfers,
    configureDesktopTransferLimits,
    enqueueDesktopTransfers,
    listenToDesktopTransfers,
    listDesktopTransfers,
    transferItemAction,
    transferJobToUploadItem,
    uploadItemToTransferRequest,
} from '../services/desktopTransferEngine';
import { triggerHaptic } from '../services/feedback';
import { invalidateFolderFileQueries } from '../services/fileListRefresh';
import {
    isTransientNetworkError,
    restoreUploadQueue,
    serializeUploadQueue,
} from '../services/transferQueuePolicy';
import { userFacingError } from '../services/userFacingError';
import { effectiveVideoUploadMode } from '../services/videoUploadMode';
import {
    DropUploadResult,
    DroppedPathValidation,
    QueueItem,
    UploadProtectionIntent,
} from '../types';
import { isAndroidPlatform } from '../utils';
import { useActionScope } from './useActionScope';

interface ProgressPayload {
    id: string;
    percent: number;
    uploaded_bytes: number;
    total_bytes: number;
    speed_bytes_per_sec: number;
}

interface RemoteProgressPayload {
    id: string;
    phase: 'downloading' | 'uploading';
    percent: number;
    speed: number;
    uploaded_bytes: number;
    total_bytes: number;
}

type UploadDestination =
    | {
          allowed: true;
          folderId: number | null;
      }
    | {
          allowed: false;
      };

export function useFileUpload(
    activeFolderId: number | null,
    store: Store | null,
    androidNetworkAvailable = true,
    androidWaitingReason = 'Waiting for a network connection',
    ownerId?: string,
) {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const { settings } = useSettings();
    const { chooseUploadProtection } = useUploadChoice();
    const { confirm, promptSecret } = useConfirm();

    const ownerRef = useRef(ownerId);
    ownerRef.current = ownerId;

    const capture = useActionScope(ownerId ?? null);
    const isCurrent = capture();

    const ownsItem = (item: QueueItem) =>
        isCurrent() && Boolean(ownerId) && item.ownerId === ownerId;

    const requireCurrent = () => {
        if (!isCurrent()) throw new Error('ACCOUNT_CHANGED');
    };

    // Resolve the configured destination for the current Telegram account.
    // A verified Saved Messages choice is intentionally represented by null.
    const storageDestination = ownerId
        ? settings.telegramStorageDestinations?.[ownerId]
        : undefined;

    const getUploadDestination = (
        requestedFolderId: number | null,
    ): UploadDestination => {
        if (storageDestination) {
            // Never silently fall back when a saved destination is unverified.
            if (!storageDestination.verified) {
                return { allowed: false };
            }

            if (storageDestination.type === 'saved_messages') {
                return {
                    allowed: true,
                    folderId: null,
                };
            }

            if (
                (storageDestination.type === 'channel' ||
                    storageDestination.type === 'group') &&
                typeof storageDestination.peerId === 'number'
            ) {
                return {
                    allowed: true,
                    folderId: storageDestination.peerId,
                };
            }

            return { allowed: false };
        }

        // Without a configured default destination, only allow uploads into
        // an explicitly opened folder. A root-level null must not silently
        // become Saved Messages.
        if (requestedFolderId !== null) {
            return {
                allowed: true,
                folderId: requestedFolderId,
            };
        }

        return { allowed: false };
    };

    const getDestinationError = () =>
        storageDestination
            ? 'Your Telegram storage destination is not verified. Please configure and verify it in Settings.'
            : 'Choose a Telegram storage channel in Settings or open a destination folder before uploading.';

    const [uploadQueue, setUploadQueue] = useState<QueueItem[]>([]);
    const [initialized, setInitialized] = useState(false);

    const runningItemsRef = useRef(new Map<string, () => boolean>());
    const initializingRef = useRef(false);
    const cancelledRef = useRef<Set<string>>(new Set());
    const pausedRef = useRef<Set<string>>(new Set());
    const networkPausedRef = useRef<Set<string>>(new Set());
    const activeCountRef = useRef(0);
    const persistenceChainRef = useRef<Promise<void>>(Promise.resolve());
    const persistenceHealthyRef = useRef(true);
    const startingItemsRef = useRef<Set<string>>(new Set());
    const uploadQueueRef = useRef(uploadQueue);
    const androidNetworkAvailableRef = useRef(androidNetworkAvailable);
    const desktopRevisionsRef = useRef<Map<string, number>>(new Map());
    const desktopStatusesRef = useRef<Map<string, string>>(new Map());

    uploadQueueRef.current = uploadQueue;
    androidNetworkAvailableRef.current = androidNetworkAvailable;

    // Android progress event listeners
    useEffect(() => {
        if (!isAndroidPlatform) return;

        let unlistenProgress: UnlistenFn | undefined;
        let unlistenRemote: UnlistenFn | undefined;

        listen<ProgressPayload>('upload-progress', (event) => {
            setUploadQueue((q) =>
                q.map((i) =>
                    i.id === event.payload.id && runningItemsRef.current.get(i.id)?.()
                        ? {
                              ...i,
                              progress: event.payload.percent,
                              uploadedBytes: event.payload.uploaded_bytes,
                              totalBytes: event.payload.total_bytes,
                              speedBytesPerSec: event.payload.speed_bytes_per_sec,
                          }
                        : i,
                ),
            );
        }).then((fn) => {
            unlistenProgress = fn;
        });

        listen<RemoteProgressPayload>('remote-upload-progress', (event) => {
            setUploadQueue((q) =>
                q.map((i) =>
                    i.id === event.payload.id &&
                    runningItemsRef.current.get(i.id)?.() &&
                    !['paused', 'cancelled', 'waiting_for_network'].includes(i.status)
                        ? {
                              ...i,
                              status: event.payload.phase,
                              progress: event.payload.percent,
                              speedBytesPerSec: event.payload.speed,
                              uploadedBytes: event.payload.uploaded_bytes,
                              totalBytes: event.payload.total_bytes,
                          }
                        : i,
                ),
            );
        }).then((fn) => {
            unlistenRemote = fn;
        });

        return () => {
            unlistenProgress?.();
            unlistenRemote?.();
        };
    }, []);

    // Handle active account switch
    useEffect(() => {
        if (isAndroidPlatform) {
            setUploadQueue((queue) =>
                queue.map((item) => {
                    if (
                        item.ownerId === ownerId ||
                        !['uploading', 'downloading', 'encrypting', 'verifying'].includes(
                            item.status,
                        )
                    ) {
                        return item;
                    }

                    pausedRef.current.add(item.id);

                    void invoke('cmd_cancel_transfer', {
                        transferId: item.id,
                    }).catch(() => undefined);

                    return {
                        ...item,
                        status: 'paused',
                        speedBytesPerSec: 0,
                        error: undefined,
                    };
                }),
            );

            return;
        }

        setUploadQueue([]);
        desktopRevisionsRef.current.clear();
        desktopStatusesRef.current.clear();
    }, [ownerId]);

    // Subscribe to Desktop Transfer Engine events
    useEffect(() => {
        if (isAndroidPlatform) return;

        let disposed = false;
        let unlisten: UnlistenFn | undefined;

        const accept = (
            job: Awaited<ReturnType<typeof listDesktopTransfers>>[number],
            notifyTransition = false,
        ) => {
            if (
                disposed ||
                !ownerId ||
                ownerRef.current !== ownerId ||
                job.ownerId !== ownerId ||
                job.direction !== 'upload'
            ) {
                return;
            }

            const knownRevision = desktopRevisionsRef.current.get(job.id) || 0;
            if (job.revision < knownRevision) return;

            const previousStatus = desktopStatusesRef.current.get(job.id);

            desktopRevisionsRef.current.set(job.id, job.revision);
            desktopStatusesRef.current.set(job.id, job.status);

            const item = transferJobToUploadItem(job);

            setUploadQueue((queue) =>
                queue.some((candidate) => candidate.id === item.id)
                    ? queue.map((candidate) =>
                          candidate.id === item.id ? item : candidate,
                      )
                    : [...queue, item],
            );

            if (notifyTransition && previousStatus !== job.status) {
                if (job.origin) {
                    if (job.status === 'completed') {
                        void invalidateFolderFileQueries(
                            queryClient,
                            job.folderId,
                            job.ownerId,
                        );
                    }
                } else if (job.status === 'completed') {
                    triggerHaptic('success');

                    void invalidateFolderFileQueries(
                        queryClient,
                        job.folderId,
                        job.ownerId,
                    );
                } else if (job.status === 'failed') {
                    toast.error(
                        i18n.t('transfer_copy.upload_failed', {
                            name: job.filename,
                            error:
                                job.error ||
                                i18n.t('transfer_copy.unknown_error'),
                        }),
                    );
                } else if (job.status === 'waiting_for_unlock') {
                    toast.warning(t('settings.encryption_mode_passphrase'));
                }
            }
        };

        void listenToDesktopTransfers(
            (job) => accept(job, true),
            (id) => {
                if (disposed || !isCurrent()) return;

                desktopRevisionsRef.current.delete(id);
                desktopStatusesRef.current.delete(id);

                setUploadQueue((queue) =>
                    queue.filter((item) => item.id !== id),
                );
            },
        )
            .then(async (listener) => {
                if (disposed) {
                    listener();
                    return;
                }

                unlisten = listener;

                const jobs = await listDesktopTransfers();
                jobs.forEach((job) => accept(job));
            })
            .catch((error) => {
                if (disposed || !isCurrent()) return;

                console.error(
                    '[Upload] Could not attach to the desktop transfer engine:',
                    error,
                );

                toast.error(i18n.t('transfer_copy.queue_load_error'));
            });

        return () => {
            disposed = true;
            unlisten?.();
        };
    }, [queryClient, t, ownerId]);

    // Initialize & restore persisted upload queue
    useEffect(() => {
        if (
            !store ||
            initialized ||
            initializingRef.current ||
            (!isAndroidPlatform && !ownerId)
        ) {
            return;
        }

        initializingRef.current = true;

        if (!isAndroidPlatform) {
            void store
                .get<QueueItem[]>('uploadQueue')
                .then(async (saved) => {
                    const pending = saved
                        ? restoreUploadQueue(saved, false)
                        : [];

                    if (pending.length > 0) {
                        await enqueueDesktopTransfers(
                            pending.map(uploadItemToTransferRequest),
                        );

                        await store.set('uploadQueue', []);
                        await store.save();

                        toast.info(
                            i18n.t('transfer_copy.migrated_uploads', {
                                count: pending.length,
                            }),
                        );
                    }

                    setInitialized(true);
                })
                .catch((error) => {
                    console.error(
                        '[Upload] Could not migrate the desktop recovery queue:',
                        error,
                    );

                    toast.error(i18n.t('transfer_copy.upload_migrate_failed'));
                    setInitialized(true);
                });

            return;
        }

        store
            .get<QueueItem[]>('uploadQueue')
            .then((saved) => {
                if (saved && saved.length > 0) {
                    const pending = restoreUploadQueue(
                        saved,
                        isAndroidPlatform,
                    );

                    if (pending.length > 0) {
                        setUploadQueue((previous) => [
                            ...pending.filter(
                                (item) =>
                                    !previous.some(
                                        (existing) => existing.id === item.id,
                                    ),
                            ),
                            ...previous,
                        ]);

                        const visibleCount = pending.filter(
                            (item) =>
                                ownerRef.current &&
                                item.ownerId === ownerRef.current,
                        ).length;

                        if (visibleCount) {
                            toast.info(
                                i18n.t('transfer_copy.restored_uploads', {
                                    count: visibleCount,
                                }),
                            );
                        }
                    }
                }

                setInitialized(true);
            })
            .catch((error) => {
                initializingRef.current = false;
                persistenceHealthyRef.current = false;

                console.error(
                    '[Upload] Could not restore the saved queue:',
                    error,
                );
            });
    }, [store, initialized, ownerId]);

    // Persist Android upload queue state
    useEffect(() => {
        if (!isAndroidPlatform || !store || !initialized) return;

        const pending = serializeUploadQueue(
            uploadQueue,
            isAndroidPlatform,
        );

        persistenceChainRef.current = persistenceChainRef.current
            .catch(() => undefined)
            .then(async () => {
                await store.set('uploadQueue', pending);
                await store.save();
                persistenceHealthyRef.current = true;
            })
            .catch((error) => {
                persistenceHealthyRef.current = false;

                console.error(
                    '[Upload] Could not persist the recovery queue:',
                    error,
                );
            });
    }, [store, uploadQueue, initialized]);

    // Sync desktop concurrency limits
    useEffect(() => {
        if (isAndroidPlatform) return;

        void configureDesktopTransferLimits(
            settings.maxConcurrentUploads || 1,
            settings.maxConcurrentDownloads || 1,
        ).catch((error) => {
            console.error(
                '[Transfer] Could not update concurrency limits:',
                error,
            );
        });
    }, [
        settings.maxConcurrentDownloads,
        settings.maxConcurrentUploads,
    ]);

    // Handle Android network availability changes
    useEffect(() => {
        if (!isAndroidPlatform || !initialized) return;

        const activeStatuses: QueueItem['status'][] = [
            'uploading',
            'downloading',
            'encrypting',
            'verifying',
        ];

        if (!androidNetworkAvailable) {
            setUploadQueue((queue) => {
                let changed = false;

                const next = queue.map((item) => {
                    if (!ownsItem(item)) return item;

                    if (
                        item.status !== 'pending' &&
                        !activeStatuses.includes(item.status)
                    ) {
                        return item;
                    }

                    changed = true;

                    if (activeStatuses.includes(item.status)) {
                        networkPausedRef.current.add(item.id);

                        void invoke('cmd_cancel_transfer', {
                            transferId: item.id,
                        }).catch(() => undefined);
                    }

                    return {
                        ...item,
                        status: 'waiting_for_network' as const,
                        error: androidWaitingReason,
                    };
                });

                return changed ? next : queue;
            });

            return;
        }

        setUploadQueue((queue) =>
            queue.some(
                (item) =>
                    ownsItem(item) &&
                    item.status === 'waiting_for_network',
            )
                ? queue.map((item) =>
                      ownsItem(item) &&
                      item.status === 'waiting_for_network'
                          ? {
                                ...item,
                                status: 'pending' as const,
                                error: undefined,
                            }
                          : item,
                  )
                : queue,
        );
    }, [
        androidNetworkAvailable,
        androidWaitingReason,
        initialized,
        ownerId,
    ]);

    // Process up to maxConcurrentUploads in parallel on Android
    useEffect(() => {
        if (
            !isAndroidPlatform ||
            !androidNetworkAvailable ||
            !store ||
            !initialized
        ) {
            return;
        }

        const maxConcurrent = settings.maxConcurrentUploads || 1;
        const available = maxConcurrent - activeCountRef.current;

        if (available <= 0) return;

        const pendingItems = uploadQueue
            .filter((item) => ownsItem(item) && item.status === 'pending')
            .slice(0, available);

        for (const item of pendingItems) {
            if (startingItemsRef.current.has(item.id)) continue;

            startingItemsRef.current.add(item.id);

            void (async () => {
                await persistenceChainRef.current;

                const current = uploadQueueRef.current.find(
                    (candidate) => candidate.id === item.id,
                );

                if (
                    !current ||
                    !ownsItem(current) ||
                    current.status !== 'pending' ||
                    !androidNetworkAvailableRef.current
                ) {
                    return;
                }

                if (!persistenceHealthyRef.current) {
                    setUploadQueue((queue) =>
                        queue.map((candidate) =>
                            candidate.id === item.id
                                ? {
                                      ...candidate,
                                      status: 'error',
                                      error:
                                          'Could not save this upload for background recovery. Retry after reopening the app.',
                                  }
                                : candidate,
                        ),
                    );

                    return;
                }

                await processItem(current);
            })().finally(() => {
                startingItemsRef.current.delete(item.id);

                if (
                    !isCurrent() &&
                    ownerRef.current === item.ownerId
                ) {
                    setUploadQueue((queue) => [...queue]);
                }
            });
        }
    }, [
        uploadQueue,
        settings.maxConcurrentUploads,
        androidNetworkAvailable,
        initialized,
        store,
        ownerId,
    ]);

    const enqueueUploadItems = async (items: QueueItem[]) => {
        if (items.length === 0) return;

        if (
            !isCurrent() ||
            items.some((item) => !ownsItem(item))
        ) {
            throw new Error('ACCOUNT_CHANGED');
        }

        if (isAndroidPlatform) {
            setUploadQueue((previous) =>
                isCurrent() ? [...previous, ...items] : previous,
            );

            return;
        }

        const jobs = await enqueueDesktopTransfers(
            items.map(uploadItemToTransferRequest),
        );

        setUploadQueue((previous) => {
            if (!isCurrent() || ownerRef.current !== ownerId) {
                return previous;
            }

            const currentJobs = jobs.filter((job) => {
                if (!ownerId || job.ownerId !== ownerId) return false;

                const knownRevision =
                    desktopRevisionsRef.current.get(job.id) || 0;

                return job.revision >= knownRevision;
            });

            const incoming = new Map(
                currentJobs.map((job) => [
                    job.id,
                    transferJobToUploadItem(job),
                ]),
            );

            const next = previous.map(
                (item) => incoming.get(item.id) || item,
            );

            const known = new Set(
                previous.map((item) => item.id),
            );

            for (const job of currentJobs) {
                desktopRevisionsRef.current.set(
                    job.id,
                    job.revision,
                );

                if (!known.has(job.id)) {
                    next.push(transferJobToUploadItem(job));
                }
            }

            return next;
        });
    };

    const cleanupResumableSource = async (item: QueueItem) => {
        if (item.tempZipPath) {
            try {
                await invoke('cmd_delete_temp_zip', {
                    path: item.tempZipPath,
                });
            } catch {
                // Best-effort cleanup
            }
        }

        if (item.androidStaged) {
            await invoke('cmd_delete_android_staged_upload', {
                path: item.path,
            }).catch(() => undefined);
        }
    };

    const processItem = async (item: QueueItem) => {
        if (!ownsItem(item)) return;

        runningItemsRef.current.set(item.id, isCurrent);

        let keepTemporaryFileForResume = false;

        const protection: UploadProtectionIntent = item.protection ?? {
            mode: settings.encryptionDefaultMode,
            protectMetadata: settings.encryptionProtectMetadata,
        };

        if (
            (protection.mode === 'passphrase' ||
                protection.mode === 'vault_and_passphrase') &&
            !protection.promptToken
        ) {
            setUploadQueue((queue) =>
                queue.map((i) =>
                    i.id === item.id
                        ? {
                              ...i,
                              protection,
                              status: 'waiting_for_unlock',
                              error: 'File passphrase required',
                          }
                        : i,
                ),
            );

            runningItemsRef.current.delete(item.id);
            return;
        }

        activeCountRef.current++;

        const initialStatus = item.url
            ? 'downloading'
            : 'uploading';

        setUploadQueue((queue) =>
            queue.map((i) =>
                i.id === item.id
                    ? {
                          ...i,
                          status: initialStatus,
                          progress: 0,
                      }
                    : i,
            ),
        );

        try {
            if (item.url) {
                await invoke('cmd_upload_from_url', {
                    ownerId: item.ownerId,
                    url: item.url,
                    folderId: item.folderId,
                    transferId: item.id,
                    protectionMode: protection.mode,
                    promptToken: protection.promptToken,
                    protectMetadata:
                        protection.protectMetadata ??
                        settings.encryptionProtectMetadata,
                    videoUploadMode: item.videoUploadMode ?? 'file',
                });
            } else {
                await invoke('cmd_upload_file', {
                    ownerId: item.ownerId,
                    path: item.path,
                    folderId: item.folderId,
                    transferId: item.id,
                    protectionMode: protection.mode,
                    promptToken: protection.promptToken,
                    protectMetadata:
                        protection.protectMetadata ??
                        settings.encryptionProtectMetadata,
                    videoUploadMode: item.videoUploadMode ?? 'file',
                });
            }

            if (!isCurrent()) return;

            // A resolved backend invocation means the upload completed even
            // if a late pause request raced with its final bytes.
            pausedRef.current.delete(item.id);
            networkPausedRef.current.delete(item.id);

            if (cancelledRef.current.has(item.id)) {
                cancelledRef.current.delete(item.id);
            } else {
                setUploadQueue((queue) =>
                    queue.map((i) =>
                        i.id === item.id
                            ? {
                                  ...i,
                                  status: 'success',
                                  progress: 100,
                              }
                            : i,
                    ),
                );

                triggerHaptic('success');

                void invalidateFolderFileQueries(
                    queryClient,
                    item.folderId,
                    item.ownerId,
                );
            }

            if (!keepTemporaryFileForResume) {
                await cleanupResumableSource(item);
            }
        } catch (e) {
            if (!isCurrent()) return;

            if (networkPausedRef.current.has(item.id)) {
                networkPausedRef.current.delete(item.id);
                keepTemporaryFileForResume = true;
            } else if (pausedRef.current.has(item.id)) {
                pausedRef.current.delete(item.id);
                keepTemporaryFileForResume = true;
            } else if (!cancelledRef.current.has(item.id)) {
                const errMsg = String(e);

                if (errMsg.includes('Transfer cancelled')) {
                    setUploadQueue((queue) =>
                        queue.map((i) =>
                            i.id === item.id
                                ? {
                                      ...i,
                                      status: 'cancelled',
                                  }
                                : i,
                        ),
                    );
                } else if (
                    errMsg.includes('VAULT_LOCKED') ||
                    errMsg.includes('KEY_REQUIRED')
                ) {
                    keepTemporaryFileForResume = Boolean(
                        item.tempZipPath || item.androidStaged,
                    );

                    setUploadQueue((queue) =>
                        queue.map((i) =>
                            i.id === item.id
                                ? {
                                      ...i,
                                      status: 'waiting_for_unlock',
                                      error: errMsg,
                                      protection: i.protection
                                          ? {
                                                ...i.protection,
                                                promptToken: undefined,
                                            }
                                          : protection,
                                  }
                                : i,
                        ),
                    );

                    toast.warning(
                        t('settings.encryption_mode_passphrase'),
                    );
                } else if (
                    errMsg.includes('FILE_TOO_BIG') ||
                    errMsg.includes('too large') ||
                    errMsg.includes('2 GB')
                ) {
                    setUploadQueue((queue) =>
                        queue.map((i) =>
                            i.id === item.id
                                ? {
                                      ...i,
                                      status: 'error',
                                      error: errMsg,
                                  }
                                : i,
                        ),
                    );

                    toast.error(
                        'Upload failed: Telegram has a 2 GB file size limit. Try splitting large folders.',
                    );
                } else if (
                    isAndroidPlatform &&
                    isTransientNetworkError(errMsg)
                ) {
                    keepTemporaryFileForResume = true;

                    setUploadQueue((queue) =>
                        queue.map((i) =>
                            i.id === item.id
                                ? {
                                      ...i,
                                      status: 'waiting_for_network',
                                      error:
                                          'Waiting for a stable network connection',
                                  }
                                : i,
                        ),
                    );
                } else {
                    keepTemporaryFileForResume = Boolean(
                        item.tempZipPath || item.androidStaged,
                    );

                    const displayPath = item.url || item.path;

                    setUploadQueue((queue) =>
                        queue.map((i) =>
                            i.id === item.id
                                ? {
                                      ...i,
                                      status: 'error',
                                      error: errMsg,
                                  }
                                : i,
                        ),
                    );

                    toast.error(
                        i18n.t('transfer_copy.upload_failed', {
                            name: displayPath.split('/').pop(),
                            error: String(e),
                        }),
                    );
                }
            } else if (cancelledRef.current.has(item.id)) {
                cancelledRef.current.delete(item.id);
            }

            if (!keepTemporaryFileForResume) {
                await cleanupResumableSource(item);
            }
        } finally {
            runningItemsRef.current.delete(item.id);

            if (!isCurrent()) {
                pausedRef.current.delete(item.id);
                networkPausedRef.current.delete(item.id);
                cancelledRef.current.delete(item.id);
            }

            activeCountRef.current--;

            // Trigger another pass after releasing the transfer slot.
            setUploadQueue((queue) => [...queue]);
        }
    };

    const stageProtectionForFiles = async (
        count: number,
        requestedMode = settings.encryptionDefaultMode,
    ): Promise<UploadProtectionIntent[] | null> => {
        requireCurrent();

        const mode = requestedMode;

        const base: UploadProtectionIntent = {
            mode,
            protectMetadata: settings.encryptionProtectMetadata,
        };

        if (
            mode !== 'passphrase' &&
            mode !== 'vault_and_passphrase'
        ) {
            return Array.from(
                { length: count },
                () => ({ ...base }),
            );
        }

        const accepted = await confirm({
            title: t('settings.encryption_disclaimer_title'),
            message: t('settings.encryption_disclaimer_body'),
            variant: 'info',
        });

        if (!accepted) return null;

        requireCurrent();

        const passphrase = await promptSecret({
            title: t('settings.encryption_mode_passphrase'),
            message: t('settings.min_passphrase_length'),
            confirmEntry: true,
            minBytes: 8,
        });

        if (!passphrase) return null;

        requireCurrent();

        try {
            const tokens = await Promise.all(
                Array.from(
                    { length: count },
                    () =>
                        invoke<number>(
                            'cmd_stage_file_passphrase',
                            { passphrase },
                        ),
                ),
            );

            requireCurrent();

            return tokens.map((promptToken) => ({
                ...base,
                promptToken,
            }));
        } catch (error) {
            requireCurrent();

            toast.error(
                `Could not prepare encrypted upload: ${String(error)}`,
            );

            return null;
        }
    };

    const chooseAndStageProtection = async (
        count: number,
    ): Promise<UploadProtectionIntent[] | null> => {
        requireCurrent();

        const choice: UploadChoice | null =
            await chooseUploadProtection(count);

        requireCurrent();

        if (!choice) return null;

        if (choice === 'store') {
            return stageProtectionForFiles(count, 'standard');
        }

        const protectedMode =
            settings.encryptionDefaultMode === 'standard'
                ? 'vault'
                : settings.encryptionDefaultMode;

        return stageProtectionForFiles(
            count,
            protectedMode,
        );
    };

    const queueFiles = async (
        paths: string[],
        destinationFolderId: number | null = activeFolderId,
        protectionIntents?: UploadProtectionIntent[],
    ): Promise<number> => {
        requireCurrent();

        const validPaths = paths.filter((path) => Boolean(path));

        if (validPaths.length === 0) return 0;

        if (!ownerId) {
            toast.error('Please sign in before uploading files.');
            return 0;
        }

        const destination = getUploadDestination(
            destinationFolderId,
        );

        if (!destination.allowed) {
            toast.error(getDestinationError());
            return 0;
        }

        const uploadDestinationId = destination.folderId;

        const protection =
            protectionIntents ??
            (await chooseAndStageProtection(validPaths.length));

        requireCurrent();

        if (!protection) return 0;

        const items: QueueItem[] = validPaths.map((path, index) => ({
            id: crypto.randomUUID(),
            path,
            name: path.split(/[\\/]/).pop() || path,
            size: 0,
            progress: 0,
            status: 'pending',
            folderId: uploadDestinationId,
            ownerId,
            protection: protection[index],
            videoUploadMode: effectiveVideoUploadMode(
                path,
                settings.videoUploadMode,
            ),
        }));

        try {
            await enqueueUploadItems(items);
            return items.length;
        } catch (error) {
            requireCurrent();

            toast.error(
                `Could not queue uploads: ${userFacingError(error)}`,
            );

            return 0;
        }
    };

    const handleManualUpload = async (
        destinationFolderId: number | null = activeFolderId,
    ) => {
        requireCurrent();

        try {
            const selected = await open({
                multiple: true,
                directory: false,
            });

            requireCurrent();

            if (!selected) return 0;

            const paths = Array.isArray(selected)
                ? selected
                : [selected];

            return await queueFiles(
                paths,
                destinationFolderId,
            );
        } catch (error) {
            requireCurrent();

            toast.error(
                `Could not select files: ${userFacingError(error)}`,
            );

            return 0;
        }
    };

    const handleDropUpload = async (
        result: DropUploadResult,
        destinationFolderId: number | null = activeFolderId,
    ) => {
        requireCurrent();

        const paths = result.paths
            .filter(
                (item: DroppedPathValidation) => item.valid,
            )
            .map(
                (item: DroppedPathValidation) => item.path,
            );

        if (paths.length === 0) {
            toast.error(
                'No valid files were found in the dropped items.',
            );

            return 0;
        }

        return queueFiles(
            paths,
            destinationFolderId,
        );
    };

    const handleFolderUpload = async (
        destinationFolderId: number | null = activeFolderId,
    ) => {
        requireCurrent();

        if (!ownerId) {
            toast.error(
                'Please sign in before uploading folders.',
            );

            return 0;
        }

        const destination = getUploadDestination(
            destinationFolderId,
        );

        if (!destination.allowed) {
            toast.error(getDestinationError());
            return 0;
        }

        const uploadDestinationId = destination.folderId;

        try {
            const selected = await open({
                directory: true,
                multiple: true,
            });

            requireCurrent();

            if (!selected) return 0;

            const folders = Array.isArray(selected)
                ? selected
                : [selected];

            if (folders.length === 0) return 0;

            const protection =
                await chooseAndStageProtection(folders.length);

            requireCurrent();

            if (!protection) return 0;

            const items: QueueItem[] = [];

            for (
                let index = 0;
                index < folders.length;
                index++
            ) {
                const folderPath = folders[index];

                const folderName =
                    folderPath
                        .split(/[\\/]/)
                        .filter(Boolean)
                        .pop() || folderPath;

                try {
                    const zipPath = await invoke<string>(
                        'cmd_create_folder_zip',
                        { path: folderPath },
                    );

                    requireCurrent();

                    items.push({
                        id: crypto.randomUUID(),
                        path: zipPath,
                        name: `${folderName}.zip`,
                        size: 0,
                        progress: 0,
                        status: 'pending',
                        folderId: uploadDestinationId,
                        ownerId,
                        tempZipPath: zipPath,
                        protection: protection[index],
                        videoUploadMode: 'file',
                    });
                } catch (error) {
                    requireCurrent();

                    toast.error(
                        `Could not prepare folder "${folderName}": ${userFacingError(error)}`,
                    );
                }
            }

            if (items.length === 0) return 0;

            try {
                await enqueueUploadItems(items);
                return items.length;
            } catch (error) {
                requireCurrent();

                await Promise.all(
                    items.map((item) =>
                        cleanupResumableSource(item),
                    ),
                );

                toast.error(
                    `Could not queue folders: ${userFacingError(error)}`,
                );

                return 0;
            }
        } catch (error) {
            requireCurrent();

            toast.error(
                `Folder upload failed: ${userFacingError(error)}`,
            );

            return 0;
        }
    };

    const cancelUpload = async (id: string) => {
        requireCurrent();

        const item = uploadQueueRef.current.find(
            (candidate) => candidate.id === id,
        );

        if (!item || !ownsItem(item)) return;

        cancelledRef.current.add(id);
        pausedRef.current.delete(id);
        networkPausedRef.current.delete(id);

        try {
            if (!isAndroidPlatform) {
                await transferItemAction(id, 'cancel');
            } else {
                await invoke('cmd_cancel_transfer', {
                    transferId: id,
                });
            }

            requireCurrent();

            setUploadQueue((queue) =>
                queue.map((candidate) =>
                    candidate.id === id
                        ? {
                              ...candidate,
                              status: 'cancelled',
                              progress: 0,
                          }
                        : candidate,
                ),
            );

            await cleanupResumableSource(item);
        } catch (error) {
            requireCurrent();

            cancelledRef.current.delete(id);

            toast.error(
                `Could not cancel upload: ${userFacingError(error)}`,
            );
        }
    };

    const pauseUpload = async (id: string) => {
        requireCurrent();

        const item = uploadQueueRef.current.find(
            (candidate) => candidate.id === id,
        );

        if (!item || !ownsItem(item)) return;

        try {
            if (!isAndroidPlatform) {
                await transferItemAction(id, 'pause');
                return;
            }

            pausedRef.current.add(id);

            await invoke('cmd_cancel_transfer', {
                transferId: id,
            });

            requireCurrent();

            setUploadQueue((queue) =>
                queue.map((candidate) =>
                    candidate.id === id
                        ? {
                              ...candidate,
                              status: 'paused',
                              speedBytesPerSec: 0,
                              error: undefined,
                          }
                        : candidate,
                ),
            );
        } catch (error) {
            requireCurrent();

            pausedRef.current.delete(id);

            toast.error(
                `Could not pause upload: ${userFacingError(error)}`,
            );
        }
    };

    const resumeUpload = async (id: string) => {
        requireCurrent();

        const item = uploadQueueRef.current.find(
            (candidate) => candidate.id === id,
        );

        if (!item || !ownsItem(item)) return;

        if (
            item.status !== 'paused' &&
            item.status !== 'error' &&
            item.status !== 'waiting_for_unlock' &&
            item.status !== 'waiting_for_network' &&
            item.status !== 'cancelled'
        ) {
            return;
        }

        if (item.status === 'waiting_for_unlock') {
            const protection =
                await chooseAndStageProtection(1);

            requireCurrent();

            if (!protection?.[0]) return;

            setUploadQueue((queue) =>
                queue.map((candidate) =>
                    candidate.id === id
                        ? {
                              ...candidate,
                              status: 'pending',
                              error: undefined,
                              protection: protection[0],
                          }
                        : candidate,
                ),
            );

            return;
        }

        if (!isAndroidPlatform) {
            try {
                await transferItemAction(id, 'resume');
                return;
            } catch (error) {
                requireCurrent();

                toast.error(
                    `Could not resume upload: ${userFacingError(error)}`,
                );

                return;
            }
        }

        pausedRef.current.delete(id);
        networkPausedRef.current.delete(id);
        cancelledRef.current.delete(id);

        setUploadQueue((queue) =>
            queue.map((candidate) =>
                candidate.id === id
                    ? {
                          ...candidate,
                          status: 'pending',
                          error: undefined,
                      }
                    : candidate,
            ),
        );
    };

    const clearCompletedUploads = async () => {
        requireCurrent();

        try {
            if (!isAndroidPlatform) {
                await clearTerminalTransfers('upload');

                requireCurrent();

                setUploadQueue((queue) =>
                    queue.filter(
                        (item) =>
                            !ownsItem(item) ||
                            ![
                                'success',
                                'cancelled',
                                'error',
                            ].includes(item.status),
                    ),
                );

                return;
            }

            setUploadQueue((queue) =>
                queue.filter(
                    (item) =>
                        !ownsItem(item) ||
                        ![
                            'success',
                            'cancelled',
                            'error',
                        ].includes(item.status),
                ),
            );
        } catch (error) {
            requireCurrent();

            toast.error(
                `Could not clear completed uploads: ${userFacingError(error)}`,
            );
        }
    };

    const retryUpload = async (id: string) => {
        requireCurrent();

        const item = uploadQueueRef.current.find(
            (candidate) => candidate.id === id,
        );

        if (!item || !ownsItem(item)) return;

        if (!isAndroidPlatform) {
            try {
                await transferItemAction(id, 'retry');
                return;
            } catch (error) {
                requireCurrent();

                toast.error(
                    `Could not retry upload: ${userFacingError(error)}`,
                );

                return;
            }
        }

        if (
            item.status !== 'error' &&
            item.status !== 'cancelled'
        ) {
            return;
        }

        cancelledRef.current.delete(id);
        pausedRef.current.delete(id);
        networkPausedRef.current.delete(id);

        setUploadQueue((queue) =>
            queue.map((candidate) =>
                candidate.id === id
                    ? {
                          ...candidate,
                          status: 'pending',
                          progress: 0,
                          error: undefined,
                      }
                    : candidate,
            ),
        );
    };

    const handleUrlUpload = async (
        url: string,
        destinationFolderId: number | null = activeFolderId,
    ) => {
        requireCurrent();

        const trimmedUrl = url.trim();

        if (!trimmedUrl) {
            toast.error('Enter a URL to upload.');
            return 0;
        }

        if (!ownerId) {
            toast.error(
                'Please sign in before uploading from a URL.',
            );

            return 0;
        }

        let parsedUrl: URL;

        try {
            parsedUrl = new URL(trimmedUrl);

            if (
                !['http:', 'https:'].includes(
                    parsedUrl.protocol,
                )
            ) {
                throw new Error(
                    'Only HTTP and HTTPS URLs are supported.',
                );
            }
        } catch (error) {
            toast.error(userFacingError(error));
            return 0;
        }

        const destination = getUploadDestination(
            destinationFolderId,
        );

        if (!destination.allowed) {
            toast.error(getDestinationError());
            return 0;
        }

        const uploadDestinationId = destination.folderId;

        const protection =
            await chooseAndStageProtection(1);

        requireCurrent();

        if (!protection?.[0]) return 0;

        const filename =
            decodeURIComponent(
                parsedUrl.pathname.split('/').pop() || '',
            ) ||
            parsedUrl.hostname ||
            'download';

        const item: QueueItem = {
            id: crypto.randomUUID(),
            path: trimmedUrl,
            name: filename,
            size: 0,
            progress: 0,
            status: 'pending',
            folderId: uploadDestinationId,
            ownerId,
            url: trimmedUrl,
            protection: protection[0],
            videoUploadMode: effectiveVideoUploadMode(
                filename,
                settings.videoUploadMode,
            ),
        };

        try {
            await enqueueUploadItems([item]);
            return 1;
        } catch (error) {
            requireCurrent();

            toast.error(
                `Could not queue URL upload: ${userFacingError(error)}`,
            );

            return 0;
        }
    };

    return {
        uploadQueue: uploadQueue.filter((item) =>
            ownsItem(item),
        ),
        initialized,
        handleManualUpload,
        handleDropUpload,
        handleFolderUpload,
        handleUrlUpload,
        cancelUpload,
        pauseUpload,
        resumeUpload,
        clearCompletedUploads,
        retryUpload,
        queueFiles,
    };
}
