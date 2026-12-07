import React, { useState } from 'react';
import { GitBranch, ShieldCheck, AlertTriangle } from 'lucide-react';

interface MerkleProofVisualizerProps {
  nodes: { status: string }[];
  merkleRoot?: string;
}

export const MerkleProofVisualizer: React.FC<MerkleProofVisualizerProps> = ({
  nodes,
  merkleRoot,
}) => {
  const [selectedLeaf, setSelectedLeaf] = useState<number>(0);

  const siblingIndex = selectedLeaf % 2 === 0 ? selectedLeaf + 1 : selectedLeaf - 1;
  const pairIndex = Math.floor(selectedLeaf / 2);
  const parentSiblingPair = pairIndex % 2 === 0 ? pairIndex + 1 : pairIndex - 1;
  const selectedNode = nodes[selectedLeaf];
  const isSelectedValid = selectedNode?.status === 'Online';

  return (
    <div className="editorial-card rounded-2xl p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8E4DC] pb-2.5">
        <div className="flex items-center gap-2">
          <GitBranch className="w-4 h-4 text-[#7A9E7E]" />
          <span className="text-xs font-semibold uppercase tracking-wider text-[#1A1A1A]">
            12-Leaf Merkle Tree Proof Visualizer
          </span>
        </div>
        <span className="text-[11px] font-mono-tech text-[#6B6B6B] truncate max-w-[220px]" title={merkleRoot}>
          Root: {merkleRoot ? `${merkleRoot.slice(0, 14)}…` : 'Awaiting file'}
        </span>
      </div>

      {/* 12 Shard Leaves */}
      <div className="grid grid-cols-6 sm:grid-cols-12 gap-1.5">
        {Array.from({ length: 12 }).map((_, idx) => {
          const n = nodes[idx];
          const status = n?.status ?? 'Offline';
          const isSelected = idx === selectedLeaf;
          const isSibling = idx === siblingIndex;
          const label = idx < 8 ? `D${idx}` : `P${idx - 8}`;

          let colorCls =
            status === 'Online'
              ? 'bg-[#EAF2EA] border-[#B4CDB6] text-[#7A9E7E]'
              : status === 'Degraded'
              ? 'bg-[#FBF2E8] border-[#E8C89A] text-[#C8853A]'
              : 'bg-[#FAEAEA] border-[#E8AAAC] text-[#B5363A]';

          if (isSelected) {
            colorCls += ' ring-2 ring-[#4D8FB8] border-[#4D8FB8]';
          } else if (isSibling) {
            colorCls += ' ring-1 ring-[#C8853A]';
          }

          return (
            <button
              key={idx}
              type="button"
              onClick={() => setSelectedLeaf(idx)}
              className={`px-1.5 py-2 rounded-lg border text-[11px] font-mono-tech font-semibold transition-all ${colorCls}`}
              title={`Shard ${label} (${status})`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* Proof Path Summary */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-[#FAF7F2] border border-[#E8E4DC] rounded-xl px-3 py-2">
        <div className="flex items-center gap-2">
          {isSelectedValid ? (
            <ShieldCheck className="w-4 h-4 text-[#7A9E7E] shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-[#B5363A] shrink-0" />
          )}
          <span className="text-[#1A1A1A] font-mono-tech text-[11px]">
            Leaf{' '}
            <strong className="text-[#4D8FB8]">
              {selectedLeaf < 8 ? `D${selectedLeaf}` : `P${selectedLeaf - 8}`}
            </strong>{' '}
            &rarr; Sibling{' '}
            <strong className="text-[#C8853A]">
              {siblingIndex < 8 ? `D${siblingIndex}` : `P${siblingIndex - 8}`}
            </strong>{' '}
            &rarr; Pair #{pairIndex} + Pair #{parentSiblingPair} &rarr;{' '}
            <strong className={isSelectedValid ? 'text-[#7A9E7E]' : 'text-[#B5363A]'}>
              Merkle Root
            </strong>
          </span>
        </div>
        <span
          className={`text-[10px] font-mono-tech font-semibold px-2 py-0.5 rounded-full border ${
            isSelectedValid
              ? 'bg-[#EAF2EA] border-[#B4CDB6] text-[#7A9E7E]'
              : 'bg-[#FAEAEA] border-[#E8AAAC] text-[#B5363A]'
          }`}
        >
          {selectedNode?.status ?? 'Offline'}
        </span>
      </div>
    </div>
  );
};
