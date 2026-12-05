import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { DropletStats } from '../types';

interface DropletCanvasProps {
  packetLossPct: number;
  dropletStats: DropletStats | null;
}

export const DropletCanvas: React.FC<DropletCanvasProps> = ({ packetLossPct, dropletStats }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lossRef = useRef(packetLossPct);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const [autoStats, setAutoStats] = useState<DropletStats | null>(null);

  useEffect(() => {
    lossRef.current = packetLossPct;
    if (packetLossPct > 0) {
      setPaused(false);
    } else {
      setAutoStats(null);
    }
  }, [packetLossPct]);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  // Automatic continuous coded-droplet stream loop whenever packetLossPct > 0
  useEffect(() => {
    if (packetLossPct <= 0 || paused) return;

    const runTick = () => {
      const baseSent = 40;
      const lossRatio = Math.min(0.6, Math.max(0, packetLossPct / 100));
      const lost = Math.round(baseSent * lossRatio);
      const received = Math.max(0, baseSent - lost);
      setAutoStats({
        packet_loss_pct: packetLossPct,
        sent_droplets: baseSent,
        lost_droplets: lost,
        received_droplets: received,
        decoded: true,
      });
    };

    runTick();
    const timer = window.setInterval(runTick, 1200);
    return () => window.clearInterval(timer);
  }, [packetLossPct, paused]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const droplets = Array.from({ length: 20 }, () => ({
      x: Math.random() * 320,
      y: 10 + Math.random() * 28,
      vx: 1.5 + Math.random() * 1.1,
      lost: false,
      recovered: Math.random() < 0.25,
      sparkLife: 0,
    }));

    let rafId = 0;
    const animate = () => {
      rafId = requestAnimationFrame(animate);
      if (pausedRef.current) return;

      const w = canvas.clientWidth || 300;
      const h = canvas.clientHeight || 48;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.clearRect(0, 0, w, h);

      ctx.strokeStyle = 'rgba(212,208,202,0.55)';
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(12, h / 2);
      ctx.lineTo(w - 12, h / 2);
      ctx.stroke();
      ctx.setLineDash([]);

      droplets.forEach((p) => {
        if (p.sparkLife > 0) {
          p.sparkLife -= 0.04;
          for (let k = 0; k < 5; k++) {
            const ang = (k / 5) * Math.PI * 2 + p.sparkLife * 5;
            const r = (1 - p.sparkLife) * 11;
            ctx.fillStyle = `rgba(181, 54, 58, ${Math.max(0, p.sparkLife)})`;
            ctx.beginPath();
            ctx.arc(p.x + Math.cos(ang) * r, p.y + Math.sin(ang) * r, 2.2, 0, Math.PI * 2);
            ctx.fill();
          }
          if (p.sparkLife <= 0) {
            p.x = 6;
            p.y = 10 + Math.random() * (h - 20);
            p.lost = false;
            p.recovered = true;
          }
          return;
        }

        p.x += p.vx;
        if (!p.lost && p.x > w * 0.42 && p.x < w * 0.56 && Math.random() * 100 < lossRef.current * 0.25) {
          p.lost = true;
          p.sparkLife = 1.0;
          return;
        }
        if (p.x > w - 8) {
          p.x = 6;
          p.y = 10 + Math.random() * (h - 20);
          p.recovered = false;
        }
        ctx.fillStyle = p.recovered && lossRef.current > 0 ? '#7A9E7E' : '#7BAFD4';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3.2, 0, Math.PI * 2);
        ctx.fill();
      });
    };

    animate();
    return () => cancelAnimationFrame(rafId);
  }, []);

  const activeStats = dropletStats || autoStats;
  const rawPct = activeStats
    ? activeStats.decoded
      ? 100
      : (activeStats.received_droplets / Math.max(1, activeStats.sent_droplets)) * 100
    : packetLossPct > 0
    ? 100
    : 0;
  const deliveryPct = Math.min(100, Math.max(0, Math.round(rawPct)));

  return (
    <div className="bg-[#F5F0E8] border border-[#E8E4DC] rounded-xl p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-tech text-[#6B6B6B]">
        <span>FOUNTAIN-DROPLET STREAM (XOR LT)</span>
        <div className="flex items-center gap-2">
          <span style={{ color: packetLossPct >= 20 ? '#B5363A' : '#4D8FB8' }}>
            {packetLossPct === 0
              ? activeStats
                ? `0% Loss · ${activeStats.received_droplets}/${activeStats.sent_droplets} Rx`
                : '0% Loss · Nominal'
              : `${packetLossPct}% Loss · ${activeStats ? `${activeStats.lost_droplets} Dropped / ${activeStats.received_droplets} Rx` : 'XOR Recovery Active'}`}
          </span>
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#FAF7F2] border border-[#E8E4DC] text-[10px] text-[#1A1A1A] hover:border-[#7BAFD4]"
            title={paused ? 'Resume droplet simulation' : 'Pause droplet simulation'}
          >
            {paused ? <Play className="w-2.5 h-2.5" /> : <Pause className="w-2.5 h-2.5" />}
            {paused ? 'Paused' : 'Auto'}
          </button>
        </div>
      </div>

      <canvas
        ref={canvasRef}
        id="droplet-canvas"
        className="w-full h-12 rounded-lg bg-[#FAF7F2] border border-[#E8E4DC] block"
      />

      {activeStats && (
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[10px] font-mono-tech text-[#6B6B6B]">
            <span>{activeStats.decoded ? 'Coded Delivery Complete' : 'Streaming Coded Droplets'}</span>
            <span className="text-[#7A9E7E] font-semibold">{deliveryPct}%</span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-[#E8E4DC] overflow-hidden">
            <div
              className="h-full rounded-full bg-[#7A9E7E] transition-all duration-300"
              style={{ width: `${deliveryPct}%` }}
            />
          </div>
        </div>
      )}
    </div>
  );
};
