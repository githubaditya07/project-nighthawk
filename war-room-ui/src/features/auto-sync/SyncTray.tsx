import React, { useState } from 'react';
import {
  FolderSync,
  ChevronUp,
  ChevronDown,
  CheckCircle2,
  RefreshCw,
  FolderPlus,
  Unplug,
  ShieldCheck,
} from 'lucide-react';

interface SyncTrayProps {
  folderName: string | null;
  isWatching: boolean;
  isSyncing: boolean;
  syncProgress: number | null;
  syncLabel: string | null;
  simProgress: number | null;
  simLabel: string | null;
  syncedCount: number;
  totalFiles: number;
  lastScanAt: string | null;
  stripExif: boolean;
  onToggleStripExif: (val: boolean) => void;
  onConnectFolder: () => void;
  onSyncNow: () => void;
  onDisconnectFolder: () => void;
  fallbackInputRef: React.RefObject<HTMLInputElement>;
  onFallbackFiles: (files: FileList | null) => void;
}

export const SyncTray: React.FC<SyncTrayProps> = ({
  folderName,
  isWatching,
  isSyncing,
  syncProgress,
  syncLabel,
  simProgress,
  simLabel,
  syncedCount,
  totalFiles,
  lastScanAt,
  stripExif,
  onToggleStripExif,
  onConnectFolder,
  onSyncNow,
  onDisconnectFolder,
  fallbackInputRef,
  onFallbackFiles,
}) => {
  const [expanded, setExpanded] = useState(true);

  const activeProgress = syncProgress !== null ? syncProgress : simProgress;
  const activeLabel = syncLabel || simLabel;

  return (
    <div className="fixed bottom-4 right-4 z-40 w-84 max-w-[calc(100vw-2rem)] bg-[#FFFFFF]/95 backdrop-blur-md border border-[#E8E4DC] rounded-2xl shadow-lg overflow-hidden">
      {/* Hidden webkitdirectory fallback input */}
      <input
        ref={fallbackInputRef}
        type="file"
        multiple
        // @ts-expect-error webkitdirectory is supported in Chromium/Firefox/Safari
        webkitdirectory=""
        directory=""
        className="hidden"
        onChange={(e) => onFallbackFiles(e.target.files)}
      />

      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        className="w-full px-4 py-2.5 flex items-center justify-between text-xs hover:bg-[#FAF7F2] transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          {isSyncing ? (
            <RefreshCw className="w-3.5 h-3.5 text-[#4D8FB8] animate-spin shrink-0" />
          ) : isWatching ? (
            <span className="relative flex h-2.5 w-2.5 shrink-0">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#7A9E7E] opacity-75" />
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[#7A9E7E]" />
            </span>
          ) : (
            <FolderSync className="w-3.5 h-3.5 text-[#7A9E7E] shrink-0" />
          )}
          <span className="font-mono-tech font-semibold text-[#1A1A1A] truncate">
            {isSyncing
              ? activeLabel || 'Syncing RS(8,4)...'
              : folderName
              ? `Connected: ${folderName}`
              : 'Auto-Sync ./sync_folder Active'}
          </span>
        </div>
        {expanded ? (
          <ChevronDown className="w-4 h-4 text-[#6B6B6B] shrink-0" />
        ) : (
          <ChevronUp className="w-4 h-4 text-[#6B6B6B] shrink-0" />
        )}
      </button>

      {expanded && (
        <div className="px-4 pb-3.5 pt-2 border-t border-[#E8E4DC] space-y-2.5 text-[11px] font-mono-tech bg-[#FAF7F2]">
          {isWatching && (
            <div className="flex items-center justify-between text-[10px] px-2 py-1 rounded-lg bg-[#EAF2EA] border border-[#B4CDB6] text-[#7A9E7E] font-semibold">
              <span>WATCHING LIVE &bull; 2s SCAN</span>
              <span>{lastScanAt ? `Scanned ${lastScanAt}` : 'Live'}</span>
            </div>
          )}

          <div className="flex items-center justify-between text-[#6B6B6B]">
            <span>Auto-Backed-Up Files</span>
            <span className="text-[#1A1A1A] font-semibold">{syncedCount}</span>
          </div>
          <div className="flex items-center justify-between text-[#6B6B6B]">
            <span>Total Vault Objects</span>
            <span className="text-[#1A1A1A] font-semibold">{totalFiles}</span>
          </div>

          <label className="flex items-center justify-between text-[10px] text-[#2D2D2D] cursor-pointer pt-0.5">
            <span className="flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 text-[#7A9E7E]" />
              Strip GPS &amp; Camera EXIF
            </span>
            <input
              type="checkbox"
              checked={stripExif}
              onChange={(e) => onToggleStripExif(e.target.checked)}
              className="accent-[#7A9E7E] cursor-pointer"
            />
          </label>

          {activeProgress !== null && (
            <div className="space-y-1">
              <div className="flex justify-between text-[10px]">
                <span className="text-[#4D8FB8] truncate">{activeLabel || 'Transfer'}</span>
                <span className="text-[#7A9E7E] font-semibold">
                  {Math.min(100, Math.max(0, Math.round(activeProgress)))}%
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-[#E8E4DC] overflow-hidden">
                <div
                  className="h-full bg-[#7A9E7E] transition-all duration-300"
                  style={{ width: `${Math.min(100, Math.max(0, activeProgress))}%` }}
                />
              </div>
            </div>
          )}

          <div className="flex items-center gap-1.5 pt-1">
            {!folderName ? (
              <button
                type="button"
                onClick={onConnectFolder}
                className="w-full py-1.5 px-2.5 rounded-xl bg-[#4D8FB8] hover:bg-[#3F7CA3] text-white font-sans text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-all"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                <span>Connect Local Folder</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={isSyncing}
                  onClick={onSyncNow}
                  className="flex-1 py-1.5 px-2.5 rounded-xl bg-[#4D8FB8] hover:bg-[#3F7CA3] text-white font-sans text-[11px] font-semibold flex items-center justify-center gap-1 transition-all disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
                  <span>Sync Now</span>
                </button>
                <button
                  type="button"
                  onClick={onDisconnectFolder}
                  title="Disconnect Folder"
                  className="py-1.5 px-2.5 rounded-xl bg-[#FFFFFF] hover:bg-[#FAEAEA] border border-[#D4D0CA] hover:border-[#E8AAAC] text-[#6B6B6B] hover:text-[#B5363A] font-sans text-[11px] font-medium flex items-center gap-1 transition-all"
                >
                  <Unplug className="w-3 h-3" />
                  <span>Disconnect</span>
                </button>
              </>
            )}
          </div>

          <div className="flex items-center gap-1.5 text-[10px] text-[#7A9E7E]">
            <CheckCircle2 className="w-3 h-3" />
            <span>12-Node RS(8,4) + Blake3 + OS Watcher Ready</span>
          </div>
        </div>
      )}
    </div>
  );
};
