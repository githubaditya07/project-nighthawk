import React from 'react';
import { Skull, ZapOff, ShieldAlert, Sparkles, Sliders, Dices } from 'lucide-react';
import { DropletStats, NodeInfo } from '../types';
import { DropletCanvas } from './DropletCanvas';
import { EventTimeline } from './EventTimeline';

export interface ChaosLogItem {
  id: string;
  timestamp: string;
  level: string;
  code: string;
  message: string;
}

interface ChaosConsoleProps {
  hasManifest?: boolean;
  nodes: NodeInfo[];
  onKillNodes: (count: number, random: boolean) => void;
  onCorruptShard: (nodeId: number) => void;
  onChaosRoulette: () => void;
  onSelfHeal: () => void;
  onUpdateNetwork: (lossPct: number, latencyMs: number) => void;
  onReset: () => void;
  currentLossPct: number;
  currentLatencyMs: number;
  dropletStats: DropletStats | null;
  activeNodes: number;
  isProcessing: boolean;
  logs: ChaosLogItem[];
  onClearLogs: () => void;
}

export const ChaosConsole: React.FC<ChaosConsoleProps> = ({
  hasManifest = false,
  nodes,
  onKillNodes,
  onCorruptShard,
  onChaosRoulette,
  onSelfHeal,
  onUpdateNetwork,
  onReset,
  currentLossPct,
  currentLatencyMs,
  dropletStats,
  activeNodes,
  isProcessing,
  logs,
  onClearLogs,
}) => {
  const offlineCount = nodes.filter((n) => n.status === 'Offline').length;
  const corruptedCount = nodes.filter((n) => n.status === 'Degraded').length;
  const validShards = Math.max(0, 12 - offlineCount - corruptedCount);
  const validDataShards = nodes
    .slice(0, 8)
    .filter((n) => n.status !== 'Offline' && n.status !== 'Degraded').length;
  const parityRemaining = nodes
    .slice(8, 12)
    .filter((n) => n.status !== 'Offline' && n.status !== 'Degraded').length;
  const rawDataLossPct = ((8 - validDataShards) / 8) * 100;
  const invalidCount = offlineCount + corruptedCount;

  return (
    <div className="editorial-card rounded-2xl p-6 sm:p-7 space-y-5 reveal-on-scroll">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-[#1A1A1A] flex items-center gap-2">
          <Sliders className="w-4 h-4 text-[#4D8FB8]" />
          <span>Chaos &amp; Healing Controls</span>
        </h3>
        <span
          id="lab-shard-counter"
          className="font-mono-tech text-xs px-2.5 py-1 rounded-full border"
          style={{
            backgroundColor:
              validShards < 8 ? '#FAEAEA' : invalidCount > 0 ? '#FBF2E8' : '#EAF2EA',
            color:
              validShards < 8 ? '#B5363A' : invalidCount > 0 ? '#C8853A' : '#7A9E7E',
            borderColor:
              validShards < 8 ? '#E8AAAC' : invalidCount > 0 ? '#E8C89A' : '#B4CDB6',
          }}
        >
          Valid Shards: {validShards}/12
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2 text-[11px] font-mono-tech bg-[#FAF7F2] border border-[#E8E4DC] rounded-xl p-2.5">
        <div>
          <span className="text-[#6B6B6B] block text-[9px] uppercase">Faults (Off+Cor)</span>
          <span className={invalidCount > 4 ? 'text-[#B5363A] font-bold' : 'text-[#1A1A1A] font-semibold'}>
            {offlineCount}+{corruptedCount} = {invalidCount}
          </span>
        </div>
        <div>
          <span className="text-[#6B6B6B] block text-[9px] uppercase">Raw Data Loss</span>
          <span className={rawDataLossPct > 0 ? 'text-[#B5363A] font-semibold' : 'text-[#7A9E7E] font-semibold'}>
            {rawDataLossPct.toFixed(1)}%
          </span>
        </div>
        <div>
          <span className="text-[#6B6B6B] block text-[9px] uppercase">Parity Left</span>
          <span className={parityRemaining === 0 ? 'text-[#C8853A] font-semibold' : 'text-[#4D8FB8] font-semibold'}>
            {parityRemaining}/4
          </span>
        </div>
      </div>

      {validShards < 8 && (
        <div className="bg-[#FAEAEA] border border-[#B5363A] rounded-xl p-3 text-xs font-mono-tech font-bold text-[#B5363A] text-center">
          CRITICAL: RECONSTRUCTION NOT POSSIBLE ({validShards}/12 VALID SHARDS — BELOW k=8 THRESHOLD)
        </div>
      )}

      {!hasManifest && (
        <div className="bg-[#FAF7F2] border border-[#D4D0CA] rounded-xl p-2.5 text-[11px] font-mono-tech text-[#6B6B6B] text-center">
          Upload a file first to enable chaos, node kills, bit-rot, and self-healing controls.
        </div>
      )}

      {/* Prominent Judge Chaos Roulette Stress Trigger */}
      <button
        id="btn-chaos-roulette"
        type="button"
        onClick={onChaosRoulette}
        disabled={isProcessing || !hasManifest}
        className="w-full px-4 py-3.5 rounded-xl bg-gradient-to-r from-[#B5363A] to-[#C8853A] hover:opacity-95 text-white text-xs sm:text-sm font-semibold tracking-wide transition-all shadow-md active:scale-[0.99] flex items-center justify-center gap-2.5 disabled:opacity-45 disabled:cursor-not-allowed"
      >
        <Dices className="w-4 h-4" />
        <span>JUDGE CHAOS ROULETTE (MAX 4-FAULT STRESS)</span>
      </button>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          id="btn-kill-2"
          type="button"
          onClick={() => onKillNodes(2, false)}
          disabled={isProcessing || !hasManifest || activeNodes === 0}
          className="px-4 py-3 rounded-xl bg-[#FAEAEA] hover:bg-[#F5D8D8] border border-[#E8AAAC] text-[#B5363A] text-sm font-medium transition-all flex items-center justify-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed"
        >
          <ZapOff className="w-4 h-4" />
          <span>Kill 2 Nodes</span>
        </button>

        <button
          id="btn-kill-4"
          type="button"
          onClick={() => onKillNodes(4, false)}
          disabled={isProcessing || !hasManifest || activeNodes < 4}
          className="px-4 py-3 rounded-xl bg-[#FAEAEA] hover:bg-[#F5D8D8] border border-[#E8AAAC] text-[#B5363A] text-sm font-medium transition-all flex items-center justify-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed"
        >
          <Skull className="w-4 h-4" />
          <span>Kill 4 Nodes (Max)</span>
        </button>

        <button
          id="btn-corrupt-bit"
          type="button"
          onClick={() => {
            const online = nodes.filter((n) => n.status === 'Online');
            const target = online.length
              ? online[Math.floor(Math.random() * online.length)]
              : nodes[0];
            if (target) onCorruptShard(target.node_id);
          }}
          disabled={isProcessing || !hasManifest}
          className="px-4 py-3 rounded-xl bg-[#FBF2E8] hover:bg-[#F5E4CF] border border-[#E8C89A] text-[#C8853A] text-sm font-medium transition-all flex items-center justify-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed"
        >
          <ShieldAlert className="w-4 h-4" />
          <span>Bit-Rot (Blake3)</span>
        </button>

        <button
          id="btn-heal-mesh"
          type="button"
          onClick={onSelfHeal}
          disabled={isProcessing || !hasManifest}
          className="px-4 py-3 rounded-xl bg-[#EAF2EA] hover:bg-[#DCEAD8] border border-[#B4CDB6] text-[#7A9E7E] text-sm font-medium transition-all flex items-center justify-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed"
        >
          <Sparkles className="w-4 h-4" />
          <span>Auto-Heal to 12/12</span>
        </button>
      </div>

      <div className="pt-2 border-t border-[#E8E4DC] flex items-center justify-between gap-4">
        <div className="text-xs text-[#6B6B6B]">
          Packet Loss Sim:{' '}
          <span className="font-mono-tech font-medium text-[#1A1A1A]">{currentLossPct}%</span>
        </div>
        <input
          id="packet-loss-slider"
          type="range"
          min="0"
          max="40"
          step="5"
          value={currentLossPct}
          onChange={(e) => onUpdateNetwork(Number(e.target.value), currentLatencyMs)}
          className="w-36 accent-[#4D8FB8] cursor-pointer"
        />
        <button
          id="btn-reset-mesh"
          type="button"
          onClick={onReset}
          className="text-xs font-mono-tech uppercase tracking-wider text-[#6B6B6B] hover:text-[#1A1A1A] underline"
        >
          Reset
        </button>
      </div>

      {/* Live Fountain-Droplet Packet Stream Canvas */}
      <DropletCanvas packetLossPct={currentLossPct} dropletStats={dropletStats} />

      {/* War-Room Live Event Stream */}
      <EventTimeline logs={logs} onClearLogs={onClearLogs} />
    </div>
  );
};
