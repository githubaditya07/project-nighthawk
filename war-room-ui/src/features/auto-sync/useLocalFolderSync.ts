import { useCallback, useEffect, useRef, useState } from 'react';
import { VaultFileItem } from '../../types';
import { encryptFileClientSide } from '../../utils/webCrypto';

interface UseLocalFolderSyncOptions {
  apiBase: string;
  token: string | null;
  userId: string | null;
  vaultFiles: VaultFileItem[];
  onRefreshAll: () => Promise<void>;
  onToast: (message: string, color?: string) => void;
}

const IGNORED_EXTS = ['.tmp', '.crdownload', '.part', '.swp', '.ds_store'];
const ALLOWED_EXTS = [
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg',
  '.mp4', '.mov', '.webm', '.avi', '.mkv',
  '.pdf', '.txt', '.md', '.json', '.csv', '.log', '.bin', '.enc',
];

const isEligibleFile = (name: string) => {
  const lower = name.toLowerCase();
  if (name.startsWith('.')) return false;
  if (IGNORED_EXTS.some((ext) => lower.endsWith(ext))) return false;
  if (!lower.includes('.')) return true;
  return ALLOWED_EXTS.some((ext) => lower.endsWith(ext));
};

const fileSig = (f: File) => `${f.name}:${f.size}:${f.lastModified}`;

export function useLocalFolderSync({
  apiBase,
  token,
  userId,
  vaultFiles,
  onRefreshAll,
  onToast,
}: UseLocalFolderSyncOptions) {
  const [dirHandle, setDirHandle] = useState<FileSystemDirectoryHandle | null>(null);
  const [folderName, setFolderName] = useState<string | null>(() => {
    if (typeof window === 'undefined' || !userId) return null;
    return localStorage.getItem(`nighthawk_sync_folder_${userId}`);
  });
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState<number | null>(null);
  const [syncLabel, setSyncLabel] = useState<string | null>(null);
  const [syncedCount, setSyncedCount] = useState<number>(0);
  const [lastScanAt, setLastScanAt] = useState<string | null>(null);
  const [stripExif, setStripExif] = useState<boolean>(true);
  const [e2eePassphrase, setE2eePassphrase] = useState<string>('');

  const fallbackInputRef = useRef<HTMLInputElement | null>(null);
  const seenSizesRef = useRef<Map<string, number>>(new Map());
  const syncingRef = useRef<boolean>(false);
  const vaultFilesRef = useRef<VaultFileItem[]>(vaultFiles);
  vaultFilesRef.current = vaultFiles;

  const sigStorageKey = userId ? `nighthawk_sync_sigs_${userId}` : 'nighthawk_sync_sigs_anon';
  const folderStorageKey = userId ? `nighthawk_sync_folder_${userId}` : 'nighthawk_sync_folder_anon';

  const loadSignatures = useCallback((): Set<string> => {
    try {
      const raw = localStorage.getItem(sigStorageKey);
      if (!raw) return new Set();
      return new Set(JSON.parse(raw) as string[]);
    } catch {
      return new Set();
    }
  }, [sigStorageKey]);

  const saveSignatures = useCallback(
    (sigs: Set<string>) => {
      try {
        localStorage.setItem(sigStorageKey, JSON.stringify(Array.from(sigs)));
        setSyncedCount(sigs.size);
      } catch {
        // ignore storage quota errors
      }
    },
    [sigStorageKey]
  );

  useEffect(() => {
    if (!userId) return;
    setFolderName(localStorage.getItem(folderStorageKey));
    setSyncedCount(loadSignatures().size);
  }, [userId, folderStorageKey, loadSignatures]);

  const collectFilesRecursive = useCallback(
    async (handle: FileSystemDirectoryHandle, depth = 0): Promise<File[]> => {
      if (depth > 2) return [];
      const collected: File[] = [];
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        for await (const [, entry] of (handle as any).entries()) {
          if (!entry || entry.name.startsWith('.')) continue;
          if (entry.kind === 'file') {
            if (!isEligibleFile(entry.name)) continue;
            try {
              const file = await (entry as FileSystemFileHandle).getFile();
              collected.push(file);
            } catch {
              // ignore transient lock on file
            }
          } else if (entry.kind === 'directory' && depth < 2) {
            const nested = await collectFilesRecursive(
              entry as FileSystemDirectoryHandle,
              depth + 1
            );
            collected.push(...nested);
          }
        }
      } catch {
        // permission revoked or folder moved
      }
      return collected;
    },
    []
  );

  const uploadBatch = useCallback(
    async (files: File[], isInitialScan = false) => {
      if (!token || syncingRef.current || files.length === 0) return;
      syncingRef.current = true;
      const sigs = loadSignatures();
      const existingVault = vaultFilesRef.current;

      const candidates: File[] = [];
      for (const file of files) {
        if (file.size <= 0 || !isEligibleFile(file.name)) continue;
        const sig = fileSig(file);
        if (sigs.has(sig)) continue;

        const matchingVault = existingVault.some(
          (vf) =>
            !vf.trashed &&
            (vf.filename === file.name || vf.filename === `${file.name}.enc`) &&
            vf.original_size === file.size
        );
        if (matchingVault) {
          sigs.add(sig);
          continue;
        }

        // Wait until file size stabilizes across 2 checks for newly written files
        const ageMs = Date.now() - file.lastModified;
        const prevSize = seenSizesRef.current.get(sig);
        seenSizesRef.current.set(sig, file.size);
        if (!isInitialScan && ageMs < 4000 && prevSize !== file.size) {
          continue;
        }

        candidates.push(file);
      }

      saveSignatures(sigs);
      if (candidates.length === 0) {
        syncingRef.current = false;
        setLastScanAt(new Date().toLocaleTimeString());
        return;
      }

      setIsSyncing(true);
      setSyncProgress(5);
      let uploadedAny = false;

      try {
        for (let idx = 0; idx < candidates.length; idx++) {
          const file = candidates[idx];
          setSyncLabel(`Syncing ${idx + 1} of ${candidates.length}: ${file.name}`);
          setSyncProgress(Math.round(((idx + 0.3) / candidates.length) * 100));

          let blobToSend: Blob = file;
          let sendName = file.name;
          const useE2EE = e2eePassphrase.trim().length > 0;

          if (useE2EE) {
            const plain = await file.arrayBuffer();
            const enc = await encryptFileClientSide(plain, e2eePassphrase.trim());
            blobToSend = new Blob([enc.buffer as ArrayBuffer], {
              type: 'application/octet-stream',
            });
            sendName = file.name.endsWith('.enc') ? file.name : `${file.name}.enc`;
          }

          const fd = new FormData();
          fd.append('file', blobToSend, sendName);
          fd.append('encrypted_client_side', String(useE2EE));
          fd.append('strip_exif', String(stripExif));
          fd.append('album', folderName ? `Auto-Sync (${folderName})` : 'Auto-Synced');

          const res = await fetch(`${apiBase}/api/upload`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: fd,
          });

          if (res.ok) {
            sigs.add(fileSig(file));
            saveSignatures(sigs);
            uploadedAny = true;
            onToast(`Auto-Synced: ${file.name} -> 12/12 Shards`, '#7A9E7E');
          } else {
            const err = await res.json().catch(() => ({ error: 'Sync upload failed' }));
            onToast(err.error || `Sync failed for ${file.name}`, '#B5363A');
            if (res.status === 402) break;
          }
          setSyncProgress(Math.round(((idx + 1) / candidates.length) * 100));
        }

        if (uploadedAny) {
          await onRefreshAll();
        }
      } finally {
        setIsSyncing(false);
        setSyncLabel(null);
        setSyncProgress(null);
        setLastScanAt(new Date().toLocaleTimeString());
        syncingRef.current = false;
      }
    },
    [
      apiBase,
      e2eePassphrase,
      folderName,
      loadSignatures,
      onRefreshAll,
      onToast,
      saveSignatures,
      stripExif,
      token,
    ]
  );

  const scanConnectedHandle = useCallback(
    async (handle: FileSystemDirectoryHandle, isInitialScan = false) => {
      const files = await collectFilesRecursive(handle, 0);
      await uploadBatch(files, isInitialScan);
    },
    [collectFilesRecursive, uploadBatch]
  );

  // Live 2-second folder polling watcher while directory handle is connected
  useEffect(() => {
    if (!dirHandle || !token) return;
    const interval = window.setInterval(() => {
      scanConnectedHandle(dirHandle, false);
    }, 2000);
    return () => window.clearInterval(interval);
  }, [dirHandle, token, scanConnectedHandle]);

  const supportsDirectoryPicker =
    typeof window !== 'undefined' && 'showDirectoryPicker' in window;

  const connectFolder = async () => {
    if (supportsDirectoryPicker) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const handle = (await (window as any).showDirectoryPicker({
          mode: 'read',
        })) as FileSystemDirectoryHandle;
        setDirHandle(handle);
        setFolderName(handle.name);
        localStorage.setItem(folderStorageKey, handle.name);
        onToast(`Connected live watcher: ${handle.name} (2s scan)`, '#4D8FB8');
        await scanConnectedHandle(handle, true);
      } catch (err) {
        if ((err as DOMException)?.name !== 'AbortError') {
          onToast('Unable to access selected folder.', '#B5363A');
        }
      }
    } else {
      fallbackInputRef.current?.click();
    }
  };

  const handleFallbackFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    const rel = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath || '';
    const derivedName = rel.split('/')[0] || 'Selected Folder';
    setFolderName(derivedName);
    localStorage.setItem(folderStorageKey, derivedName);
    onToast(`Scanning ${derivedName} (${files.length} files)...`, '#4D8FB8');
    await uploadBatch(files, true);
  };

  const syncNow = async () => {
    if (dirHandle) {
      await scanConnectedHandle(dirHandle, true);
      onToast(`Synced ${dirHandle.name} up to date.`, '#7A9E7E');
    } else {
      await connectFolder();
    }
  };

  const disconnectFolder = () => {
    setDirHandle(null);
    setFolderName(null);
    localStorage.removeItem(folderStorageKey);
    seenSizesRef.current.clear();
    onToast('Disconnected local folder watcher.', '#6B6B6B');
  };

  return {
    dirHandle,
    folderName,
    isWatching: Boolean(dirHandle),
    isSyncing,
    syncProgress,
    syncLabel,
    syncedCount,
    lastScanAt,
    stripExif,
    setStripExif,
    e2eePassphrase,
    setE2eePassphrase,
    supportsDirectoryPicker,
    fallbackInputRef,
    connectFolder,
    handleFallbackFiles,
    syncNow,
    disconnectFolder,
  };
}
