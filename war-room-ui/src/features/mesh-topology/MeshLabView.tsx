import React, { useState } from 'react';
import {
  Activity,
  Sliders,
  Layers,
  Terminal,
  Cpu,
  RefreshCw,
  Skull,
  ZapOff,
  ShieldAlert,
  Sparkles,
  Dices,
  AlertTriangle,
} from 'lucide-react';
import { DropletStats, NodeInfo, SystemSnapshot, VaultFileItem } from '../../types';
import { TopologyRing } from '../../components/TopologyRing';
import { ShardMatrix } from '../../components/ShardMatrix';
import { DropletCanvas } from '../../components/DropletCanvas';
import { IntegrityMonitor } from '../../components/IntegrityMonitor';
import { MerkleProofVisualizer } from '../../components/MerkleProofVisualizer';
import { EventTimeline, LogItem } from '../../components/EventTimeline';
import { BenchmarkPanel } from '../../components/BenchmarkPanel';

interface MeshLabViewProps {
  apiBase: string;
  token: string | null;
  userEmail?: string;
  snapshot: SystemSnapshot;
  vaultFiles: VaultFileItem[];
  logs: LogItem[];
  dropletStats: DropletStats | null;
  isProcessing: boolean;
  inspectRefreshKey: number;
  lastRecoveryMs: number;
  rejectedShardAlert: string | null;
  simProgress: number | null;
  simLabel: string | null;
  scrubberEnabled: boolean;
  onToggleScrubber: () => void;
  onSelectNode: (node: NodeInfo) => void;
  onSelectVaultFile: (fileId: string) => void;
  onSeedDemo: () => void;
  onSimulateDeadNodes: (count: number) => void;
  onSimulateCorrupt: () => void;
  onKillNodes: (count: number, random: boolean, nodeIds?: number[]) => void;
  onCorruptShard: (nodeId: number) => void;
  onChaosRoulette: () => void;
  onReconstruct: () => void;
  onSelfHeal: () => void;
  onUpdateNetwork: (lossPct: number, latencyMs: number) => void;
  onReset: () => void;
  onDownload: () => void;
  onDownloadDegraded: () => void;
  onExportCsv: () => void;
  onClearLogs: () => void;
}

export const MeshLabView: React.FC<MeshLabViewProps> = ({
  apiBase,
  token,
  userEmail = '',
  snapshot,
  vaultFiles,
  logs,
  dropletStats,
  isProcessing,
  inspectRefreshKey,
  lastRecoveryMs,
  rejectedShardAlert,
  simProgress,
  simLabel,
  scrubberEnabled,
  onToggleScrubber,
  onSelectNode,
  onSelectVaultFile,
  onSeedDemo,
  onSimulateDeadNodes,
  onSimulateCorrupt,
  onKillNodes,
  onCorruptShard,
  onChaosRoulette,
  onReconstruct,
  onSelfHeal,
  onUpdateNetwork,
  onReset,
  onDownload,
  onDownloadDegraded,
  onExportCsv,
  onClearLogs,
}) => {
  const [subTab, setSubTab] = useState<'chaos' | 'xray' | 'stream'>('chaos');

  const offlineCount = snapshot.nodes.filter((n) => n.status === 'Offline').length;
  const corruptedCount = snapshot.nodes.filter((n) => n.status === 'Degraded').length;
  const validShards = Math.max(0, 12 - offlineCount - corruptedCount);
  const validDataShards = snapshot.nodes
    .slice(0, 8)
    .filter((n) => n.status !== 'Offline' && n.status !== 'Degraded').length;
  const parityRemaining = snapshot.nodes
    .slice(8, 12)
    .filter((n) => n.status !== 'Offline' && n.status !== 'Degraded').length;
  const rawDataLossPct = ((8 - validDataShards) / 8) * 100;
  const isRecoverable = validShards >= 8;
  const fallbackVaultFile = vaultFiles[0] || null;
  const activeFileId = snapshot.manifest?.file_id || fallbackVaultFile?.file_id || null;
  const hasManifest = Boolean(snapshot.manifest || fallbackVaultFile);

  return (
    <div className="max-w-7xl mx-auto px-5 sm:px-8 py-6 space-y-6">
      {hasManifest && !isRecoverable && (
        <div className="bg-[#FAEAEA] border-2 border-[#B5363A] rounded-2xl p-4 flex items-center gap-3 text-xs font-mono-tech font-bold text-[#B5363A]">
          <AlertTriangle className="w-5 h-5 shrink-0" />
          <span>
            CRITICAL: RECONSTRUCTION NOT POSSIBLE ({validShards}/12 VALID SHARDS &mdash; BELOW k=8 THRESHOLD)
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column (7/12): 12-Node Topology Ring + 12-Slot Shard Matrix */}
        <div className="lg:col-span-7 space-y-6">
          <div className="editorial-card rounded-2xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8E4DC] pb-3">
              <div>
                <h2 className="font-semibold text-base text-[#1A1A1A] flex items-center gap-2">
                  <Activity className="w-4 h-4 text-[#4D8FB8]" />
                  <span>12-Node RS(8,4) Topology Ring</span>
                </h2>
                <p className="text-xs text-[#6B6B6B]">
                  Click any node to inspect live disk bytes, Blake3 hash, and corrupted byte diff.
                </p>
              </div>
              <div className="flex items-center gap-2 text-[11px] font-mono-tech">
                <span className="px-2.5 py-1 rounded-full bg-[#FAF7F2] border border-[#E8E4DC]">
                  Valid: {validShards}/12
                </span>
                <span className="px-2.5 py-1 rounded-full bg-[#FAF7F2] border border-[#E8E4DC]">
                  Raw Loss: {rawDataLossPct.toFixed(1)}%
                </span>
                <span className="px-2.5 py-1 rounded-full bg-[#FAF7F2] border border-[#E8E4DC]">
                  Parity: {parityRemaining}/4
                </span>
              </div>
            </div>

            <TopologyRing
              nodes={snapshot.nodes}
              selectedNode={null}
              activeAnimation={isProcessing ? 'reconstructing' : 'idle'}
              onSelectNode={onSelectNode}
            />
          </div>

          <ShardMatrix
            nodes={snapshot.nodes}
            shards={snapshot.manifest?.shards || []}
            regeneratedShards={[]}
          />

          <MerkleProofVisualizer
            nodes={snapshot.nodes}
            merkleRoot={snapshot.manifest?.merkle_root || fallbackVaultFile?.merkle_root}
          />
        </div>

        {/* Right Column (5/12): Single Tabbed Card (Chaos & Heal | 3-Stage X-Ray | Live Stream & Benchmarks) */}
        <div className="lg:col-span-5 space-y-4">
          <div className="editorial-card rounded-2xl p-5 space-y-5">
            {/* 3 Clean Sub-Tabs */}
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#F5F0E8] border border-[#E8E4DC] text-xs font-medium">
              <button
                type="button"
                onClick={() => setSubTab('chaos')}
                className={`py-2 px-2 rounded-lg flex items-center justify-center gap-1.5 transition-all ${
                  subTab === 'chaos'
                    ? 'bg-[#FFFFFF] text-[#1A1A1A] shadow-sm font-semibold'
                    : 'text-[#6B6B6B] hover:text-[#1A1A1A]'
                }`}
              >
                <Sliders className="w-3.5 h-3.5 text-[#4D8FB8]" />
                <span>Chaos &amp; Heal</span>
              </button>
              <button
                type="button"
                onClick={() => setSubTab('xray')}
                className={`py-2 px-2 rounded-lg flex items-center justify-center gap-1.5 transition-all ${
                  subTab === 'xray'
                    ? 'bg-[#FFFFFF] text-[#1A1A1A] shadow-sm font-semibold'
                    : 'text-[#6B6B6B] hover:text-[#1A1A1A]'
                }`}
              >
                <Layers className="w-3.5 h-3.5 text-[#C8907A]" />
                <span>3-Stage X-Ray</span>
              </button>
              <button
                type="button"
                onClick={() => setSubTab('stream')}
                className={`py-2 px-2 rounded-lg flex items-center justify-center gap-1.5 transition-all ${
                  subTab === 'stream'
                    ? 'bg-[#FFFFFF] text-[#1A1A1A] shadow-sm font-semibold'
                    : 'text-[#6B6B6B] hover:text-[#1A1A1A]'
                }`}
              >
                <Terminal className="w-3.5 h-3.5 text-[#7A9E7E]" />
                <span>Stream</span>
              </button>
            </div>

            {subTab === 'chaos' && (
              <div className="space-y-4">
                {!hasManifest && (
                  <div className="bg-[#FAF7F2] border border-[#D4D0CA] rounded-xl p-2.5 text-[11px] font-mono-tech text-[#6B6B6B] text-center">
                    Upload or seed a file in Vault first to enable chaos controls.
                  </div>
                )}

                <button
                  type="button"
                  onClick={onChaosRoulette}
                  disabled={isProcessing || !hasManifest}
                  className="w-full px-4 py-3 rounded-xl bg-gradient-to-r from-[#B5363A] to-[#C8853A] hover:opacity-95 text-white text-xs font-semibold tracking-wide transition-all flex items-center justify-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <Dices className="w-4 h-4" />
                  <span>JUDGE CHAOS ROULETTE (MAX 4-FAULT STRESS)</span>
                </button>

                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => onKillNodes(1, true)}
                    disabled={isProcessing || !hasManifest || snapshot.active_nodes === 0}
                    className="px-2.5 py-2.5 rounded-xl bg-[#FAEAEA] hover:bg-[#F5D8D8] border border-[#E8AAAC] text-[#B5363A] text-xs font-medium flex items-center justify-center gap-1 disabled:opacity-45"
                  >
                    <ZapOff className="w-3.5 h-3.5" /> Kill 1
                  </button>
                  <button
                    type="button"
                    onClick={() => onKillNodes(2, false)}
                    disabled={isProcessing || !hasManifest || snapshot.active_nodes === 0}
                    className="px-2.5 py-2.5 rounded-xl bg-[#FAEAEA] hover:bg-[#F5D8D8] border border-[#E8AAAC] text-[#B5363A] text-xs font-medium flex items-center justify-center gap-1 disabled:opacity-45"
                  >
                    <ZapOff className="w-3.5 h-3.5" /> Kill 2
                  </button>
                  <button
                    type="button"
                    onClick={() => onKillNodes(4, false)}
                    disabled={isProcessing || !hasManifest || snapshot.active_nodes < 4}
                    className="px-2.5 py-2.5 rounded-xl bg-[#FAEAEA] hover:bg-[#F5D8D8] border border-[#E8AAAC] text-[#B5363A] text-xs font-medium flex items-center justify-center gap-1 disabled:opacity-45"
                  >
                    <Skull className="w-3.5 h-3.5" /> Kill 4
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      const online = snapshot.nodes.filter((n) => n.status === 'Online');
                      const target = online[0];
                      if (target) onCorruptShard(target.node_id);
                    }}
                    disabled={isProcessing || !hasManifest}
                    className="px-3 py-2.5 rounded-xl bg-[#FBF2E8] hover:bg-[#F5E4CF] border border-[#E8C89A] text-[#C8853A] text-xs font-medium flex items-center justify-center gap-1.5 disabled:opacity-45"
                  >
                    <ShieldAlert className="w-3.5 h-3.5" /> Corrupt Shard
                  </button>
                  <button
                    type="button"
                    onClick={onReconstruct}
                    disabled={isProcessing || !hasManifest || !isRecoverable}
                    title={
                      !isRecoverable
                        ? 'Need >= 8 valid shards; 5+ shards lost/corrupted'
                        : 'Reconstruct original file from surviving shards'
                    }
                    className="px-3 py-2.5 rounded-xl bg-[#4D8FB8] hover:bg-[#7BAFD4] text-white text-xs font-medium flex items-center justify-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <Cpu className="w-3.5 h-3.5" /> Reconstruct
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={onSelfHeal}
                    disabled={isProcessing || !hasManifest || !isRecoverable}
                    title={
                      !isRecoverable
                        ? 'Need >= 8 valid shards; 5+ shards lost/corrupted'
                        : 'Regenerate missing shards'
                    }
                    className="px-3 py-2.5 rounded-xl bg-[#EAF2EA] hover:bg-[#DCEAD8] border border-[#B4CDB6] text-[#7A9E7E] text-xs font-medium flex items-center justify-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <Sparkles className="w-3.5 h-3.5" /> Self-Heal
                  </button>
                  <button
                    type="button"
                    onClick={onReset}
                    disabled={isProcessing}
                    className="px-3 py-2.5 rounded-xl bg-[#FAF7F2] hover:bg-[#FFFFFF] border border-[#D4D0CA] text-[#1A1A1A] text-xs font-medium flex items-center justify-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Reset Network
                  </button>
                </div>

                {/* Auto-Scrubber (15s) Toggle & Packet Loss Slider */}
                <div className="pt-2 border-t border-[#E8E4DC] space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#6B6B6B]">Auto-Scrubber (15s)</span>
                    <button
                      type="button"
                      onClick={onToggleScrubber}
                      className={`px-3 py-1 rounded-full text-[11px] font-mono-tech font-semibold border transition-all ${
                        scrubberEnabled
                          ? 'bg-[#EAF2EA] border-[#B4CDB6] text-[#7A9E7E]'
                          : 'bg-[#FAF7F2] border-[#E8E4DC] text-[#6B6B6B]'
                      }`}
                    >
                      {scrubberEnabled ? 'ON (15s)' : 'PAUSED'}
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="text-[#6B6B6B]">
                      Packet Loss:{' '}
                      <strong className="font-mono-tech text-[#1A1A1A]">
                        {snapshot.impairment.packet_loss_pct}%
                      </strong>
                    </span>
                    <input
                      type="range"
                      min="0"
                      max="40"
                      step="5"
                      value={snapshot.impairment.packet_loss_pct}
                      onChange={(e) =>
                        onUpdateNetwork(Number(e.target.value), snapshot.impairment.latency_ms)
                      }
                      className="w-36 accent-[#4D8FB8] cursor-pointer"
                    />
                  </div>
                </div>

                <DropletCanvas
                  packetLossPct={snapshot.impairment.packet_loss_pct}
                  dropletStats={dropletStats}
                />
              </div>
            )}

            {subTab === 'xray' && (
              <IntegrityMonitor
                hasManifest={Boolean(snapshot.manifest)}
                isMiddleman={userEmail === 'mesh@nighthawk.io'}
                isDegraded={
                  snapshot.active_nodes < 12 ||
                  Boolean(snapshot.manifest?.shards.some((s) => s.is_corrupt)) ||
                  snapshot.nodes.some((n) => n.status !== 'Online')
                }
                nodes={snapshot.nodes}
                vaultFiles={vaultFiles}
                activeFileId={activeFileId}
                token={token}
                originalHash={
                  snapshot.manifest?.original_blake3 || fallbackVaultFile?.original_blake3 || null
                }
                reconstructedHash={snapshot.reconstructed_blake3}
                matched={snapshot.integrity_verified}
                canDownload={snapshot.can_download}
                filename={snapshot.manifest?.filename || fallbackVaultFile?.filename || null}
                fileSize={snapshot.manifest?.original_size || fallbackVaultFile?.original_size || 0}
                apiBase={apiBase}
                refreshKey={inspectRefreshKey}
                isProcessing={isProcessing}
                reconstructionMs={lastRecoveryMs}
                healingMs={snapshot.benchmarks[snapshot.benchmarks.length - 1]?.healing_ms || 0}
                rejectedShardAlert={rejectedShardAlert}
                simProgress={simProgress}
                simLabel={simLabel}
                onSelectVaultFile={onSelectVaultFile}
                onSeedDemo={onSeedDemo}
                onSimulateDeadNodes={onSimulateDeadNodes}
                onSimulateCorrupt={onSimulateCorrupt}
                onReconstruct={onReconstruct}
                onSelfHeal={onSelfHeal}
                onReset={onReset}
                onDownload={onDownload}
                onDownloadDegraded={onDownloadDegraded}
              />
            )}

            {subTab === 'stream' && (
              <div className="space-y-4">
                <EventTimeline logs={logs} onClearLogs={onClearLogs} />
                <BenchmarkPanel
                  benchmarks={snapshot.benchmarks}
                  onExportCsv={onExportCsv}
                  countupVals={{
                    overhead: '1.50x',
                    survival: '100%',
                    loss: '40%',
                  }}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
