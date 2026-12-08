import React, { useEffect, useMemo, useState } from 'react';
import {
  Image as ImageIcon,
  Star,
  Folder,
  Lock,
  CloudOff,
  Archive,
  Trash2,
  Search,
  UploadCloud,
  Sparkles,
  Share2,
  Download,
  ChevronLeft,
  ChevronRight,
  Info,
  X,
  Check,
  Shield,
  Menu,
  HardDrive,
  RotateCcw,
  FolderPlus,
  Send,
} from 'lucide-react';
import { SystemSnapshot } from '../../types';
import { encryptFileClientSide, decryptFileClientSide } from '../../utils/webCrypto';
import { MerkleProofVisualizer } from '../../components/MerkleProofVisualizer';
import { TransferWorkspace } from './TransferWorkspace';

export interface VaultFileItem {
  file_id: string;
  user_id: string;
  filename: string;
  mime_type: string;
  original_size: number;
  original_blake3: string;
  merkle_root: string;
  encrypted_client_side: boolean;
  exif_stripped: boolean;
  in_locked_safe: boolean;
  starred: boolean;
  archived: boolean;
  trashed: boolean;
  local_offloaded: boolean;
  album: string | null;
  created_at: string;
}

type SidebarSection =
  | 'photos'
  | 'favorites'
  | 'albums'
  | 'encrypted'
  | 'mesh_only'
  | 'safe'
  | 'archive'
  | 'trash';

interface MediaVaultGalleryProps {
  apiBase: string;
  token: string;
  userEmail?: string;
  snapshot: SystemSnapshot;
  refreshKey?: number;
  connectedFolderName?: string | null;
  isWatchingFolder?: boolean;
  onConnectLocalFolder?: () => void;
  onRefreshAll: () => Promise<void>;
  onToast: (msg: string, color?: string) => void;
}

const formatSize = (bytes: number) => {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
};

export const MediaVaultGallery: React.FC<MediaVaultGalleryProps> = ({
  apiBase,
  token,
  userEmail = '',
  snapshot,
  refreshKey = 0,
  connectedFolderName = null,
  isWatchingFolder = false,
  onConnectLocalFolder,
  onRefreshAll,
  onToast,
}) => {
  const isTransferRole =
    userEmail === 'user1@nighthawk.io' || userEmail === 'user2@nighthawk.io';
  const [vaultViewMode, setVaultViewMode] = useState<'gallery' | 'transfer'>(() =>
    isTransferRole ? 'transfer' : 'gallery'
  );
  useEffect(() => {
    setVaultViewMode(
      userEmail === 'user1@nighthawk.io' || userEmail === 'user2@nighthawk.io'
        ? 'transfer'
        : 'gallery'
    );
  }, [userEmail]);
  const [files, setFiles] = useState<VaultFileItem[]>([]);
  const [section, setSection] = useState<SidebarSection>('photos');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Safe PIN lock (120s auto-lock)
  const [safeUnlocked, setSafeUnlocked] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [lastSafeActivity, setLastSafeActivity] = useState<number>(Date.now());

  // Upload Modal
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [useE2EE, setUseE2EE] = useState(false);
  const [e2eePassphrase, setE2eePassphrase] = useState('');
  const [stripExif, setStripExif] = useState(true);
  const [uploadAlbum, setUploadAlbum] = useState('');
  const [uploadToSafe, setUploadToSafe] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isSeeding, setIsSeeding] = useState(false);

  // Lightbox
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [showInfoDrawer, setShowInfoDrawer] = useState(false);
  const [decryptedUrl, setDecryptedUrl] = useState<string | null>(null);
  const [decryptPass, setDecryptPass] = useState('');

  // Share Modal
  const [shareTarget, setShareTarget] = useState<VaultFileItem | null>(null);
  const [shareHours, setShareHours] = useState<number>(24);
  const [burnAfterRead, setBurnAfterRead] = useState(false);
  const [createdShareUrl, setCreatedShareUrl] = useState<string | null>(null);

  const loadVault = async () => {
    try {
      const res = await fetch(`${apiBase}/api/vault`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setFiles(await res.json());
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadVault();
  }, [token, snapshot.manifest?.file_id, refreshKey]);

  // 120s auto-lock for Private Safe
  useEffect(() => {
    if (!safeUnlocked) return;
    const timer = window.setInterval(() => {
      if (Date.now() - lastSafeActivity >= 120_000) {
        setSafeUnlocked(false);
        onToast('Private Safe auto-locked after 120s of inactivity.', '#C8853A');
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [safeUnlocked, lastSafeActivity]);

  const touchSafe = () => setLastSafeActivity(Date.now());

  const handleUnlockSafe = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await fetch(`${apiBase}/api/auth/verify-safe-pin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ pin: pinInput }),
      });
      if (res.ok) {
        setSafeUnlocked(true);
        setPinInput('');
        touchSafe();
        onToast('Private Safe unlocked (auto-locks in 120s).', '#7A9E7E');
      } else {
        onToast('Incorrect PIN (demo PIN: 1234)', '#B5363A');
      }
    } catch {
      onToast('PIN verification failed', '#B5363A');
    }
  };

  const handleSeedDemo = async () => {
    setIsSeeding(true);
    try {
      const res = await fetch(`${apiBase}/api/vault/seed-demo`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setFiles(await res.json());
        await onRefreshAll();
        onToast('Seeded 6 procedural RS(8,4) photos into Vault.', '#7A9E7E');
      }
    } catch {
      onToast('Failed to seed sample album', '#B5363A');
    } finally {
      setIsSeeding(false);
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile) return;
    if (useE2EE && !e2eePassphrase.trim()) {
      onToast('Enter a passphrase for Client-Side E2EE.', '#B5363A');
      return;
    }

    setIsUploading(true);
    try {
      let fileToSend: Blob = uploadFile;
      let sendName = uploadFile.name;

      if (useE2EE) {
        const plain = await uploadFile.arrayBuffer();
        const encrypted = await encryptFileClientSide(plain, e2eePassphrase);
        fileToSend = new Blob([encrypted.buffer as ArrayBuffer], {
          type: 'application/octet-stream',
        });
        sendName = uploadFile.name.endsWith('.enc') ? uploadFile.name : `${uploadFile.name}.enc`;
      }

      const fd = new FormData();
      fd.append('file', fileToSend, sendName);
      fd.append('encrypted_client_side', String(useE2EE));
      fd.append('strip_exif', String(stripExif));
      if (uploadAlbum.trim()) fd.append('album', uploadAlbum.trim());
      fd.append('in_locked_safe', String(uploadToSafe));

      const res = await fetch(`${apiBase}/api/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: fd,
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Upload failed' }));
        onToast(err.error || 'Upload failed', '#B5363A');
        return;
      }

      setUploadOpen(false);
      setUploadFile(null);
      setE2eePassphrase('');
      await loadVault();
      await onRefreshAll();
      onToast(
        useE2EE
          ? 'Encrypted in browser & sharded across 12 RS(8,4) nodes.'
          : 'Uploaded & stripped metadata across 12 RS(8,4) nodes.',
        '#7A9E7E'
      );
    } catch {
      onToast('Upload failed', '#B5363A');
    } finally {
      setIsUploading(false);
    }
  };

  const handleVaultAction = async (
    fileId: string,
    action: 'star' | 'archive' | 'trash' | 'offload' | 'safe'
  ) => {
    try {
      const res = await fetch(`${apiBase}/api/vault/${fileId}/${action}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        await loadVault();
        await onRefreshAll();
      }
    } catch {
      // ignore
    }
  };

  const handlePermanentDelete = async (fileId: string) => {
    try {
      const res = await fetch(`${apiBase}/api/vault/${fileId}/permanent`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Permanent delete failed' }));
        onToast(err.error || 'Permanent delete failed', '#B5363A');
        return;
      }
      setSelectedIds((prev) => prev.filter((id) => id !== fileId));
      setLightboxIdx(null);
      await loadVault();
      await onRefreshAll();
      onToast('Permanently deleted from Vault.', '#C8853A');
    } catch {
      onToast('Network error while deleting file.', '#B5363A');
    }
  };

  const handleEmptyTrash = async () => {
    const trashedItems = filteredFiles.filter((f) => f.trashed);
    const targets =
      selectedIds.length > 0
        ? trashedItems.filter((f) => selectedIds.includes(f.file_id))
        : trashedItems;
    if (targets.length === 0) return;
    let deletedCount = 0;
    for (const item of targets) {
      try {
        const res = await fetch(`${apiBase}/api/vault/${item.file_id}/permanent`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) deletedCount += 1;
      } catch {
        // continue deleting remaining items
      }
    }
    setSelectedIds([]);
    setLightboxIdx(null);
    await loadVault();
    await onRefreshAll();
    onToast(
      `Permanently deleted ${deletedCount} file(s) from Trash.`,
      deletedCount > 0 ? '#C8853A' : '#B5363A'
    );
  };

  const handleCreateShare = async () => {
    if (!shareTarget) return;
    try {
      const res = await fetch(`${apiBase}/api/vault/${shareTarget.file_id}/share`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          expires_in_hours: shareHours,
          burn_after_read: burnAfterRead,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const fullUrl = `${window.location.origin}${data.share_url}`;
        setCreatedShareUrl(fullUrl);
        onToast('Capability share link created.', '#7A9E7E');
      }
    } catch {
      onToast('Failed to create share link', '#B5363A');
    }
  };

  const filteredFiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return files.filter((f) => {
      if (q && !f.filename.toLowerCase().includes(q) && !(f.album || '').toLowerCase().includes(q)) {
        return false;
      }
      if (section === 'trash') return f.trashed;
      if (f.trashed) return false;
      if (section === 'safe') return f.in_locked_safe;
      if (f.in_locked_safe) return false;
      if (section === 'archive') return f.archived;
      if (f.archived) return false;
      if (section === 'favorites') return f.starred;
      if (section === 'encrypted') return f.encrypted_client_side;
      if (section === 'mesh_only') return f.local_offloaded;
      if (section === 'albums') return Boolean(f.album);
      return true;
    });
  }, [files, section, search]);

  // Group chronologically by date label
  const groupedByDate = useMemo(() => {
    const groups: Record<string, VaultFileItem[]> = {};
    for (const f of filteredFiles) {
      const day = f.created_at.split('T')[0] || 'Recent';
      if (!groups[day]) groups[day] = [];
      groups[day].push(f);
    }
    return Object.entries(groups);
  }, [filteredFiles]);

  const memories = useMemo(
    () => files.filter((f) => !f.trashed && !f.in_locked_safe && !f.encrypted_client_side).slice(0, 3),
    [files]
  );

  const offloadedBytes = useMemo(
    () => files.filter((f) => f.local_offloaded && !f.trashed).reduce((a, b) => a + b.original_size, 0),
    [files]
  );

  const activeItem = lightboxIdx !== null ? filteredFiles[lightboxIdx] || null : null;

  useEffect(() => {
    setDecryptedUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setDecryptPass('');
  }, [activeItem?.file_id]);

  const handleDecryptInBrowser = async () => {
    if (!activeItem || !decryptPass) return;
    try {
      const res = await fetch(
        `${apiBase}/api/vault/${activeItem.file_id}/stream?token=${encodeURIComponent(token)}`
      );
      if (!res.ok) return;
      const buf = await res.arrayBuffer();
      const plain = await decryptFileClientSide(buf, decryptPass);
      const blob = new Blob([plain.buffer as ArrayBuffer]);
      const url = URL.createObjectURL(blob);
      setDecryptedUrl(url);
      onToast('Decrypted cleanly in browser memory.', '#7A9E7E');
    } catch {
      onToast('Wrong passphrase or corrupted ciphertext.', '#B5363A');
    }
  };

  const sidebarItems: { id: SidebarSection; label: string; icon: React.ReactNode; count?: number }[] = [
    { id: 'photos', label: 'Photos', icon: <ImageIcon className="w-4 h-4" />, count: files.filter((f) => !f.trashed && !f.archived && !f.in_locked_safe).length },
    { id: 'favorites', label: 'Favorites', icon: <Star className="w-4 h-4" />, count: files.filter((f) => f.starred && !f.trashed).length },
    { id: 'albums', label: 'Albums', icon: <Folder className="w-4 h-4" />, count: files.filter((f) => Boolean(f.album) && !f.trashed).length },
    { id: 'encrypted', label: 'Encrypted', icon: <Shield className="w-4 h-4" />, count: files.filter((f) => f.encrypted_client_side && !f.trashed).length },
    { id: 'mesh_only', label: 'Mesh-Only', icon: <CloudOff className="w-4 h-4" />, count: files.filter((f) => f.local_offloaded && !f.trashed).length },
    { id: 'safe', label: 'Private Safe 🔒', icon: <Lock className="w-4 h-4" />, count: files.filter((f) => f.in_locked_safe && !f.trashed).length },
    { id: 'archive', label: 'Archive', icon: <Archive className="w-4 h-4" />, count: files.filter((f) => f.archived && !f.trashed).length },
    { id: 'trash', label: 'Trash', icon: <Trash2 className="w-4 h-4" />, count: files.filter((f) => f.trashed).length },
  ];

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-6 flex gap-6 min-h-[calc(100vh-64px)]">
      {/* Collapsible Left Sidebar */}
      {sidebarOpen && (
        <aside className="w-56 shrink-0 hidden md:flex flex-col gap-1.5">
          {sidebarItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setSection(item.id);
                if (item.id === 'safe') touchSafe();
              }}
              className={`flex items-center justify-between gap-2 px-4 py-2.5 rounded-full text-xs font-medium transition-all ${
                section === item.id
                  ? 'bg-[#EAF3F9] text-[#4D8FB8] font-semibold border border-[#B8D4E8]'
                  : 'text-[#2D2D2D] hover:bg-[#FAF7F2]'
              }`}
            >
              <span className="flex items-center gap-3">
                {item.icon}
                <span>{item.label}</span>
              </span>
              {typeof item.count === 'number' && item.count > 0 && (
                <span className="text-[10px] font-mono-tech px-1.5 py-0.5 rounded-full bg-[#FFFFFF]/80 border border-[#E8E4DC] text-[#6B6B6B]">
                  {item.count}
                </span>
              )}
            </button>
          ))}
        </aside>
      )}

      {/* Main Timeline Canvas */}
      <div className="flex-1 min-w-0 space-y-6">
        {/* Role-Based Transfer vs Gallery View Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center p-1 rounded-full bg-[#FFFFFF] border border-[#E8E4DC] shadow-sm text-xs font-medium">
            <button
              type="button"
              onClick={() => setVaultViewMode('gallery')}
              className={`px-4 py-1.5 rounded-full flex items-center gap-1.5 transition-all ${
                vaultViewMode === 'gallery'
                  ? 'bg-[#1A1A1A] text-[#FAF7F2] font-semibold'
                  : 'text-[#6B6B6B] hover:text-[#1A1A1A]'
              }`}
            >
              <ImageIcon className="w-3.5 h-3.5" />
              <span>Vault Gallery</span>
            </button>
            <button
              type="button"
              onClick={() => setVaultViewMode('transfer')}
              className={`px-4 py-1.5 rounded-full flex items-center gap-1.5 transition-all ${
                vaultViewMode === 'transfer'
                  ? 'bg-[#4D8FB8] text-white font-semibold'
                  : 'text-[#6B6B6B] hover:text-[#1A1A1A]'
              }`}
            >
              <Send className="w-3.5 h-3.5" />
              <span>
                {userEmail === 'user2@nighthawk.io'
                  ? 'Receiver Inbox'
                  : userEmail === 'user1@nighthawk.io'
                  ? 'Sender (3-Laptop Transfer)'
                  : 'Send & Receive'}
              </span>
            </button>
          </div>
        </div>

        {vaultViewMode === 'transfer' ? (
          <TransferWorkspace
            apiBase={apiBase}
            token={token}
            userEmail={userEmail}
            refreshKey={refreshKey}
            onRefreshAll={onRefreshAll}
            onToast={onToast}
          />
        ) : (
          <>
            {/* Top Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-[#FFFFFF] border border-[#E8E4DC] rounded-2xl p-3.5 shadow-sm">
          <div className="flex items-center gap-2.5 flex-1 min-w-[200px]">
            <button
              type="button"
              onClick={() => setSidebarOpen((o) => !o)}
              className="p-2 rounded-xl bg-[#FAF7F2] border border-[#E8E4DC] hover:border-[#7BAFD4] hidden md:inline-flex"
              title="Toggle Sidebar"
            >
              <Menu className="w-4 h-4 text-[#1A1A1A]" />
            </button>
            <div className="relative flex-1 max-w-sm">
              <Search className="w-4 h-4 text-[#6B6B6B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search photos, files, or albums..."
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-[#FAF7F2] border border-[#E8E4DC] focus:border-[#7BAFD4] outline-none text-xs"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#EAF2EA] border border-[#B4CDB6] text-[11px] font-mono-tech text-[#7A9E7E]">
              <HardDrive className="w-3.5 h-3.5" />
              Freed Local: {formatSize(offloadedBytes)}
            </span>

            {onConnectLocalFolder && (
              <button
                type="button"
                onClick={onConnectLocalFolder}
                className={`px-3.5 py-2 rounded-xl border text-xs font-medium flex items-center gap-1.5 transition-all ${
                  isWatchingFolder
                    ? 'bg-[#EAF2EA] border-[#B4CDB6] text-[#7A9E7E] font-semibold'
                    : 'bg-[#FAF7F2] hover:bg-[#FFFFFF] border-[#D4D0CA] hover:border-[#4D8FB8] text-[#1A1A1A]'
                }`}
              >
                <FolderPlus className="w-3.5 h-3.5 text-[#4D8FB8]" />
                <span>
                  {connectedFolderName
                    ? `Watching: ${connectedFolderName}`
                    : 'Connect Local Folder'}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={isSeeding}
              onClick={handleSeedDemo}
              className="px-3.5 py-2 rounded-xl bg-[#FAF7F2] hover:bg-[#FFFFFF] border border-[#D4D0CA] hover:border-[#7BAFD4] text-xs font-medium text-[#1A1A1A] flex items-center gap-1.5 transition-all disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#C8907A]" />
              <span>{isSeeding ? 'Seeding...' : 'Load Sample Album (6 Photos)'}</span>
            </button>

            <button
              type="button"
              onClick={() => setUploadOpen(true)}
              className="px-4 py-2 rounded-xl bg-[#1A1A1A] hover:bg-[#2D2D2D] text-[#FAF7F2] text-xs font-semibold flex items-center gap-1.5 transition-all"
            >
              <UploadCloud className="w-3.5 h-3.5" />
              <span>+ Upload / Sync</span>
            </button>
          </div>
        </div>

        {/* Private Safe PIN Gate */}
        {section === 'safe' && !safeUnlocked ? (
          <div className="editorial-card rounded-3xl p-8 max-w-md mx-auto text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-[#FBF2E8] border border-[#E8C89A] text-[#C8853A] flex items-center justify-center mx-auto">
              <Lock className="w-6 h-6" />
            </div>
            <h3 className="font-serif-editorial text-2xl text-[#1A1A1A]">
              Private Safe Locked
            </h3>
            <p className="text-xs text-[#6B6B6B]">
              Enter your 4-digit PIN to view locked photos (demo PIN: <strong>1234</strong>). Auto-locks after 120s.
            </p>
            <form onSubmit={handleUnlockSafe} className="flex gap-2 max-w-xs mx-auto">
              <input
                type="password"
                maxLength={8}
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="PIN (1234)"
                className="flex-1 px-3.5 py-2 rounded-xl bg-[#FAF7F2] border border-[#E8E4DC] text-center font-mono-tech text-sm outline-none focus:border-[#4D8FB8]"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-[#1A1A1A] text-white text-xs font-semibold"
              >
                Unlock
              </button>
            </form>
          </div>
        ) : (
          <>
            {/* Memories Carousel (3 Highlight Cards) */}
            {section === 'photos' && memories.length > 0 && (
              <div className="space-y-3">
                <div className="text-xs font-semibold uppercase tracking-wider text-[#6B6B6B] font-mono-tech">
                  Recent Mesh Memories
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  {memories.map((m) => (
                    <div
                      key={m.file_id}
                      onClick={() => {
                        const idx = filteredFiles.findIndex((f) => f.file_id === m.file_id);
                        if (idx >= 0) setLightboxIdx(idx);
                      }}
                      className="relative h-40 rounded-2xl overflow-hidden border border-[#E8E4DC] cursor-pointer group shadow-sm"
                    >
                      <img
                        src={`${apiBase}/api/vault/${m.file_id}/stream?token=${encodeURIComponent(token)}`}
                        alt={m.filename}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/15 to-transparent p-4 flex flex-col justify-end text-white">
                        <div className="text-xs font-semibold truncate">{m.album || 'Mesh Highlight'}</div>
                        <div className="text-[11px] opacity-80 truncate">{m.filename}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Trash Bulk Action Bar */}
            {section === 'trash' && filteredFiles.length > 0 && (
              <div className="bg-[#FAEAEA] border border-[#E8AAAC] rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-[#2D2D2D]">
                  <strong className="text-[#B5363A]">Trash Bin</strong> &middot;{' '}
                  {selectedIds.length > 0
                    ? `${selectedIds.length} selected`
                    : `${filteredFiles.length} item(s) in Trash`}
                </div>
                <button
                  type="button"
                  onClick={handleEmptyTrash}
                  className="px-3.5 py-1.5 rounded-xl bg-[#B5363A] hover:bg-[#992B2E] text-white text-xs font-semibold flex items-center gap-1.5 transition-all"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>
                    {selectedIds.length > 0 ? 'Delete Selected Forever' : 'Empty Trash Forever'}
                  </span>
                </button>
              </div>
            )}

            {/* Chronological Date-Grouped Grid */}
            {groupedByDate.length === 0 ? (
              <div className="editorial-card rounded-3xl p-12 text-center space-y-3">
                <ImageIcon className="w-10 h-10 text-[#6B6B6B]/50 mx-auto" />
                <div className="font-serif-editorial text-2xl text-[#1A1A1A]">
                  No items in {section.replace('_', ' ')}
                </div>
                <p className="text-xs text-[#6B6B6B] max-w-md mx-auto">
                  Click <strong>Load Sample Album (6 Photos)</strong> or <strong>+ Upload / Sync</strong> to encode files into the 12-node RS(8,4) mesh.
                </p>
              </div>
            ) : (
              groupedByDate.map(([day, items]) => (
                <div key={day} className="space-y-3">
                  <div className="text-xs font-mono-tech font-semibold text-[#6B6B6B]">
                    {day} &middot; {items.length} item{items.length > 1 ? 's' : ''}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
                    {items.map((item) => {
                      const isImg = item.mime_type.startsWith('image/') && !item.encrypted_client_side;
                      const isSelected = selectedIds.includes(item.file_id);
                      const globalIdx = filteredFiles.findIndex((f) => f.file_id === item.file_id);

                      return (
                        <div
                          key={item.file_id}
                          className={`group relative rounded-2xl overflow-hidden border bg-[#FFFFFF] transition-all ${
                            isSelected ? 'border-[#4D8FB8] ring-2 ring-[#4D8FB8]/30' : 'border-[#E8E4DC]'
                          }`}
                        >
                          <div
                            onClick={() => {
                              if (section === 'safe') touchSafe();
                              setLightboxIdx(globalIdx);
                            }}
                            className="aspect-square bg-[#FAF7F2] cursor-pointer overflow-hidden relative flex items-center justify-center"
                          >
                            {isImg ? (
                              <img
                                src={`${apiBase}/api/vault/${item.file_id}/stream?token=${encodeURIComponent(token)}`}
                                alt={item.filename}
                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                              />
                            ) : (
                              <div className="p-4 text-center space-y-1.5">
                                {item.encrypted_client_side ? (
                                  <Lock className="w-7 h-7 text-[#7A9E7E] mx-auto" />
                                ) : (
                                  <Folder className="w-7 h-7 text-[#4D8FB8] mx-auto" />
                                )}
                                <div className="text-[11px] font-mono-tech text-[#1A1A1A] truncate max-w-[140px]">
                                  {item.filename}
                                </div>
                              </div>
                            )}

                            {/* Top-left selection checkmark */}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedIds((prev) =>
                                  prev.includes(item.file_id)
                                    ? prev.filter((x) => x !== item.file_id)
                                    : [...prev, item.file_id]
                                );
                              }}
                              className={`absolute top-2 left-2 w-6 h-6 rounded-full border flex items-center justify-center transition-opacity ${
                                isSelected
                                  ? 'bg-[#4D8FB8] border-[#4D8FB8] text-white opacity-100'
                                  : 'bg-black/40 border-white/70 text-white opacity-0 group-hover:opacity-100'
                              }`}
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>

                            {/* Badges */}
                            <div className="absolute top-2 right-2 flex gap-1">
                              {item.encrypted_client_side && (
                                <span className="px-1.5 py-0.5 rounded bg-[#7A9E7E] text-white text-[9px] font-mono-tech">
                                  E2EE
                                </span>
                              )}
                              {item.local_offloaded && (
                                <span className="px-1.5 py-0.5 rounded bg-[#4D8FB8] text-white text-[9px] font-mono-tech">
                                  0B Local
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Card Footer Actions */}
                          <div className="p-2.5 flex items-center justify-between gap-1 text-[11px] border-t border-[#E8E4DC]">
                            <span className="truncate font-medium text-[#1A1A1A] min-w-0">
                              {item.filename}
                            </span>
                            <div className="flex items-center gap-1 shrink-0">
                              {item.trashed ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleVaultAction(item.file_id, 'trash')}
                                    title="Restore from Trash"
                                    className="px-2 py-1 rounded-lg bg-[#EAF2EA] hover:bg-[#DCEAD8] text-[#7A9E7E] text-[10px] font-semibold flex items-center gap-1"
                                  >
                                    <RotateCcw className="w-3 h-3" /> Restore
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handlePermanentDelete(item.file_id)}
                                    title="Delete Forever"
                                    className="px-2 py-1 rounded-lg bg-[#FAEAEA] hover:bg-[#B5363A] text-[#B5363A] hover:text-white text-[10px] font-semibold flex items-center gap-1 transition-colors"
                                  >
                                    <Trash2 className="w-3 h-3" /> Delete
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleVaultAction(item.file_id, 'star')}
                                    title="Favorite"
                                    className={`p-1 rounded hover:bg-[#FAF7F2] ${
                                      item.starred ? 'text-[#C8853A]' : 'text-[#6B6B6B]'
                                    }`}
                                  >
                                    <Star className="w-3.5 h-3.5 fill-current" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setShareTarget(item);
                                      setCreatedShareUrl(null);
                                    }}
                                    title="Share Link"
                                    className="p-1 rounded hover:bg-[#FAF7F2] text-[#4D8FB8]"
                                  >
                                    <Share2 className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleVaultAction(item.file_id, 'offload')}
                                    title="Offload (0 B Local)"
                                    className={`p-1 rounded hover:bg-[#FAF7F2] ${
                                      item.local_offloaded ? 'text-[#4D8FB8]' : 'text-[#6B6B6B]'
                                    }`}
                                  >
                                    <CloudOff className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleVaultAction(item.file_id, 'trash')}
                                    title="Move to Trash"
                                    className="p-1 rounded hover:bg-[#FAEAEA] text-[#B5363A]"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </>
        )}
          </>
        )}
      </div>

      {/* Upload / Sync Modal (with Client-Side E2EE + EXIF Stripper) */}
      {uploadOpen && (
        <div
          className="fixed inset-0 z-50 bg-[#1A1A1A]/40 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setUploadOpen(false)}
        >
          <form
            onSubmit={handleUploadSubmit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-[#FFFFFF] border border-[#E8E4DC] rounded-3xl p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[#E8E4DC] pb-3">
              <h3 className="font-semibold text-base text-[#1A1A1A]">Upload &amp; Sync to Mesh</h3>
              <button
                type="button"
                onClick={() => setUploadOpen(false)}
                className="p-1.5 rounded-xl bg-[#FAF7F2] border border-[#D4D0CA]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <label className="block cursor-pointer border-2 border-dashed border-[#D4D0CA] hover:border-[#4D8FB8] rounded-2xl p-5 text-center bg-[#FAF7F2]">
              <UploadCloud className="w-7 h-7 text-[#4D8FB8] mx-auto mb-1.5" />
              <div className="text-xs font-medium text-[#1A1A1A]">
                {uploadFile ? `${uploadFile.name} (${formatSize(uploadFile.size)})` : 'Choose photo, video, or document'}
              </div>
              <input
                type="file"
                className="hidden"
                onChange={(e) => {
                  setUploadFile(e.target.files?.[0] || null);
                  e.target.value = '';
                }}
              />
            </label>

            <div className="space-y-2.5 text-xs">
              <label className="flex items-center justify-between p-2.5 rounded-xl bg-[#FAF7F2] border border-[#E8E4DC] cursor-pointer">
                <span>Strip GPS &amp; Camera EXIF</span>
                <input
                  type="checkbox"
                  checked={stripExif}
                  onChange={(e) => setStripExif(e.target.checked)}
                  className="accent-[#4D8FB8]"
                />
              </label>

              <label className="flex items-center justify-between p-2.5 rounded-xl bg-[#FAF7F2] border border-[#E8E4DC] cursor-pointer">
                <span>Client-Side E2EE (Browser Key)</span>
                <input
                  type="checkbox"
                  checked={useE2EE}
                  onChange={(e) => setUseE2EE(e.target.checked)}
                  className="accent-[#7A9E7E]"
                />
              </label>

              {useE2EE && (
                <input
                  type="password"
                  required
                  value={e2eePassphrase}
                  onChange={(e) => setE2eePassphrase(e.target.value)}
                  placeholder="Enter AES-256-GCM passphrase..."
                  className="w-full px-3 py-2 rounded-xl bg-[#EAF2EA] border border-[#B4CDB6] text-xs outline-none"
                />
              )}

              <label className="flex items-center justify-between p-2.5 rounded-xl bg-[#FAF7F2] border border-[#E8E4DC] cursor-pointer">
                <span>Move directly to Private Safe (🔒)</span>
                <input
                  type="checkbox"
                  checked={uploadToSafe}
                  onChange={(e) => setUploadToSafe(e.target.checked)}
                  className="accent-[#C8853A]"
                />
              </label>

              <input
                type="text"
                value={uploadAlbum}
                onChange={(e) => setUploadAlbum(e.target.value)}
                placeholder="Optional Album Name (e.g. Travel)"
                className="w-full px-3 py-2 rounded-xl bg-[#FAF7F2] border border-[#E8E4DC] text-xs outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={isUploading || !uploadFile}
              className="w-full py-2.5 rounded-xl bg-[#1A1A1A] text-white text-xs font-semibold disabled:opacity-45"
            >
              {isUploading ? 'Encoding RS(8,4)...' : 'Submit & Shard to 12 Nodes'}
            </button>
          </form>
        </div>
      )}

      {/* Share Link Modal */}
      {shareTarget && (
        <div
          className="fixed inset-0 z-50 bg-[#1A1A1A]/40 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setShareTarget(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-[#FFFFFF] border border-[#E8E4DC] rounded-3xl p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[#E8E4DC] pb-3">
              <h3 className="font-semibold text-base text-[#1A1A1A]">Capability Share Link</h3>
              <button
                type="button"
                onClick={() => setShareTarget(null)}
                className="p-1.5 rounded-xl bg-[#FAF7F2] border border-[#D4D0CA]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs text-[#6B6B6B] truncate">File: {shareTarget.filename}</div>
            <div className="space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span>Expires After (hours)</span>
                <select
                  value={shareHours}
                  onChange={(e) => setShareHours(Number(e.target.value))}
                  className="px-2.5 py-1.5 rounded-lg bg-[#FAF7F2] border border-[#E8E4DC]"
                >
                  <option value={1}>1 Hour</option>
                  <option value={24}>24 Hours</option>
                  <option value={168}>7 Days</option>
                </select>
              </div>
              <label className="flex items-center justify-between p-2.5 rounded-xl bg-[#FAEAEA] border border-[#E8AAAC] text-[#B5363A] cursor-pointer">
                <span className="font-semibold">Burn-After-Read (1 view max)</span>
                <input
                  type="checkbox"
                  checked={burnAfterRead}
                  onChange={(e) => setBurnAfterRead(e.target.checked)}
                />
              </label>
            </div>

            {createdShareUrl ? (
              <div className="bg-[#EAF2EA] border border-[#B4CDB6] rounded-xl p-3 space-y-2 text-xs">
                <div className="font-mono-tech break-all text-[#1A1A1A]">{createdShareUrl}</div>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(createdShareUrl);
                    onToast('Copied share link!', '#7A9E7E');
                  }}
                  className="px-3 py-1.5 rounded-lg bg-[#1A1A1A] text-white text-[11px] font-semibold"
                >
                  Copy URL
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleCreateShare}
                className="w-full py-2.5 rounded-xl bg-[#1A1A1A] text-white text-xs font-semibold"
              >
                Generate Capability Link
              </button>
            )}
          </div>
        </div>
      )}

      {/* Full-Screen Lightbox Viewer */}
      {activeItem && (
        <div
          className="fixed inset-0 z-50 bg-[#111318]/95 backdrop-blur-md flex"
          onClick={() => setLightboxIdx(null)}
        >
          <div
            className="flex-1 flex flex-col justify-between p-4 sm:p-6 min-w-0"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Top Bar */}
            <div className="flex items-center justify-between gap-3 text-white">
              <div className="min-w-0">
                <div className="font-semibold text-sm truncate">{activeItem.filename}</div>
                <div className="text-[11px] font-mono-tech text-white/60">
                  {formatSize(activeItem.original_size)} &middot; {activeItem.exif_stripped ? 'EXIF Stripped' : 'Raw'} &middot; {activeItem.encrypted_client_side ? 'Client E2EE' : 'RS(8,4)'}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleVaultAction(activeItem.file_id, 'safe')}
                  className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs flex items-center gap-1"
                >
                  <Lock className="w-3.5 h-3.5" /> {activeItem.in_locked_safe ? 'Un-safe' : 'Lock Safe'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShareTarget(activeItem);
                    setCreatedShareUrl(null);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs flex items-center gap-1"
                >
                  <Share2 className="w-3.5 h-3.5" /> Share
                </button>
                <a
                  href={
                    decryptedUrl ||
                    `${apiBase}/api/vault/${activeItem.file_id}/stream?token=${encodeURIComponent(token)}`
                  }
                  download={activeItem.filename.replace(/\.enc$/, '')}
                  className="px-3 py-1.5 rounded-xl bg-[#7A9E7E] hover:bg-[#6A8E6E] text-xs font-semibold flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" /> Download Restored
                </a>
                {activeItem.trashed && (
                  <button
                    type="button"
                    onClick={() => handlePermanentDelete(activeItem.file_id)}
                    className="px-3 py-1.5 rounded-xl bg-[#B5363A] text-xs font-semibold"
                  >
                    Delete Forever
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowInfoDrawer((s) => !s)}
                  className="p-2 rounded-xl bg-white/10 hover:bg-white/20"
                  title="Info & 12-Node Shard Map"
                >
                  <Info className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxIdx(null)}
                  className="p-2 rounded-xl bg-white/10 hover:bg-white/20"
                >
                  <X className="w-4 h-4" />
                </button>
                <MerkleProofVisualizer
                  nodes={snapshot.nodes}
                  merkleRoot={activeItem.merkle_root}
                />
                <a
                  href={`${apiBase}/api/vault/${activeItem.file_id}/certificate`}
                  target="_blank"
                  rel="noreferrer"
                  className="block w-full text-center py-2 rounded-xl bg-[#FAF7F2] hover:bg-[#F5F0E8] border border-[#D4D0CA] text-[11px] font-sans font-semibold text-[#1A1A1A]"
                >
                  Download Audit Receipt (JSON)
                </a>
              </div>
            </div>

            {/* Center Media + Left/Right Nav */}
            <div className="relative flex-1 flex items-center justify-center my-4 min-h-0">
              {lightboxIdx !== null && lightboxIdx > 0 && (
                <button
                  type="button"
                  onClick={() => setLightboxIdx((i) => (i !== null && i > 0 ? i - 1 : i))}
                  className="absolute left-2 p-2.5 rounded-full bg-white/15 hover:bg-white/25 text-white"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
              )}

              {activeItem.encrypted_client_side && !decryptedUrl ? (
                <div className="bg-white/10 border border-white/15 rounded-2xl p-6 max-w-sm w-full text-center space-y-3 text-white">
                  <Lock className="w-8 h-8 text-[#7A9E7E] mx-auto" />
                  <div className="text-sm font-semibold">Client-Side Encrypted Object</div>
                  <p className="text-xs text-white/65">
                    Enter your passphrase to decrypt AES-256-GCM bytes in browser memory.
                  </p>
                  <div className="flex gap-2">
                    <input
                      type="password"
                      value={decryptPass}
                      onChange={(e) => setDecryptPass(e.target.value)}
                      placeholder="Passphrase..."
                      className="flex-1 px-3 py-2 rounded-xl bg-black/40 border border-white/20 text-xs outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleDecryptInBrowser}
                      className="px-4 py-2 rounded-xl bg-[#7A9E7E] text-xs font-semibold"
                    >
                      Decrypt
                    </button>
                  </div>
                </div>
              ) : (
                <img
                  src={
                    decryptedUrl ||
                    `${apiBase}/api/vault/${activeItem.file_id}/stream?token=${encodeURIComponent(token)}`
                  }
                  alt={activeItem.filename}
                  className="max-h-full max-w-full object-contain rounded-xl shadow-2xl"
                />
              )}

              {lightboxIdx !== null && lightboxIdx < filteredFiles.length - 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setLightboxIdx((i) =>
                      i !== null && i < filteredFiles.length - 1 ? i + 1 : i
                    )
                  }
                  className="absolute right-2 p-2.5 rounded-full bg-white/15 hover:bg-white/25 text-white"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              )}
            </div>
          </div>

          {/* Toggleable Info & Live 12-Node Shard Map Drawer */}
          {showInfoDrawer && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-96 max-w-full bg-[#FFFFFF] text-[#1A1A1A] p-5 overflow-y-auto border-l border-[#E8E4DC] space-y-4"
            >
              <div className="flex items-center justify-between border-b border-[#E8E4DC] pb-2.5">
                <span className="font-semibold text-sm flex items-center gap-1.5">
                  <Shield className="w-4 h-4 text-[#4D8FB8]" /> Shard &amp; Crypto Info
                </span>
                <button type="button" onClick={() => setShowInfoDrawer(false)}>
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="space-y-2 text-[11px] font-mono-tech">
                <div>
                  <span className="text-[#6B6B6B] block text-[10px]">BLAKE3 DIGEST</span>
                  <div className="break-all bg-[#FAF7F2] p-2 rounded border border-[#E8E4DC]">
                    {activeItem.original_blake3}
                  </div>
                </div>
                <div>
                  <span className="text-[#6B6B6B] block text-[10px]">MERKLE ROOT</span>
                  <div className="break-all bg-[#FAF7F2] p-2 rounded border border-[#E8E4DC]">
                    {activeItem.merkle_root}
                  </div>
                </div>
                <div>
                  <span className="text-[#6B6B6B] block text-[10px] mb-1">
                    LIVE 12-NODE SHARD MAP
                  </span>
                  <div className="grid grid-cols-4 gap-1.5">
                    {snapshot.nodes.map((n, idx) => (
                      <div
                        key={n.node_id}
                        className="p-1.5 rounded border text-center text-[10px]"
                        style={{
                          backgroundColor: n.status === 'Online' ? '#EAF2EA' : '#FAEAEA',
                          borderColor: n.status === 'Online' ? '#B4CDB6' : '#E8AAAC',
                          color: n.status === 'Online' ? '#7A9E7E' : '#B5363A',
                        }}
                      >
                        {idx < 8 ? `D${idx}` : `P${idx - 8}`}
                      </div>
                    ))}
                  </div>
                </div>
                <MerkleProofVisualizer
                  nodes={snapshot.nodes}
                  merkleRoot={activeItem.merkle_root}
                />
                <a
                  href={`${apiBase}/api/vault/${activeItem.file_id}/certificate`}
                  target="_blank"
                  rel="noreferrer"
                  className="block w-full text-center py-2 rounded-xl bg-[#FAF7F2] hover:bg-[#F5F0E8] border border-[#D4D0CA] text-[11px] font-sans font-semibold text-[#1A1A1A]"
                >
                  Download Audit Receipt (JSON)
                </a>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
