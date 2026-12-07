import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Download,
  Layers,
  Skull,
  Sparkles,
  FileCode2,
  ImagePlus,
  Lock,
  FileCheck2,
  Cpu,
} from 'lucide-react';
import { NodeInfo, VaultFileItem } from '../types';

interface LostByteRange {
  shard_id: number;
  node_id: number;
  start_byte: number;
  end_byte: number;
  reason: string;
}

interface FileStagesResponse {
  filename: string;
  is_text: boolean;
  original_size: number;
  original_blake3: string;
  original_text_preview: string;
  original_hex_preview: string;
  valid_shards: number;
  surviving_data_shards: number;
  surviving_parity_shards: number;
  offline_shards: number;
  corrupted_shards: number;
  total_invalid_shards: number;
  raw_data_loss_pct: number;
  mesh_redundancy_loss_pct: number;
  is_recoverable: boolean;
  status_banner: string;
  missing_bytes: number;
  missing_pct: number;
  degraded_blake3: string;
  degraded_hash_matched: boolean;
  degraded_text_preview: string;
  degraded_hex_preview: string;
  lost_byte_ranges: LostByteRange[];
  reconstructed_available: boolean;
  reconstructed_size: number | null;
  reconstructed_blake3: string | null;
  reconstructed_text_preview: string | null;
  reconstructed_hex_preview: string | null;
  matched: boolean;
}

export interface IntegrityMonitorProps {
  hasManifest?: boolean;
  isMiddleman?: boolean;
  isDegraded?: boolean;
  nodes?: NodeInfo[];
  vaultFiles?: VaultFileItem[];
  activeFileId?: string | null;
  token?: string | null;
  originalHash: string | null;
  reconstructedHash: string | null;
  matched: boolean | null;
  canDownload?: boolean;
  filename?: string | null;
  fileSize?: number;
  apiBase?: string;
  refreshKey?: number;
  isProcessing?: boolean;
  reconstructionMs: number;
  healingMs: number;
  rejectedShardAlert: string | null;
  simProgress?: number | null;
  simLabel?: string | null;
  onSelectVaultFile?: (fileId: string) => void;
  onSeedDemo?: () => void;
  onSimulateDeadNodes?: (count: number) => void;
  onSimulateCorrupt?: () => void;
  onReconstruct?: () => void;
  onSelfHeal?: () => void;
  onReset?: () => void;
  onDownload?: () => void;
  onDownloadDegraded?: () => void;
}

const isImageFilename = (name?: string | null) => {
  const lower = (name || '').toLowerCase();
  return (
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.gif') ||
    lower.endsWith('.webp') ||
    lower.endsWith('.bmp') ||
    lower.endsWith('.svg')
  );
};

const formatBytes = (bytes: number) => {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

export const IntegrityMonitor: React.FC<IntegrityMonitorProps> = ({
  hasManifest = false,
  isMiddleman = false,
  nodes = [],
  vaultFiles = [],
  activeFileId = null,
  token = null,
  originalHash,
  reconstructedHash,
  matched,
  filename = null,
  fileSize = 0,
  apiBase = '',
  refreshKey = 0,
  isProcessing = false,
  rejectedShardAlert,
  simProgress = null,
  simLabel = null,
  onSelectVaultFile,
  onSeedDemo,
  onSimulateDeadNodes,
  onSimulateCorrupt,
  onReconstruct,
  onSelfHeal,
  onReset,
  onDownload,
  onDownloadDegraded,
}) => {
  const [stages, setStages] = useState<FileStagesResponse | null>(null);
  const [cacheBust, setCacheBust] = useState<number>(() => Date.now());

  useEffect(() => {
    setCacheBust(Date.now());
  }, [refreshKey, activeFileId, nodes]);

  useEffect(() => {
    let active = true;
    if (!hasManifest && !originalHash) {
      setStages(null);
      return;
    }

    const fetchStages = async () => {
      try {
        const res = await fetch(`${apiBase}/api/file/stages`);
        if (!res.ok || !active) return;
        const data: FileStagesResponse = await res.json();
        if (active) setStages(data);
      } catch {
        // ignore transient network errors
      }
    };

    fetchStages();
    return () => {
      active = false;
    };
  }, [hasManifest, originalHash, reconstructedHash, matched, refreshKey, apiBase]);

  // Resolve target file cleanly: manifest OR fallback to most recent vault file
  const activeVaultFile =
    vaultFiles.find((f) => f.file_id === activeFileId) || vaultFiles[0] || null;
  const resolvedFileId = activeFileId || activeVaultFile?.file_id || null;
  const resolvedName = filename || activeVaultFile?.filename || stages?.filename || null;
  const resolvedSize = fileSize || activeVaultFile?.original_size || stages?.original_size || 0;
  const resolvedHash =
    originalHash || activeVaultFile?.original_blake3 || stages?.original_blake3 || null;

  const offlineCount = nodes.filter((n) => n.status === 'Offline').length;
  const corruptCount = nodes.filter((n) => n.status === 'Degraded').length;
  const validShards = Math.max(0, 12 - offlineCount - corruptCount);
  const isHealthy = validShards === 12;
  const isRecoverable = validShards >= 8;
  const isImage = isImageFilename(resolvedName);
  const isEncrypted = Boolean(activeVaultFile?.encrypted_client_side);
  const isProtectedForMiddleman =
    isMiddleman && (isEncrypted || Boolean(activeVaultFile?.in_locked_safe));

  const tokenQuery = token ? `token=${encodeURIComponent(token)}` : '';
  const streamUrl = resolvedFileId
    ? `${apiBase}/api/vault/${resolvedFileId}/stream?${tokenQuery}&t=${cacheBust}`
    : null;
  const damagedPreviewUrl = resolvedFileId
    ? `${apiBase}/api/vault/${resolvedFileId}/damaged-preview?${tokenQuery}&t=${cacheBust}`
    : null;
  const certUrl = resolvedFileId
    ? `${apiBase}/api/vault/${resolvedFileId}/certificate`
    : null;

  return (
    <div className="space-y-4">
      {/* Header + Target File Selector Dropdown */}
      <div className="bg-[#FAF8F5] border border-[#E8E4DC] rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#4D8FB8]" />
            <span className="font-semibold text-sm text-[#1A1A1A]">
              3-Stage RS(8,4) Visual Data X-Ray
            </span>
          </div>

          <div className="flex items-center gap-2">
            {vaultFiles.length > 0 && onSelectVaultFile && (
              <select
                value={resolvedFileId || ''}
                onChange={(e) => onSelectVaultFile(e.target.value)}
                disabled={isProcessing}
                className="text-xs font-mono-tech bg-[#FFFFFF] border border-[#D4D0CA] rounded-xl px-2.5 py-1.5 text-[#1A1A1A] max-w-[200px] truncate focus:outline-none focus:border-[#4D8FB8]"
              >
                {vaultFiles.map((f) => (
                  <option key={f.file_id} value={f.file_id}>
                    {f.filename} ({formatBytes(f.original_size)})
                  </option>
                ))}
              </select>
            )}

            {certUrl && resolvedFileId && (
              <a
                href={certUrl}
                target="_blank"
                rel="noreferrer"
                className="px-2.5 py-1.5 rounded-xl bg-[#FFFFFF] hover:bg-[#F5F0E8] border border-[#D4D0CA] text-[11px] font-medium text-[#1A1A1A] flex items-center gap-1"
                title="Download Cryptographic Integrity Certificate JSON"
              >
                <FileCheck2 className="w-3.5 h-3.5 text-[#7A9E7E]" />
                <span>Audit Receipt</span>
              </a>
            )}
          </div>
        </div>

        {/* Interactive Node-Loss Simulator Bar */}
        <div className="bg-[#FFFFFF] border border-[#E8E4DC] rounded-xl p-2.5 space-y-2">
          <div className="flex items-center justify-between text-[10px] font-mono-tech uppercase tracking-wider text-[#6B6B6B]">
            <span>Interactive Node-Loss Simulator</span>
            <span
              className="font-semibold"
              style={{
                color: isHealthy ? '#7A9E7E' : isRecoverable ? '#C8853A' : '#B5363A',
              }}
            >
              {validShards}/12 Shards Online ({offlineCount} Dead &bull; {corruptCount} Bit-Rot)
            </span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={isProcessing || !resolvedFileId}
              onClick={() => onSimulateDeadNodes?.(2)}
              className="px-2.5 py-1.5 rounded-lg bg-[#FAF7F2] hover:bg-[#F5E4CF] border border-[#E8C89A] text-[#C8853A] text-[11px] font-medium flex items-center gap-1 disabled:opacity-45"
            >
              <Skull className="w-3 h-3" /> Simulate 2 Dead Nodes
            </button>
            <button
              type="button"
              disabled={isProcessing || !resolvedFileId}
              onClick={() => onSimulateDeadNodes?.(4)}
              className="px-2.5 py-1.5 rounded-lg bg-[#FBF2E8] hover:bg-[#F5E4CF] border border-[#E8C89A] text-[#B86A20] text-[11px] font-semibold flex items-center gap-1 disabled:opacity-45"
            >
              <Skull className="w-3 h-3" /> Simulate 4 Dead (Max Limit)
            </button>
            <button
              type="button"
              disabled={isProcessing || !resolvedFileId}
              onClick={() => onSimulateCorrupt?.()}
              className="px-2.5 py-1.5 rounded-lg bg-[#FAEAEA] hover:bg-[#F5D8D8] border border-[#E8AAAC] text-[#B5363A] text-[11px] font-medium flex items-center gap-1 disabled:opacity-45"
            >
              <ShieldAlert className="w-3 h-3" /> Simulate Disk Bit-Rot
            </button>
            <button
              type="button"
              disabled={isProcessing || !resolvedFileId}
              onClick={() => onSimulateDeadNodes?.(5)}
              className="px-2.5 py-1.5 rounded-lg bg-[#FAEAEA] hover:bg-[#F5D8D8] border border-[#B5363A]/50 text-[#B5363A] text-[11px] font-semibold flex items-center gap-1 disabled:opacity-45"
            >
              <Lock className="w-3 h-3" /> Simulate 5 Dead (Lockout)
            </button>
            <button
              type="button"
              disabled={isProcessing || !resolvedFileId || !isRecoverable}
              onClick={() => onReconstruct?.()}
              className="px-2.5 py-1.5 rounded-lg bg-[#4D8FB8] hover:bg-[#3F7CA3] text-white text-[11px] font-semibold flex items-center gap-1 disabled:opacity-45"
            >
              <Cpu className="w-3 h-3" /> Reconstruct RS(8,4)
            </button>
            <button
              type="button"
              disabled={isProcessing || !resolvedFileId || !isRecoverable}
              onClick={() => onSelfHeal?.()}
              className="px-2.5 py-1.5 rounded-lg bg-[#EAF2EA] hover:bg-[#DCEAD8] border border-[#B4CDB6] text-[#7A9E7E] text-[11px] font-semibold flex items-center gap-1 disabled:opacity-45"
            >
              <Sparkles className="w-3 h-3" /> RS(8,4) Self-Heal All
            </button>
            <button
              type="button"
              disabled={isProcessing}
              onClick={() => onReset?.()}
              className="px-2.5 py-1.5 rounded-lg bg-[#FAF7F2] hover:bg-[#FFFFFF] border border-[#D4D0CA] text-[#1A1A1A] text-[11px] font-medium flex items-center gap-1 disabled:opacity-45"
            >
              <RefreshCw className="w-3 h-3" /> Reset
            </button>
          </div>
        </div>

        {/* Clamped Operation Progress Bar */}
        {simProgress !== null && (
          <div className="bg-[#FFFFFF] border border-[#E8E4DC] rounded-xl p-2.5 space-y-1">
            <div className="flex items-center justify-between text-[11px] font-mono-tech">
              <span className="text-[#4D8FB8] font-medium">
                {simLabel || 'Mesh Operation Progress'}
              </span>
              <span
                className="font-semibold"
                style={{ color: simProgress >= 100 ? '#7A9E7E' : '#4D8FB8' }}
              >
                {Math.min(100, Math.max(0, Math.round(simProgress)))}%
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-[#E8E4DC] overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${Math.min(100, Math.max(0, simProgress))}%`,
                  backgroundColor: simProgress >= 100 ? '#7A9E7E' : '#4D8FB8',
                }}
              />
            </div>
          </div>
        )}

        {rejectedShardAlert && (
          <div className="bg-[#FAEAEA] border border-[#E8AAAC] rounded-xl p-2.5 flex items-start gap-2 text-xs text-[#B5363A]">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="font-mono-tech text-[11px] break-all">{rejectedShardAlert}</div>
          </div>
        )}
      </div>

      {/* Empty Vault Prompt (Never blank!) */}
      {!resolvedFileId ? (
        <div className="bg-[#FAF8F5] border border-dashed border-[#D4D0CA] rounded-2xl p-8 text-center space-y-3">
          <ImagePlus className="w-8 h-8 text-[#4D8FB8] mx-auto" />
          <div className="space-y-1">
            <div className="text-sm font-semibold text-[#1A1A1A]">
              No Vault File Loaded Yet
            </div>
            <p className="text-xs text-[#6B6B6B]">
              Load a sample 6-photo album or upload a photo in Vault to inspect live RS(8,4) 3-Stage X-Ray recovery.
            </p>
          </div>
          {onSeedDemo && (
            <button
              type="button"
              onClick={onSeedDemo}
              disabled={isProcessing}
              className="px-4 py-2 rounded-xl bg-[#4D8FB8] hover:bg-[#3F7CA3] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-all"
            >
              <ImagePlus className="w-4 h-4" /> Load Sample Photo Album
            </button>
          )}
        </div>
      ) : (
        /* 3 Crisp Vertical Comparison Cards */
        <div className="space-y-3">
          {/* STAGE 1 — ORIGINAL INPUT (12/12 SHARDS) */}
          <div className="bg-[#FFFFFF] border border-[#B4CDB6] rounded-2xl p-4 space-y-3 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8E4DC] pb-2">
              <div className="flex items-center gap-2">
                <span className="w-5 h-5 rounded-full bg-[#EAF2EA] text-[#7A9E7E] text-[11px] font-bold flex items-center justify-center">
                  1
                </span>
                <span className="text-xs font-semibold text-[#1A1A1A]">
                  Stage 1 &mdash; Original Input ({resolvedName})
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[#F5F0E8] border border-[#E8E4DC] text-[#6B6B6B]">
                  {formatBytes(resolvedSize)} &bull; 1.50x RS(8,4)
                </span>
                <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[#EAF2EA] border border-[#B4CDB6] text-[#7A9E7E] font-semibold">
                  12/12 Encoded
                </span>
              </div>
            </div>

            {isProtectedForMiddleman ? (
              <div className="rounded-xl bg-[#1A1A1A] text-[#FAF7F2] p-4 space-y-1.5 border border-[#E8E4DC]">
                <div className="text-xs font-semibold flex items-center gap-1.5 text-[#7BAFD4]">
                  <Lock className="w-4 h-4" />
                  <span>Zero-Trust Protected Payload (Middleman View Blocked)</span>
                </div>
                <p className="text-[11px] text-white/75 leading-relaxed">
                  This payload is client-side encrypted / protected. As Middleman Mesh, you can route, kill, corrupt, and self-heal its 12 shards, but you cannot view the plaintext image or text.
                </p>
              </div>
            ) : isImage && !isEncrypted && streamUrl ? (
              <div className="rounded-xl overflow-hidden border border-[#E8E4DC] bg-[#FAF8F5] flex items-center justify-center">
                <img
                  src={streamUrl}
                  alt={`Original ${resolvedName}`}
                  className="w-full max-h-44 object-contain"
                />
              </div>
            ) : (
              <pre className="max-h-32 overflow-auto rounded-xl bg-[#FAF8F5] border border-[#E8E4DC] p-2.5 text-[11px] font-mono-tech text-[#1A1A1A] whitespace-pre-wrap break-all">
                {stages?.original_text_preview ||
                  stages?.original_hex_preview ||
                  (isEncrypted
                    ? 'Client-Side AES-256-GCM Encrypted Ciphertext (Zero-Knowledge Sharded)'
                    : `${resolvedName} (${formatBytes(resolvedSize)}) encoded into 12 RS(8,4) shards.`)}
              </pre>
            )}

            <div className="flex items-center justify-between text-[10px] font-mono-tech text-[#6B6B6B]">
              <span className="truncate" title={resolvedHash || ''}>
                original_blake3:{' '}
                <strong className="text-[#7A9E7E]">
                  {resolvedHash ? `${resolvedHash.slice(0, 28)}…` : 'Computed'}
                </strong>
              </span>
              <span className="shrink-0">D0–D7 + P0–P3</span>
            </div>
          </div>

          {/* STAGE 2 — WITHOUT REED-SOLOMON (RAW DISK READ AFTER NODE LOSS) */}
          <div
            className="bg-[#FFFFFF] rounded-2xl p-4 space-y-3 shadow-sm border"
            style={{ borderColor: isHealthy ? '#E8E4DC' : '#E8AAAC' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8E4DC] pb-2">
              <div className="flex items-center gap-2">
                <span
                  className="w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center"
                  style={{
                    backgroundColor: isHealthy ? '#F5F0E8' : '#FAEAEA',
                    color: isHealthy ? '#6B6B6B' : '#B5363A',
                  }}
                >
                  2
                </span>
                <span className="text-xs font-semibold text-[#1A1A1A]">
                  Stage 2 &mdash; Without Reed-Solomon (Raw Disk Read)
                </span>
              </div>

              {isHealthy ? (
                <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[#EAF2EA] border border-[#B4CDB6] text-[#7A9E7E] font-semibold">
                  0 Offline &bull; 0 Bit-Rot
                </span>
              ) : (
                <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[#FAEAEA] border border-[#E8AAAC] text-[#B5363A] font-semibold animate-pulse">
                  BLAKE3 MISMATCH &mdash; {offlineCount} Offline &bull; {corruptCount} Bit-Rotted
                </span>
              )}
            </div>

            {/* Visual D0..D7 Data Shard Status Bar */}
            <div className="grid grid-cols-8 gap-1">
              {Array.from({ length: 8 }).map((_, idx) => {
                const n = nodes[idx];
                const st = n?.status || 'Online';
                const cls =
                  st === 'Offline'
                    ? 'bg-[#1A1A1A] text-[#E8AAAC] border-[#B5363A]'
                    : st === 'Degraded'
                    ? 'bg-[#FAEAEA] text-[#B5363A] border-[#E8AAAC]'
                    : 'bg-[#EAF2EA] text-[#7A9E7E] border-[#B4CDB6]';
                return (
                  <div
                    key={idx}
                    className={`border rounded-md py-1 text-center text-[10px] font-mono-tech font-semibold ${cls}`}
                    title={`Data Shard D${idx}: ${st}`}
                  >
                    D{idx}
                  </div>
                );
              })}
            </div>

            {isHealthy ? (
              <div className="rounded-xl bg-[#FAF8F5] border border-dashed border-[#D4D0CA] p-4 text-center text-xs text-[#6B6B6B]">
                All 12 shards healthy &mdash; click{' '}
                <strong className="text-[#B86A20]">Simulate 4 Dead (Max Limit)</strong> or{' '}
                <strong className="text-[#B5363A]">Simulate Disk Bit-Rot</strong> above to see raw
                data loss without RS(8,4).
              </div>
            ) : (
              <div className="space-y-2.5">
                {damagedPreviewUrl && (
                  <div className="rounded-xl overflow-hidden border border-[#E8AAAC] bg-[#1A1A1A] relative">
                    <img
                      src={damagedPreviewUrl}
                      alt="Raw unhealed disk render showing missing and bit-rotted shard bands"
                      className="w-full max-h-44 object-contain"
                    />
                    <div className="px-2.5 py-1 bg-[#1A1A1A]/90 text-[10px] font-mono-tech text-[#FAF8F5] flex items-center justify-between">
                      <span>Raw Disk Bands D0–D7 (Black = Dead Node, Glitch = Bit-Rot)</span>
                      <span className="text-[#E8AAAC]">NO PARITY USED</span>
                    </div>
                  </div>
                )}

                {stages && stages.degraded_text_preview && !isImage && (
                  <pre className="max-h-28 overflow-auto rounded-xl bg-[#FAF8F5] border border-[#E8AAAC] p-2.5 text-[11px] font-mono-tech text-[#B5363A] whitespace-pre-wrap break-all">
                    {stages.degraded_text_preview}
                  </pre>
                )}

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-mono-tech text-[#B5363A]">
                    Raw Data Integrity Compromised
                  </span>
                  <button
                    type="button"
                    onClick={
                      onDownloadDegraded ||
                      (() => window.open(`${apiBase}/api/download/degraded`, '_blank'))
                    }
                    className="px-3 py-1.5 rounded-lg bg-[#B5363A] hover:bg-[#992B2E] text-white text-[11px] font-semibold flex items-center gap-1.5 transition-all"
                  >
                    <Download className="w-3.5 h-3.5" /> Download Broken File
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* STAGE 3 — FINAL OUTPUT (NIGHTHAWK RS(8,4) RECONSTRUCTED) */}
          {(() => {
            const hasReconstructed =
              matched === true || Boolean(stages?.reconstructed_available && stages?.matched);
            const showRestoredOutput = isRecoverable && hasReconstructed;
            const awaitingManualReconstruct = isRecoverable && !hasReconstructed;

            return (
              <div
                className="bg-[#FFFFFF] rounded-2xl p-4 space-y-3 shadow-sm border"
                style={{
                  borderColor: !isRecoverable
                    ? '#B5363A'
                    : awaitingManualReconstruct
                    ? '#E8C89A'
                    : '#B4CDB6',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8E4DC] pb-2">
                  <div className="flex items-center gap-2">
                    <span
                      className="w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center"
                      style={{
                        backgroundColor: !isRecoverable
                          ? '#FAEAEA'
                          : awaitingManualReconstruct
                          ? '#FBF2E8'
                          : '#EAF2EA',
                        color: !isRecoverable
                          ? '#B5363A'
                          : awaitingManualReconstruct
                          ? '#C8853A'
                          : '#7A9E7E',
                      }}
                    >
                      3
                    </span>
                    <span className="text-xs font-semibold text-[#1A1A1A]">
                      Stage 3 &mdash; Final Output (NightHawk RS(8,4) Healed)
                    </span>
                  </div>

                  {!isRecoverable ? (
                    <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[#FAEAEA] border border-[#B5363A] text-[#B5363A] font-bold flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3" />
                      MATHEMATICAL LOCKOUT ({validShards}/12 &lt; 8)
                    </span>
                  ) : awaitingManualReconstruct ? (
                    <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[#FBF2E8] border border-[#E8C89A] text-[#C8853A] font-semibold">
                      {isHealthy
                        ? 'STANDBY — AWAITING CHAOS / RECONSTRUCT'
                        : `AWAITING MANUAL RECONSTRUCT (${validShards}/12 Valid)`}
                    </span>
                  ) : (
                    <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[#EAF2EA] border border-[#B4CDB6] text-[#7A9E7E] font-semibold flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" />
                      {isHealthy
                        ? '12/12 MESH HEALTHY'
                        : `BLAKE3 BIT-EXACT MATCH (Recovered from ${validShards}/12 shards)`}
                    </span>
                  )}
                </div>

                {!isRecoverable ? (
                  <div className="bg-[#FAEAEA] border-2 border-[#B5363A] rounded-xl p-4 space-y-2">
                    <div className="flex items-center gap-2 text-xs font-bold text-[#B5363A]">
                      <Lock className="w-4 h-4 shrink-0" />
                      <span>MATHEMATICAL LOCKOUT (&lt; 8/12 Shards)</span>
                    </div>
                    <p className="text-xs text-[#2D2D2D] leading-relaxed">
                      Only <strong>{validShards}/12</strong> verified shards remain online. Reed-Solomon{' '}
                      <code className="font-mono-tech bg-[#FFFFFF] px-1 rounded">RS(8,4)</code> requires at least{' '}
                      <strong>k = 8</strong> surviving shards to solve the{' '}
                      <code className="font-mono-tech bg-[#FFFFFF] px-1 rounded">GF(2^8)</code> Vandermonde matrix.
                      Reconstruction is intentionally locked (HTTP 409) instead of serving silently corrupted data.
                    </p>
                  </div>
                ) : awaitingManualReconstruct ? (
                  <div className="bg-[#FAF8F5] border border-dashed border-[#E8C89A] rounded-xl p-4 space-y-3 text-center">
                    <div className="text-xs font-semibold text-[#1A1A1A]">
                      {isHealthy
                        ? '12/12 Shards Encoded — Waiting for Your Action'
                        : `Paused for Your Manual Action (${validShards}/12 Surviving Shards)`}
                    </div>
                    <p className="text-[11px] text-[#6B6B6B] max-w-md mx-auto">
                      {isHealthy
                        ? 'Simulate dead nodes or bit-rot above first, or click Reconstruct RS(8,4) below when ready. Nothing reconstructs or self-heals automatically.'
                        : (
                          <>
                            Stage 2 above shows the raw damage without parity. Click{' '}
                            <strong className="text-[#4D8FB8]">Reconstruct RS(8,4)</strong> to verify Blake3 and recover the file, then click{' '}
                            <strong className="text-[#7A9E7E]">RS(8,4) Self-Heal All</strong> to regenerate missing shards back to 12/12.
                          </>
                        )}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {onReconstruct && (
                        <button
                          type="button"
                          disabled={isProcessing}
                          onClick={onReconstruct}
                          className="px-3.5 py-2 rounded-xl bg-[#4D8FB8] hover:bg-[#3F7CA3] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-all disabled:opacity-45"
                        >
                          <Cpu className="w-3.5 h-3.5" /> Step 1: Reconstruct RS(8,4)
                        </button>
                      )}
                      {onSelfHeal && !isHealthy && (
                        <button
                          type="button"
                          disabled={isProcessing}
                          onClick={onSelfHeal}
                          className="px-3.5 py-2 rounded-xl bg-[#EAF2EA] hover:bg-[#DCEAD8] border border-[#B4CDB6] text-[#7A9E7E] text-xs font-semibold inline-flex items-center gap-1.5 transition-all disabled:opacity-45"
                        >
                          <Sparkles className="w-3.5 h-3.5" /> Step 2: Self-Heal Nodes
                        </button>
                      )}
                    </div>
                  </div>
                ) : showRestoredOutput ? (
                  <div className="space-y-3">
                    {isProtectedForMiddleman ? (
                      <div className="rounded-xl bg-[#1A1A1A] text-[#FAF7F2] p-4 flex items-center gap-2 text-xs">
                        <Lock className="w-4 h-4 text-[#7BAFD4] shrink-0" />
                        <span>
                          RS(8,4) ciphertext integrity verified across {validShards}/12 shards. Plaintext download &amp; preview are locked for Middleman.
                        </span>
                      </div>
                    ) : isImage && !isEncrypted && streamUrl ? (
                      <div className="rounded-xl overflow-hidden border border-[#B4CDB6] bg-[#FAF8F5] flex items-center justify-center">
                        <img
                          src={streamUrl}
                          alt={`RS(8,4) Restored ${resolvedName}`}
                          className="w-full max-h-44 object-contain"
                        />
                      </div>
                    ) : (
                      <div className="rounded-xl bg-[#EAF2EA]/50 border border-[#B4CDB6] p-3 text-xs text-[#2D2D2D] flex items-center gap-2">
                        <FileCode2 className="w-4 h-4 text-[#7A9E7E] shrink-0" />
                        <span>
                          RS(8,4) matrix recovery verified across {validShards}/12 surviving shards. Ready for
                          bit-exact download.
                        </span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[10px] font-mono-tech text-[#7A9E7E] flex items-center gap-1">
                        <ShieldCheck className="w-3.5 h-3.5" />
                        {isHealthy ? '12/12 Shards Online & Verified' : 'Bit-Exact Match (Click Self-Heal to restore 12/12)'}
                      </span>
                      <div className="flex items-center gap-2">
                        {!isHealthy && onSelfHeal && (
                          <button
                            type="button"
                            disabled={isProcessing}
                            onClick={onSelfHeal}
                            className="px-3 py-1.5 rounded-lg bg-[#EAF2EA] hover:bg-[#DCEAD8] border border-[#B4CDB6] text-[#7A9E7E] text-[11px] font-semibold flex items-center gap-1 transition-all"
                          >
                            <Sparkles className="w-3.5 h-3.5" /> Self-Heal to 12/12
                          </button>
                        )}
                        {!isProtectedForMiddleman && (
                          <button
                            type="button"
                            onClick={() => {
                              if (streamUrl) {
                                window.open(streamUrl, '_blank');
                              } else if (onDownload) {
                                onDownload();
                              }
                            }}
                            className="px-3 py-1.5 rounded-lg bg-[#7A9E7E] hover:bg-[#668B6A] text-white text-[11px] font-semibold flex items-center gap-1.5 transition-all"
                          >
                            <Download className="w-3.5 h-3.5" /> Download Restored File
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
};
