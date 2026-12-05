import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Terminal, Radio, Trash2 } from 'lucide-react';

export interface LogItem {
  id: string;
  timestamp: string;
  level: string;
  code: string;
  message: string;
}

interface EventTimelineProps {
  logs: LogItem[];
  onClearLogs: () => void;
}

type EventFilter = 'ALL' | 'CHAOS' | 'RECOVERY' | 'CRYPTO';

const classifyEvent = (log: LogItem): EventFilter => {
  const c = (log.code || '').toUpperCase();
  if (
    c.includes('CHAOS') ||
    c.includes('OFFLINE') ||
    c.includes('DEGRADED') ||
    c.includes('BIT_ROT') ||
    c.includes('PACKET_LOSS') ||
    c.includes('ROULETTE')
  ) {
    return 'CHAOS';
  }
  if (
    c.includes('HEAL') ||
    c.includes('RECONSTRUCT') ||
    c.includes('REGENERAT') ||
    c.includes('RESTORED') ||
    c.includes('REVIVED')
  ) {
    return 'RECOVERY';
  }
  if (
    c.includes('BLAKE3') ||
    c.includes('INTEGRITY') ||
    c.includes('MERKLE') ||
    c.includes('CORRUPT') ||
    c.includes('ENCODED')
  ) {
    return 'CRYPTO';
  }
  return 'ALL';
};

const formatMsTimestamp = (ts: string) => {
  if (ts.includes('T')) {
    const timePart = ts.split('T')[1].replace('Z', '');
    return timePart.slice(0, 12);
  }
  return ts;
};

export const EventTimeline: React.FC<EventTimelineProps> = ({ logs, onClearLogs }) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<EventFilter>('ALL');

  const filteredLogs = useMemo(() => {
    if (filter === 'ALL') return logs;
    return logs.filter((log) => classifyEvent(log) === filter);
  }, [logs, filter]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [filteredLogs.length]);

  const getLevelStyle = (level: string) => {
    switch (level.toUpperCase()) {
      case 'ERROR':
        return 'text-[#B5363A] bg-[#FAEAEA] border-[#E8AAAC]';
      case 'WARN':
        return 'text-[#C8853A] bg-[#FBF2E8] border-[#E8C89A]';
      case 'SUCCESS':
        return 'text-[#7A9E7E] bg-[#EAF2EA] border-[#B4CDB6]';
      default:
        return 'text-[#4D8FB8] bg-[#EAF3F9] border-[#B8D4E8]';
    }
  };

  const filters: EventFilter[] = ['ALL', 'CHAOS', 'RECOVERY', 'CRYPTO'];

  return (
    <div className="bg-[#F5F0E8] border border-[#E8E4DC] rounded-xl p-4 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#E8E4DC]">
        <div className="flex items-center gap-2">
          <Terminal className="w-3.5 h-3.5 text-[#4D8FB8]" />
          <span className="text-[11px] font-mono-tech uppercase tracking-wider font-semibold text-[#1A1A1A]">
            War-Room Live Event Stream
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EAF2EA] border border-[#B4CDB6] text-[9px] font-mono-tech font-semibold text-[#7A9E7E]">
            <Radio className="w-2.5 h-2.5 animate-pulse" /> LIVE STREAMING
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[10px] font-mono-tech text-[#6B6B6B]">
            {filteredLogs.length}/{logs.length}
          </span>
          <button
            type="button"
            onClick={onClearLogs}
            className="inline-flex items-center gap-1 text-[10px] font-mono-tech text-[#6B6B6B] hover:text-[#1A1A1A] px-2 py-0.5 rounded-md bg-[#FAF7F2] border border-[#E8E4DC] transition-colors"
          >
            <Trash2 className="w-2.5 h-2.5" /> Clear Log
          </button>
        </div>
      </div>

      {/* Filter Pills */}
      <div className="flex flex-wrap items-center gap-1.5">
        {filters.map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono-tech font-semibold border transition-all ${
              filter === f
                ? 'bg-[#1A1A1A] text-[#FAF7F2] border-[#1A1A1A]'
                : 'bg-[#FAF7F2] text-[#6B6B6B] border-[#E8E4DC] hover:text-[#1A1A1A]'
            }`}
          >
            {f}
          </button>
        ))}
      </div>

      {/* Event Stream List */}
      <div
        id="event-log"
        ref={scrollRef}
        className="max-h-52 overflow-y-auto bg-[#FAF7F2] rounded-xl p-3 font-mono-tech text-xs space-y-2 border border-[#E8E4DC]"
      >
        {filteredLogs.length === 0 ? (
          <div className="text-[#6B6B6B] text-center py-6 italic text-[11px]">
            {logs.length === 0
              ? '12/12 nodes ready — awaiting live /ws/telemetry stream...'
              : `No ${filter} events recorded yet.`}
          </div>
        ) : (
          filteredLogs.slice(0, 40).map((log) => (
            <div
              key={log.id}
              className="flex items-start gap-2 text-[11px] leading-relaxed pb-1.5 border-b border-[#E8E4DC]/70 last:border-b-0 min-w-0"
            >
              <span className="text-[#6B6B6B] text-[10px] shrink-0 select-none">
                [{formatMsTimestamp(log.timestamp)}]
              </span>
              <span
                className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase shrink-0 ${getLevelStyle(
                  log.level
                )}`}
              >
                {log.code || log.level}
              </span>
              <span className="text-[#2D2D2D] break-words min-w-0">{log.message}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
