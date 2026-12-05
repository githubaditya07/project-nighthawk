import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Film,
  Image as ImageIcon,
  FileCheck,
  Download,
  Layers,
} from 'lucide-react';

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

interface IntegrityMonitorProps {
  hasManifest?: boolean;
  isDegraded?: boolean;
  originalHash: string | null;
  reconstructedHash: string | null;
  matched: boolean | null;
  canDownload?: boolean;
  filename?: string | null;
  apiBase?: string;
  refreshKey?: number;
  reconstructionMs: number;
  healingMs: number;
  rejectedShardAlert: string | null;
  simProgress?: number | null;
  simLabel?: string | null;
  onDownload?: () => void;
  onDownloadDegraded?: () => void;
}

interface CorruptedShardPreview {
  node_id: number;
  shard_id: number;
  is_corrupt: boolean;
  file_path: string;
  size_bytes: number;
  expected_blake3: string;
  actual_blake3: string;
  clean_text_preview: string;
  corrupted_text_preview: string;
  clean_hex_bytes: string[];
  corrupted_hex_bytes: string[];
  diff_indices: number[];
}

const renderDegradedTextWithMarkers = (text: string) => {
  const parts = text.split(/(\[██ SHARD D\d+ [^\]]+ ██\])/g);
  return parts.map((part, idx) => {
    if (part.startsWith('[██ SHARD D')) {
      const isCorrupt = part.includes('CORRUPTED');
      return (
        <span
          key={idx}
          className={`inline-block my-0.5 px-1.5 py-0.5 rounded font-semibold ${
            isCorrupt
              ? 'bg-[#FBF2E8] text-[#C8853A] border border-[#E8C89A]'
              : 'bg-[#FAEAEA] text-[#B5363A] border border-[#E8AAAC]'
          }`}
        >
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
};

const renderShardedHex = (hex: string) => {
  const blocks = hex.split(/\n\n+/);
  return blocks.map((block, idx) => {
    const lines = block.split('\n');
    const header = lines[0] || '';
    const body = lines.slice(1).join('\n');
    const isLost = header.includes('· LOST]');
    const isCorrupt = header.includes('· CORRUPT]');
    const isTag = header.startsWith('[D');

    if (!isTag) {
      return (
        <div key={idx} className="mb-1.5">
          {block}
        </div>
      );
    }

    return (
      <div
        key={idx}
        className={`mb-2 rounded-md p-1.5 border ${
          isLost
            ? 'bg-[#FAEAEA]/80 border-[#E8AAAC] text-[#B5363A]'
            : isCorrupt
            ? 'bg-[#FBF2E8]/80 border-[#E8C89A] text-[#C8853A]'
            : 'bg-[#FFFFFF]/70 border-[#E8E4DC] text-[#1A1A1A]'
        }`}
      >
        <div className="text-[10px] font-semibold mb-0.5">{header}</div>
        <div className="whitespace-pre-wrap break-all">{body}</div>
      </div>
    );
  });
};

export const IntegrityMonitor: React.FC<IntegrityMonitorProps> = ({
  hasManifest = false,
  isDegraded = false,
  originalHash,
  reconstructedHash,
  matched,
  canDownload = false,
  filename = null,
  apiBase = '',
  refreshKey = 0,
  reconstructionMs,
  healingMs,
  rejectedShardAlert,
  simProgress = null,
  simLabel = null,
  onDownload,
  onDownloadDegraded,
}) => {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewSize, setPreviewSize] = useState<number>(0);
  const [degradedPreviewUrl, setDegradedPreviewUrl] = useState<string | null>(null);
  const [degradedImgError, setDegradedImgError] = useState(false);
  const [stages, setStages] = useState<FileStagesResponse | null>(null);
  const [corruptPreview, setCorruptPreview] = useState<CorruptedShardPreview | null>(null);
  const [xrayMode, setXrayMode] = useState<'text' | 'hex'>('text');

  useEffect(() => {
    let active = true;
    if (!hasManifest && !originalHash) {
      setStages(null);
      setCorruptPreview(null);
      return;
    }

    const fetchStages = async () => {
      try {
        const res = await fetch(`${apiBase}/api/file/stages`);
        if (!res.ok || !active) {
          if (res.status === 404 && active) {
            setStages(null);
            setCorruptPreview(null);
          }
          return;
        }
        const data: FileStagesResponse = await res.json();
        if (active) {
          setStages(data);
          setXrayMode((prev) => (data.is_text ? prev : 'hex'));

          const corruptRange = data.lost_byte_ranges.find(
            (r) => r.reason === 'CORRUPT_BLAKE3_MISMATCH'
          );
          if (corruptRange) {
            const cRes = await fetch(
              `${apiBase}/api/shard/${corruptRange.node_id}/corrupted-preview`
            );
            if (cRes.ok && active) {
              const cData: CorruptedShardPreview = await cRes.json();
              setCorruptPreview(cData.is_corrupt ? cData : null);
            }
          } else if (active) {
            setCorruptPreview(null);
          }
        }
      } catch {
        // ignore transient network errors
      }
    };

    fetchStages();
    return () => {
      active = false;
    };
  }, [hasManifest, originalHash, reconstructedHash, matched, refreshKey, apiBase]);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    if (!canDownload) {
      setPreviewUrl(null);
      setPreviewSize(0);
      return;
    }

    const loadPreview = async () => {
      try {
        const res = await fetch(`${apiBase}/api/download`);
        if (!res.ok || !active) return;
        const blob = await res.blob();
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setPreviewUrl(createdUrl);
        setPreviewSize(blob.size);
      } catch (err) {
        console.error('Failed to load reconstructed media preview:', err);
      }
    };

    loadPreview();

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [canDownload, reconstructedHash, apiBase]);

  const lowerName = (filename || '').toLowerCase();
  const isVideo = lowerName.endsWith('.mp4') || lowerName.endsWith('.webm') || lowerName.endsWith('.mov');
  const isImage =
    lowerName.endsWith('.png') ||
    lowerName.endsWith('.jpg') ||
    lowerName.endsWith('.jpeg') ||
    lowerName.endsWith('.gif') ||
    lowerName.endsWith('.webp') ||
    lowerName.endsWith('.bmp') ||
    lowerName.endsWith('.svg');

  const showDegradedDownload =
    Boolean(hasManifest || stages) &&
    (isDegraded || (stages ? stages.missing_bytes > 0 || stages.lost_byte_ranges.length > 0 : false));

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    if (!isImage || !showDegradedDownload) {
      setDegradedPreviewUrl(null);
      setDegradedImgError(false);
      return;
    }

    const loadDegradedImage = async () => {
      try {
        setDegradedImgError(false);
        const res = await fetch(`${apiBase}/api/download/degraded`);
        if (!res.ok || !active) return;
        const blob = await res.blob();
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setDegradedPreviewUrl(createdUrl);
      } catch {
        if (active) setDegradedImgError(true);
      }
    };

    loadDegradedImage();
    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [isImage, showDegradedDownload, refreshKey, apiBase]);

  return (
    <div className="editorial-card rounded-2xl p-6 space-y-5 reveal-on-scroll">
      <div className="flex items-center justify-between border-b border-[#E8E4DC] pb-3">
        <span className="font-semibold text-sm text-[#1A1A1A] flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[#4D8FB8]" />
          Blake3 Cryptographic Reconstruction Audit
        </span>
        {matched === true ? (
          <span className="text-xs font-medium px-2.5 py-0.5 rounded-full bg-[#EAF2EA] text-[#7A9E7E] border border-[#B4CDB6] flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" /> Bit-Exact Match
          </span>
        ) : matched === false ? (
          <span className="text-xs font-medium px-2.5 py-0.5 rounded-full bg-[#FAEAEA] text-[#B5363A] border border-[#E8AAAC] flex items-center gap-1">
            <AlertTriangle className="w-3.5 h-3.5" /> Hash Mismatch
          </span>
        ) : (
          <span className="text-xs font-mono-tech text-[#6B6B6B]">Standby</span>
        )}
      </div>

      {/* Stage 1 & Stage 2 Timing Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <div className="bg-[#FAF7F2] p-3 rounded-xl border border-[#E8E4DC]">
          <div className="text-[10px] font-mono-tech uppercase tracking-wider text-[#4D8FB8] mb-1">
            Stage 1 &middot; Reconstruction
          </div>
          {reconstructionMs > 0 ? (
            <span className="text-[#7A9E7E] font-medium flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5" /> Complete in {reconstructionMs} ms
            </span>
          ) : (
            <span className="text-[#6B6B6B] italic">Awaiting trigger</span>
          )}
        </div>

        <div className="bg-[#FAF7F2] p-3 rounded-xl border border-[#E8E4DC]">
          <div className="text-[10px] font-mono-tech uppercase tracking-wider text-[#A87060] mb-1">
            Stage 2 &middot; Self-Healing
          </div>
          {healingMs > 0 ? (
            <span className="text-[#7A9E7E] font-medium flex items-center gap-1.5">
              <RefreshCw className="w-3.5 h-3.5" /> 12/12 Restored in {healingMs} ms
            </span>
          ) : (
            <span className="text-[#6B6B6B] italic">Awaiting trigger</span>
          )}
        </div>
      </div>

      {/* Clamped Operation / Simulation Progress Bar (Snaps to 100%) */}
      {simProgress !== null && (
        <div className="bg-[#FAF7F2] border border-[#E8E4DC] rounded-xl p-3 space-y-1.5">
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
          <div className="w-full h-2 rounded-full bg-[#E8E4DC] overflow-hidden">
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

      {/* Corrupted Shard Rejected Alert */}
      {rejectedShardAlert && (
        <div className="bg-[#FAEAEA] border border-[#E8AAAC] rounded-xl p-3 flex items-start gap-2.5 text-xs text-[#B5363A]">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Security Audit: Corrupted Shard Rejected</div>
            <div className="font-mono-tech text-[11px] mt-0.5 text-[#2D2D2D] break-all">{rejectedShardAlert}</div>
          </div>
        </div>
      )}

      {/* CORRUPTED FILE & BYTE DIFF INSPECTOR */}
      {corruptPreview && (
        <div className="bg-[#FAEAEA] border border-[#E8AAAC] rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8AAAC] pb-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#B5363A]">
              <ShieldAlert className="w-4 h-4" />
              <span>CORRUPTED FILE &amp; BYTE DIFF INSPECTOR</span>
            </div>
            <span className="text-[10px] font-mono-tech px-2.5 py-0.5 rounded-full bg-[#FFFFFF] border border-[#E8AAAC] text-[#B5363A]">
              Node {String(corruptPreview.node_id).padStart(2, '0')} &middot; Shard {corruptPreview.shard_id} &middot; {corruptPreview.diff_indices.length} flipped bytes
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 font-mono-tech text-[11px]">
            <div className="bg-[#FFFFFF] border border-[#B4CDB6] rounded-xl p-3 space-y-1.5 min-w-0">
              <div className="text-[10px] uppercase font-semibold text-[#7A9E7E]">
                Clean Original Shard Slice
              </div>
              <pre className="h-24 overflow-auto whitespace-pre-wrap break-all text-[#1A1A1A] bg-[#FAF7F2] p-2 rounded border border-[#E8E4DC]">
                {corruptPreview.clean_text_preview || '(Empty)'}
              </pre>
              <div className="text-[10px] text-[#7A9E7E] truncate" title={corruptPreview.expected_blake3}>
                Expected BLAKE3: {corruptPreview.expected_blake3.slice(0, 20)}&hellip;
              </div>
            </div>

            <div className="bg-[#FFFFFF] border border-[#E8AAAC] rounded-xl p-3 space-y-1.5 min-w-0">
              <div className="text-[10px] uppercase font-semibold text-[#B5363A]">
                Mutated Disk Bytes (Before Blake3 Reject)
              </div>
              <pre className="h-24 overflow-auto whitespace-pre-wrap break-all text-[#B5363A] bg-[#FAF7F2] p-2 rounded border border-[#E8AAAC]">
                {corruptPreview.corrupted_text_preview || '(Empty)'}
              </pre>
              <div className="text-[10px] text-[#B5363A] truncate" title={corruptPreview.actual_blake3}>
                Disk BLAKE3: {corruptPreview.actual_blake3.slice(0, 20)}&hellip; (MISMATCH)
              </div>
            </div>
          </div>

          <div className="bg-[#FFFFFF] border border-[#E8AAAC] rounded-xl p-3 space-y-1.5">
            <div className="text-[10px] font-mono-tech uppercase font-semibold text-[#B5363A]">
              Side-by-Side 64-Byte Hex Diff (Mutated Bytes in Red)
            </div>
            <div className="flex flex-wrap gap-1 font-mono-tech text-[10px]">
              {corruptPreview.corrupted_hex_bytes.map((hex, idx) => {
                const flipped = corruptPreview.diff_indices.includes(idx);
                return (
                  <span
                    key={idx}
                    title={
                      flipped
                        ? `Offset ${idx}: Clean ${corruptPreview.clean_hex_bytes[idx]} -> Mutated ${hex}`
                        : `Offset ${idx}: ${hex}`
                    }
                    className={`px-1 py-0.5 rounded ${
                      flipped
                        ? 'bg-[#B5363A] text-white font-bold'
                        : 'bg-[#FAF7F2] text-[#6B6B6B]'
                    }`}
                  >
                    {hex}
                  </span>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* LIVE DATA X-RAY: BEFORE -> CHAOS -> RESTORED */}
      {stages && (
        <div className="bg-[#FAF7F2] border border-[#E8E4DC] rounded-2xl p-4 space-y-3">
          {!stages.is_recoverable && (
            <div className="bg-[#FAEAEA] border-2 border-[#B5363A] rounded-xl p-3 flex items-center gap-2.5 text-xs font-mono-tech font-bold text-[#B5363A]">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                CRITICAL: RECONSTRUCTION NOT POSSIBLE ({stages.valid_shards}/12 VALID SHARDS &mdash; BELOW k=8 THRESHOLD)
              </span>
            </div>
          )}

          {stages.is_recoverable && stages.surviving_data_shards === 8 && stages.surviving_parity_shards < 4 && (
            <div className="bg-[#FBF2E8] border border-[#E8C89A] rounded-xl p-2.5 text-[11px] font-mono-tech text-[#C8853A]">
              {stages.status_banner} (Raw Data Loss: {stages.raw_data_loss_pct.toFixed(1)}%)
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8E4DC] pb-2.5">
            <div>
              <div className="text-xs font-semibold text-[#1A1A1A] flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-[#4D8FB8]" />
                LIVE DATA X-RAY: BEFORE &rarr; CHAOS &rarr; RESTORED
              </div>
              <div className="text-[11px] text-[#6B6B6B] font-mono-tech">
                {stages.filename} &middot; {stages.original_size.toLocaleString()} bytes &middot; Valid Shards: {stages.valid_shards}/12 &middot; Raw Data Loss: {stages.raw_data_loss_pct.toFixed(1)}% &middot; Parity Remaining: {stages.surviving_parity_shards}/4
              </div>
            </div>

            <div className="flex items-center gap-1 bg-[#F5F0E8] p-1 rounded-lg border border-[#E8E4DC] text-[11px] font-mono-tech">
              <button
                type="button"
                onClick={() => setXrayMode('text')}
                className={`px-2.5 py-1 rounded-md transition-all ${
                  xrayMode === 'text'
                    ? 'bg-[#1A1A1A] text-[#FAF7F2]'
                    : 'text-[#6B6B6B] hover:text-[#1A1A1A]'
                }`}
              >
                Text View
              </button>
              <button
                type="button"
                onClick={() => setXrayMode('hex')}
                className={`px-2.5 py-1 rounded-md transition-all ${
                  xrayMode === 'hex'
                    ? 'bg-[#1A1A1A] text-[#FAF7F2]'
                    : 'text-[#6B6B6B] hover:text-[#1A1A1A]'
                }`}
              >
                Hex Bytes
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
            {/* Column 1: ORIGINAL PAYLOAD */}
            <div className="bg-[#FFFFFF] border border-[#B4CDB6] rounded-xl p-3 flex flex-col justify-between space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-mono-tech uppercase tracking-wider font-semibold text-[#7A9E7E]">
                  1. Original Payload
                </span>
                <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[#EAF2EA] text-[#7A9E7E] border border-[#B4CDB6]">
                  100% Intact
                </span>
              </div>

              <div className="h-40 overflow-auto rounded-lg bg-[#F5F0E8] border border-[#E8E4DC] p-2.5 text-[11px] font-mono-tech text-[#1A1A1A] whitespace-pre-wrap break-all leading-relaxed">
                {xrayMode === 'text'
                  ? stages.original_text_preview || '(Empty preview)'
                  : renderShardedHex(stages.original_hex_preview || '(Empty hex)')}
              </div>

              <div className="text-[10px] font-mono-tech text-[#6B6B6B] truncate" title={stages.original_blake3}>
                BLAKE3: <span className="text-[#7A9E7E] font-semibold">{stages.original_blake3.slice(0, 16)}&hellip;</span>
              </div>
            </div>

            {/* Column 2: DEGRADED MESH STATE (WITHOUT PARITY) */}
            <div
              className="bg-[#FFFFFF] rounded-xl p-3 flex flex-col justify-between space-y-2 border"
              style={{
                borderColor: stages.missing_bytes > 0 ? '#E8AAAC' : '#E8E4DC',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className="text-[10px] font-mono-tech uppercase tracking-wider font-semibold"
                  style={{ color: stages.missing_bytes > 0 ? '#B5363A' : '#4D8FB8' }}
                >
                  2. Degraded Mesh (No Parity)
                </span>
                {stages.degraded_hash_matched ? (
                  <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[#EAF2EA] text-[#7A9E7E] border border-[#B4CDB6]">
                    0% Lost
                  </span>
                ) : (
                  <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[#FAEAEA] text-[#B5363A] border border-[#E8AAAC]">
                    HASH MISMATCH &middot; {stages.missing_pct.toFixed(1)}% LOST
                  </span>
                )}
              </div>

              <div className="h-40 overflow-auto rounded-lg bg-[#F5F0E8] border border-[#E8E4DC] p-2.5 text-[11px] font-mono-tech text-[#1A1A1A] whitespace-pre-wrap break-all leading-relaxed">
                {xrayMode === 'text'
                  ? renderDegradedTextWithMarkers(stages.degraded_text_preview)
                  : renderShardedHex(stages.degraded_hex_preview)}
              </div>

              {isImage && showDegradedDownload && (
                <div className="rounded-lg border border-[#E8AAAC] bg-[#FAEAEA]/50 p-2 space-y-1">
                  <div className="text-[9px] font-mono-tech uppercase text-[#B5363A] font-semibold">
                    Damaged Image Render (No Parity)
                  </div>
                  {degradedPreviewUrl && !degradedImgError ? (
                    <img
                      src={degradedPreviewUrl}
                      alt="Degraded damaged preview"
                      onError={() => setDegradedImgError(true)}
                      className="w-full max-h-24 object-contain rounded bg-[#1A1A1A]/5"
                    />
                  ) : (
                    <div className="text-[10px] font-mono-tech text-[#B5363A] py-2 text-center">
                      Image bitstream truncated/corrupted — browser decoder rejected damaged chunks (download to inspect).
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono-tech">
                <span className="text-[#6B6B6B]">
                  D:{stages.surviving_data_shards}/8 &middot; P:{stages.surviving_parity_shards}/4
                </span>
                <span
                  className="truncate"
                  style={{ color: stages.degraded_hash_matched ? '#7A9E7E' : '#B5363A' }}
                  title={stages.degraded_blake3}
                >
                  {stages.degraded_blake3.slice(0, 14)}&hellip;
                </span>
              </div>

              {showDegradedDownload && (
                <button
                  type="button"
                  onClick={
                    onDownloadDegraded ||
                    (() => window.open(`${apiBase}/api/download/degraded`, '_blank'))
                  }
                  className="w-full px-2.5 py-1.5 rounded-lg bg-gradient-to-r from-[#C8853A] to-[#B5363A] hover:opacity-95 text-white font-sans text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-all"
                >
                  <Download className="w-3.5 h-3.5" /> DOWNLOAD INCOMPLETE / DAMAGED FILE
                </button>
              )}
            </div>

            {/* Column 3: RS(8,4) RESTORED OUTPUT */}
            <div
              className="bg-[#FFFFFF] rounded-xl p-3 flex flex-col justify-between space-y-2 border"
              style={{
                borderColor: stages.reconstructed_available
                  ? stages.matched
                    ? '#B4CDB6'
                    : '#E8AAAC'
                  : '#E8E4DC',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-mono-tech uppercase tracking-wider font-semibold text-[#4D8FB8]">
                  3. RS(8,4) Restored Output
                </span>
                {stages.reconstructed_available ? (
                  stages.matched ? (
                    <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[#EAF2EA] text-[#7A9E7E] border border-[#B4CDB6]">
                      INTEGRITY VERIFIED
                    </span>
                  ) : (
                    <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[#FAEAEA] text-[#B5363A] border border-[#E8AAAC]">
                      MISMATCH
                    </span>
                  )
                ) : (
                  <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[#F5F0E8] text-[#6B6B6B] border border-[#E8E4DC]">
                    Awaiting Reconstruct
                  </span>
                )}
              </div>

              <div className="h-40 overflow-auto rounded-lg bg-[#F5F0E8] border border-[#E8E4DC] p-2.5 text-[11px] font-mono-tech text-[#1A1A1A] whitespace-pre-wrap break-all leading-relaxed">
                {stages.reconstructed_available
                  ? xrayMode === 'text'
                    ? stages.reconstructed_text_preview || '(Empty)'
                    : renderShardedHex(stages.reconstructed_hex_preview || '(Empty)')
                  : 'Click "Reconstruct File" to recover missing bytes using GF(2^8) parity shards and verify Blake3 hash.'}
              </div>

              <div className="flex items-center justify-between gap-2 text-[10px] font-mono-tech">
                <span className="text-[#6B6B6B] truncate" title={stages.reconstructed_blake3 || ''}>
                  {stages.reconstructed_blake3
                    ? `BLAKE3: ${stages.reconstructed_blake3.slice(0, 14)}…`
                    : 'BLAKE3: —'}
                </span>
                {canDownload && onDownload && (
                  <button
                    type="button"
                    onClick={onDownload}
                    className="px-2 py-1 rounded-md bg-[#7A9E7E] hover:bg-[#6A8E6E] text-white font-sans font-medium flex items-center gap-1 shrink-0 transition-all"
                  >
                    <Download className="w-3 h-3" /> DOWNLOAD FULLY RESTORED FILE
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Side-by-Side Blake3 Digests */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono-tech">
        <div className="bg-[#F5F0E8] border border-[#E8E4DC] rounded-xl p-3">
          <div className="text-[10px] text-[#6B6B6B] uppercase mb-1">Original Blake3 Digest</div>
          <div className="text-[#1A1A1A] break-all text-[11px]">
            {originalHash || '— Pending file ingestion —'}
          </div>
        </div>
        <div
          className="rounded-xl p-3 border node-pill"
          style={{
            backgroundColor:
              matched === true ? '#EAF2EA' : matched === false ? '#FAEAEA' : '#F5F0E8',
            borderColor:
              matched === true ? '#B4CDB6' : matched === false ? '#E8AAAC' : '#E8E4DC',
          }}
        >
          <div className="text-[10px] text-[#6B6B6B] uppercase mb-1">Reconstructed Blake3 Digest</div>
          <div
            className="break-all text-[11px]"
            style={{
              color:
                matched === true ? '#7A9E7E' : matched === false ? '#B5363A' : '#6B6B6B',
              fontWeight: matched !== null ? 600 : 400,
            }}
          >
            {reconstructedHash || '— Pending reconstruction —'}
          </div>
        </div>
      </div>

      {/* Integrity Verified Banner & Live Reconstructed Media Preview */}
      {matched === true && (
        <div className="bg-[#EAF2EA] border border-[#B4CDB6] rounded-xl p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[#7A9E7E] font-semibold text-sm">
              <CheckCircle2 className="w-5 h-5" />
              <span>INTEGRITY VERIFIED &mdash; BIT-EXACT MATCH</span>
            </div>
            <span className="text-[11px] font-mono-tech text-[#2D2D2D]">
              GF(2⁸) matrix recovery succeeded
            </span>
          </div>

          {/* Live Blob Media Preview */}
          {canDownload && previewUrl && (isVideo || isImage) && (
            <div className="pt-2 border-t border-[#B4CDB6]/60 space-y-2">
              <div className="flex items-center justify-between text-xs text-[#2D2D2D]">
                <span className="font-medium flex items-center gap-1.5">
                  {isVideo ? (
                    <Film className="w-3.5 h-3.5 text-[#4D8FB8]" />
                  ) : (
                    <ImageIcon className="w-3.5 h-3.5 text-[#4D8FB8]" />
                  )}
                  Live Recovered Media Preview ({filename})
                </span>
                <span className="font-mono-tech text-[11px] text-[#6B6B6B]">
                  {(previewSize / (1024 * 1024)).toFixed(2)} MB
                </span>
              </div>

              {isVideo ? (
                <video
                  src={previewUrl}
                  controls
                  autoPlay
                  muted
                  loop
                  playsInline
                  className="w-full max-h-64 rounded-xl border border-[#B4CDB6] bg-[#1A1A1A]"
                />
              ) : (
                <img
                  src={previewUrl}
                  alt={`Recovered ${filename}`}
                  className="w-full max-h-64 object-contain rounded-xl border border-[#B4CDB6] bg-[#FFFFFF]"
                />
              )}
            </div>
          )}

          {canDownload && previewUrl && !isVideo && !isImage && (
            <div className="pt-2 border-t border-[#B4CDB6]/60 flex items-center justify-between text-xs text-[#2D2D2D]">
              <span className="flex items-center gap-1.5 font-medium">
                <FileCheck className="w-3.5 h-3.5 text-[#7A9E7E]" />
                Recovered payload verified in browser memory ({filename || 'payload.bin'})
              </span>
              <span className="font-mono-tech text-[11px] text-[#6B6B6B]">
                {previewSize.toLocaleString()} bytes
              </span>
            </div>
          )}
        </div>
      )}

      {matched === false && (
        <div className="bg-[#FAEAEA] border border-[#E8AAAC] rounded-xl p-3 text-center text-xs text-[#B5363A] font-semibold">
          HASH MISMATCH DETECTED — Reconstructed digest does not match original file hash.
        </div>
      )}
    </div>
  );
};
