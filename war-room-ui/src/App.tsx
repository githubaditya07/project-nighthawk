import React, { useEffect, useRef, useState } from 'react';
import {
  ShieldCheck,
  QrCode,
  Volume2,
  VolumeX,
  LogOut,
  HardDrive,
  X,
  Copy,
  Smartphone,
  Sun,
  Moon,
} from 'lucide-react';
import { SystemSnapshot, NodeInfo, TelemetryEvent, DropletStats, VaultFileItem } from './types';
import { AuthScreen, AuthUser } from './features/auth/AuthScreen';
import { MediaVaultGallery } from './features/vault-gallery/MediaVaultGallery';
import { SyncTray } from './features/auto-sync/SyncTray';
import { useLocalFolderSync } from './features/auto-sync/useLocalFolderSync';
import { MeshLabView } from './features/mesh-topology/MeshLabView';
import { PlansAndQuotaView } from './features/billing/PlansAndQuotaView';
import { SecurityCenterModal } from './features/security/SecurityCenterModal';
import { NodeDrawer } from './components/NodeDrawer';
import { ChaosLogItem } from './components/ChaosConsole';
import {
  ensureAmbientBed,
  playTactileClick,
  playThunderStrike,
  playBitRotGlitch,
  playHealChime,
} from './utils/soundEngine';

const API_BASE = '';
const WS_URL =
  typeof window !== 'undefined'
    ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws/telemetry`
    : 'ws://localhost:8080/ws/telemetry';

type WorkspaceTab = 'vault' | 'mesh' | 'plans';

const formatQuotaShort = (bytes: number) => {
  if (bytes >= 1024 ** 4) return `${(bytes / 1024 ** 4).toFixed(1)} TB`;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
};

export const App: React.FC = () => {
  const [token, setToken] = useState<string | null>(() =>
    typeof window !== 'undefined' ? localStorage.getItem('nighthawk_token') : null
  );
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('vault');
  const [state, setState] = useState<SystemSnapshot | null>(null);
  const [vaultFiles, setVaultFiles] = useState<VaultFileItem[]>([]);
  const [selectedNode, setSelectedNode] = useState<NodeInfo | null>(null);
  const [logs, setLogs] = useState<ChaosLogItem[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [rejectedShardAlert, setRejectedShardAlert] = useState<string | null>(null);
  const [lastRecoveryMs, setLastRecoveryMs] = useState<number>(0);
  const [dropletStats, setDropletStats] = useState<DropletStats | null>(null);
  const [inspectRefreshKey, setInspectRefreshKey] = useState<number>(0);
  const [vaultRefreshKey, setVaultRefreshKey] = useState<number>(0);
  const [simProgress, setSimProgress] = useState<number | null>(null);
  const [simLabel, setSimLabel] = useState<string | null>(null);
  const [scrubberEnabled, setScrubberEnabled] = useState<boolean>(false);
  const [rainEnabled, setRainEnabled] = useState<boolean>(false);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const saved = localStorage.getItem('nighthawk_theme');
    if (saved === 'dark') return true;
    if (saved === 'light') return false;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', darkMode);
    }
    localStorage.setItem('nighthawk_theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  const [securityOpen, setSecurityOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [lanInfo, setLanInfo] = useState<{
    lan_ip: string;
    port: number;
    mobile_sync_url: string;
  } | null>(null);

  const [toast, setToast] = useState<{ message: string; color: string; visible: boolean }>({
    message: '',
    color: '#7A9E7E',
    visible: false,
  });
  const toastTimerRef = useRef<number | null>(null);
  const simTimerRef = useRef<number | null>(null);

  const showToast = (message: string, color = '#7A9E7E') => {
    setToast({ message, color, visible: true });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast((prev) => ({ ...prev, visible: false }));
    }, 3200);
  };

  const addLog = (item: ChaosLogItem) => {
    setLogs((prev) => [item, ...prev].slice(0, 120));
  };

  const startSimProgress = (label: string) => {
    if (simTimerRef.current) window.clearInterval(simTimerRef.current);
    setSimLabel(label);
    setSimProgress(12);
    simTimerRef.current = window.setInterval(() => {
      setSimProgress((prev) => (prev === null ? 12 : Math.min(92, prev + 10)));
    }, 180);
  };

  const finishSimProgress = (label?: string) => {
    if (simTimerRef.current) {
      window.clearInterval(simTimerRef.current);
      simTimerRef.current = null;
    }
    if (label) setSimLabel(label);
    setSimProgress(100);
  };

  // Validate stored JWT on mount
  useEffect(() => {
    const checkAuth = async () => {
      if (!token) {
        setAuthChecked(true);
        return;
      }
      try {
        const res = await fetch(`${API_BASE}/api/auth/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const usr: AuthUser = await res.json();
          setUser(usr);
          if (usr.email === 'mesh@nighthawk.io') {
            setActiveTab('mesh');
          } else if (usr.email === 'user1@nighthawk.io' || usr.email === 'user2@nighthawk.io') {
            setActiveTab('vault');
          }
        } else {
          localStorage.removeItem('nighthawk_token');
          setToken(null);
          setUser(null);
        }
      } catch {
        // keep token for transient offline
      } finally {
        setAuthChecked(true);
      }
    };
    checkAuth();
  }, [token]);

  const fetchVaultFiles = async () => {
    try {
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`${API_BASE}/api/vault`, { headers });
      if (res.ok) {
        setVaultFiles(await res.json());
      }
    } catch {
      // ignore transient network errors
    }
  };

  const fetchState = async () => {
    try {
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const [stateRes] = await Promise.all([
        fetch(`${API_BASE}/api/state`, { headers }),
        fetchVaultFiles(),
      ]);
      if (stateRes.ok) {
        const data: SystemSnapshot = await stateRes.json();
        setState(data);
        setSelectedNode((prev) =>
          prev ? data.nodes.find((n) => n.node_id === prev.node_id) || null : null
        );
      }
    } catch (err) {
      console.error('Failed to fetch state:', err);
    }
  };

  const refreshAll = async () => {
    await fetchState();
    setVaultRefreshKey((k) => k + 1);
    if (token) {
      const res = await fetch(`${API_BASE}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) setUser(await res.json());
    }
  };

  const folderSync = useLocalFolderSync({
    apiBase: API_BASE,
    token,
    userId: user?.id ?? null,
    vaultFiles,
    onRefreshAll: refreshAll,
    onToast: showToast,
  });

  useEffect(() => {
    if (token) fetchState();
  }, [token]);

  // Ambient rain audio toggle (0.70 gain when enabled)
  useEffect(() => {
    ensureAmbientBed(rainEnabled, rainEnabled);
  }, [rainEnabled]);

  // Live Telemetry WebSocket
  useEffect(() => {
    if (!token) return;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      ws = new WebSocket(WS_URL);
      ws.onmessage = (event) => {
        try {
          const telemetry: TelemetryEvent = JSON.parse(event.data);
          switch (telemetry.type) {
            case 'Log':
              addLog({
                id: `${Date.now()}-${Math.random()}`,
                timestamp: telemetry.payload.timestamp,
                level: telemetry.payload.level,
                code: telemetry.payload.code,
                message: telemetry.payload.message,
              });
              if (
                telemetry.payload.code === 'AUTO_SYNC_INGESTED' ||
                telemetry.payload.code === 'TRANSFER_STAGED_IN_MESH' ||
                telemetry.payload.code === 'TRANSFER_RECEIVED_AND_VERIFIED'
              ) {
                fetchState();
                setVaultRefreshKey((k) => k + 1);
                showToast(telemetry.payload.message, '#7A9E7E');
              }
              break;
            case 'CorruptedShardRejected':
              setRejectedShardAlert(
                `Node ${telemetry.payload.node_id} (Shard ${telemetry.payload.shard_id}) rejected: Blake3 mismatch (${telemetry.payload.actual_hash.slice(0, 12)}...)`
              );
              fetchState();
              setInspectRefreshKey((k) => k + 1);
              break;
            case 'IntegrityVerified':
              setLastRecoveryMs(Number(telemetry.payload.reconstruction_ms));
              finishSimProgress('RS(8,4) Reconstruction & Blake3 Verified');
              fetchState();
              break;
            case 'RedundancyRestored':
              setRejectedShardAlert(null);
              setLastRecoveryMs(Number(telemetry.payload.healing_ms));
              finishSimProgress('12/12 Autonomous Self-Healing Complete');
              fetchState();
              setInspectRefreshKey((k) => k + 1);
              break;
            case 'DropletProgress':
              setDropletStats(telemetry.payload);
              if (telemetry.payload.decoded) {
                finishSimProgress('Coded Droplet Transfer Complete');
              }
              break;
            case 'SystemReset':
              setRejectedShardAlert(null);
              setLastRecoveryMs(0);
              setDropletStats(null);
              setSelectedNode(null);
              setSimProgress(null);
              setSimLabel(null);
              fetchState();
              setInspectRefreshKey((k) => k + 1);
              break;
            default:
              fetchState();
              setVaultRefreshKey((k) => k + 1);
              break;
          }
        } catch {
          // ignore malformed event
        }
      };
      ws.onclose = () => {
        reconnectTimer = setTimeout(connect, 3000);
      };
    };

    connect();
    return () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, [token]);

  const handleOpenQr = async () => {
    setQrOpen(true);
    try {
      const res = await fetch(`${API_BASE}/api/network/lan-info`);
      if (res.ok) setLanInfo(await res.json());
    } catch {
      // ignore
    }
  };

  const ensureManifestActive = async (preferredId?: string) => {
    const targetId = preferredId || state?.manifest?.file_id || vaultFiles[0]?.file_id;
    if (!targetId) return false;
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${API_BASE}/api/vault/${targetId}/activate`, {
      method: 'POST',
      headers,
    });
    return res.ok;
  };

  const handleSelectVaultFile = async (fileId: string) => {
    setIsProcessing(true);
    try {
      const ok = await ensureManifestActive(fileId);
      if (ok) {
        await fetchState();
        setInspectRefreshKey((k) => k + 1);
        showToast('Loaded vault file into 12-node RS(8,4) mesh.', '#4D8FB8');
      } else {
        showToast('Failed to load file into mesh.', '#B5363A');
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleSeedDemoFromLab = async () => {
    setIsProcessing(true);
    try {
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`${API_BASE}/api/vault/seed-demo`, {
        method: 'POST',
        headers,
      });
      if (res.ok) {
        await refreshAll();
        setInspectRefreshKey((k) => k + 1);
        showToast('Seeded 6 sample photos into NIGHTHAWK Vault.', '#7A9E7E');
      } else {
        showToast('Failed to seed sample album.', '#B5363A');
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleSimulateDeadNodes = async (count: number) => {
    setIsProcessing(true);
    try {
      if (scrubberEnabled) {
        await fetch(`${API_BASE}/api/scrubber/toggle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: false }),
        }).catch(() => {});
        setScrubberEnabled(false);
      }
      const needsCleanMesh =
        !state?.manifest || state.nodes.some((n) => n.status !== 'Online');
      if (needsCleanMesh) {
        const ok = await ensureManifestActive();
        if (!ok) {
          showToast('Upload or seed a file first.', '#B5363A');
          return;
        }
      }
      const res = await fetch(`${API_BASE}/api/chaos/kill`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count, random: false }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Simulation failed' }));
        showToast(err.error || 'Simulation failed', '#B5363A');
        return;
      }
      await fetchState();
      setInspectRefreshKey((k) => k + 1);
      playThunderStrike(rainEnabled);
      showToast(
        count >= 5
          ? `Simulated ${count} dead nodes (<8/12 Mathematical Lockout active).`
          : `Simulated ${count} dead nodes (${12 - count}/12 surviving).`,
        count >= 5 ? '#B5363A' : '#C8853A'
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const handleSimulateCorrupt = async () => {
    setIsProcessing(true);
    try {
      if (scrubberEnabled) {
        await fetch(`${API_BASE}/api/scrubber/toggle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: false }),
        }).catch(() => {});
        setScrubberEnabled(false);
      }
      if (!state?.manifest) {
        const ok = await ensureManifestActive();
        if (!ok) {
          showToast('Upload or seed a file first.', '#B5363A');
          return;
        }
      }
      const res = await fetch(`${API_BASE}/api/chaos/corrupt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Corrupt simulation failed' }));
        showToast(err.error || 'Corrupt simulation failed', '#B5363A');
        return;
      }
      await fetchState();
      setInspectRefreshKey((k) => k + 1);
      playBitRotGlitch();
      showToast('Injected disk bit-rot on storage node.', '#C8853A');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleKillNodes = async (count: number, random: boolean, nodeIds?: number[]) => {
    setIsProcessing(true);
    try {
      if (!state?.manifest) {
        await ensureManifestActive();
      }
      const res = await fetch(`${API_BASE}/api/chaos/kill`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count, random, node_ids: nodeIds }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Kill failed' }));
        showToast(err.error || 'Kill failed', '#B5363A');
        return;
      }
      await fetchState();
      setInspectRefreshKey((k) => k + 1);
      playThunderStrike(rainEnabled);
      showToast(`Took ${count} node(s) offline.`, '#B5363A');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCorruptShard = async (nodeId: number) => {
    setIsProcessing(true);
    try {
      if (!state?.manifest) {
        await ensureManifestActive();
      }
      const res = await fetch(`${API_BASE}/api/chaos/corrupt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_id: nodeId }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Corrupt failed' }));
        showToast(err.error || 'Corrupt failed', '#B5363A');
        return;
      }
      await fetchState();
      setInspectRefreshKey((k) => k + 1);
      playBitRotGlitch();
      showToast(`Injected bit-rot on Node ${nodeId}.`, '#C8853A');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleChaosRoulette = async () => {
    setIsProcessing(true);
    try {
      if (!state?.manifest) {
        await ensureManifestActive();
      }
      const res = await fetch(`${API_BASE}/api/chaos/roulette`, { method: 'POST' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Chaos roulette failed' }));
        showToast(err.error || 'Chaos roulette failed', '#B5363A');
        return;
      }
      const data = await res.json();
      await fetchState();
      setInspectRefreshKey((k) => k + 1);
      playThunderStrike(rainEnabled);
      showToast(
        `CHAOS ROULETTE: Killed [${data.killed_nodes.join(',')}], corrupted N-${data.corrupted_node_id ?? '—'}!`,
        '#B5363A'
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const handleReconstruct = async () => {
    setIsProcessing(true);
    startSimProgress('Verifying Blake3 & Reconstructing GF(2^8) Matrix...');
    try {
      if (!state?.manifest) {
        await ensureManifestActive();
      }
      const res = await fetch(`${API_BASE}/api/reconstruct`, { method: 'POST' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Reconstruction impossible' }));
        setSimProgress(null);
        showToast(err.error || 'Reconstruction impossible', '#B5363A');
        return;
      }
      await fetchState();
      setInspectRefreshKey((k) => k + 1);
      finishSimProgress('RS(8,4) Reconstruction & Blake3 Verified');
      playHealChime(2, rainEnabled);
      showToast('RS(8,4) reconstruction complete & Blake3 verified!', '#7A9E7E');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleSelfHeal = async () => {
    setIsProcessing(true);
    startSimProgress('Regenerating Missing Shards...');
    try {
      if (!state?.manifest) {
        await ensureManifestActive();
      }
      const res = await fetch(`${API_BASE}/api/heal`, { method: 'POST' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Self-healing failed' }));
        setSimProgress(null);
        showToast(err.error || 'Self-healing failed', '#B5363A');
        return;
      }
      await fetchState();
      setInspectRefreshKey((k) => k + 1);
      finishSimProgress('12/12 Autonomous Self-Healing Complete');
      playHealChime(3, rainEnabled);
      showToast('Mesh restored back to 12/12 Online!', '#7A9E7E');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleUpdateNetwork = async (packet_loss_pct: number, latency_ms: number) => {
    await fetch(`${API_BASE}/api/chaos/network`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ packet_loss_pct, latency_ms }),
    });
    await fetchState();
  };

  const handleToggleScrubber = async () => {
    const res = await fetch(`${API_BASE}/api/scrubber/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !scrubberEnabled }),
    });
    if (res.ok) {
      const data = await res.json();
      setScrubberEnabled(Boolean(data.enabled));
      showToast(
        `15s Auto-Scrubber ${data.enabled ? 'Enabled' : 'Paused'}`,
        data.enabled ? '#7A9E7E' : '#C8853A'
      );
    }
  };

  const handleReset = async () => {
    setIsProcessing(true);
    try {
      await fetch(`${API_BASE}/api/system/reset`, { method: 'POST' });
      await refreshAll();
      setInspectRefreshKey((k) => k + 1);
      showToast('Mesh reset to clean 12/12 state.', '#4D8FB8');
    } finally {
      setIsProcessing(false);
    }
  };

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-[#F5F0E8] flex items-center justify-center text-sm font-mono-tech text-[#6B6B6B]">
        Initializing NIGHTHAWK Mesh...
      </div>
    );
  }

  if (!token || !user) {
    return (
      <AuthScreen
        apiBase={API_BASE}
        onAuthenticated={(tok, usr) => {
          localStorage.setItem('nighthawk_token', tok);
          setToken(tok);
          setUser(usr);
          if (usr.email === 'mesh@nighthawk.io') {
            setActiveTab('mesh');
          } else {
            setActiveTab('vault');
          }
        }}
      />
    );
  }

  if (!state) {
    return (
      <div className="min-h-screen bg-[#F5F0E8] flex flex-col items-center justify-center gap-3">
        <div className="w-8 h-8 rounded-full border-2 border-[#4D8FB8] border-t-transparent animate-spin" />
        <div className="text-sm font-mono-tech text-[#6B6B6B]">
          Connecting to NIGHTHAWK RS(8,4) Gateway...
        </div>
      </div>
    );
  }

  const offlineCount = state.nodes.filter((n) => n.status === 'Offline').length;
  const corruptedCount = state.nodes.filter((n) => n.status === 'Degraded').length;
  const validShards = Math.max(0, 12 - offlineCount - corruptedCount);

  const meshStatusBadge =
    validShards === 12
      ? { text: '12/12 MESH ONLINE', bg: '#EAF2EA', border: '#B4CDB6', color: '#7A9E7E' }
      : validShards >= 8
      ? { text: `${validShards}/12 DEGRADED`, bg: '#FBF2E8', border: '#E8C89A', color: '#C8853A' }
      : { text: 'UNRECOVERABLE (<8)', bg: '#FAEAEA', border: '#E8AAAC', color: '#B5363A' };

  const selectedShard = state.manifest?.shards.find((s) => s.node_id === selectedNode?.node_id);

  return (
    <div className="min-h-screen bg-[#F5F0E8] text-[#1A1A1A] flex flex-col">
      {/* Toast Notification */}
      <div
        className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-5 py-2.5 rounded-full bg-[#1A1A1A] text-[#FAF7F2] text-xs font-medium shadow-xl transition-all duration-300 flex items-center gap-2 ${
          toast.visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4 pointer-events-none'
        }`}
      >
        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: toast.color }} />
        <span>{toast.message}</span>
      </div>

      {/* Slim Single-Row Top Header (64px) */}
      <header className="h-16 sticky top-0 z-40 bg-[#FFFFFF]/90 backdrop-blur-md border-b border-[#E8E4DC] px-4 sm:px-6">
        <div className="max-w-[1440px] mx-auto h-full flex items-center justify-between gap-3">
          {/* Left: Brand + Mesh Status Pill */}
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-[#1A1A1A] text-[#FAF7F2] flex items-center justify-center font-bold text-xs">
                NH
              </div>
              <span className="font-semibold tracking-tight text-sm sm:text-base text-[#1A1A1A]">
                NIGHTHAWK
              </span>
            </div>
            <span
              className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-mono-tech font-semibold border"
              style={{
                backgroundColor: meshStatusBadge.bg,
                borderColor: meshStatusBadge.border,
                color: meshStatusBadge.color,
              }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full animate-pulse"
                style={{ backgroundColor: meshStatusBadge.color }}
              />
              {meshStatusBadge.text}
            </span>
          </div>

          {/* Center: Segmented Tab Switcher (Middleman locked to Mesh Lab) */}
          {user.email === 'mesh@nighthawk.io' ? (
            <div className="px-4 py-1.5 rounded-full bg-[#1A1A1A] text-[#FAF7F2] text-xs font-medium">
              Mesh Lab &middot; Middleman Operator (Zero-Trust)
            </div>
          ) : (
            <nav className="flex items-center gap-1 p-1 rounded-full bg-[#F5F0E8] border border-[#E8E4DC] text-xs font-medium">
              {(
                [
                  { id: 'vault', label: 'Vault' },
                  { id: 'mesh', label: 'Mesh Lab' },
                  { id: 'plans', label: 'Plans & Quota' },
                ] as { id: WorkspaceTab; label: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    playTactileClick();
                    setActiveTab(tab.id);
                  }}
                  className={`px-3.5 py-1.5 rounded-full transition-all ${
                    activeTab === tab.id
                      ? 'bg-[#1A1A1A] text-[#FAF7F2] shadow-sm'
                      : 'text-[#6B6B6B] hover:text-[#1A1A1A]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </nav>
          )}

          {/* Right: Quota Pill, Phone QR, Security Shield, Rain Toggle, User Logout */}
          <div className="flex items-center gap-2">
            {user.email !== 'mesh@nighthawk.io' && (
              <button
                type="button"
                onClick={() => setActiveTab('plans')}
                className="hidden lg:inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#FAF7F2] border border-[#E8E4DC] hover:border-[#7BAFD4] text-[11px] font-mono-tech text-[#1A1A1A] transition-colors"
                title="View Storage Quota & Plans"
              >
                <HardDrive className="w-3.5 h-3.5 text-[#4D8FB8]" />
                <span>
                  {formatQuotaShort(state.logical_used_bytes)} / {formatQuotaShort(state.storage_limit_bytes)}
                </span>
                <span className="w-10 h-1.5 rounded-full bg-[#E8E4DC] overflow-hidden">
                  <span
                    className="block h-full bg-gradient-to-r from-[#4D8FB8] to-[#7A9E7E] rounded-full"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.max(
                          4,
                          (state.logical_used_bytes / Math.max(1, state.storage_limit_bytes)) * 100
                        )
                      )}%`,
                    }}
                  />
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={handleOpenQr}
              className="px-2.5 py-1.5 rounded-full bg-[#FAF7F2] border border-[#E8E4DC] hover:border-[#7BAFD4] text-xs font-medium flex items-center gap-1.5"
              title="LAN Phone QR Sync"
            >
              <QrCode className="w-3.5 h-3.5 text-[#4D8FB8]" />
              <span className="hidden md:inline">Phone QR</span>
            </button>

            <button
              type="button"
              onClick={() => setSecurityOpen(true)}
              className="p-2 rounded-full bg-[#EAF2EA] border border-[#B4CDB6] text-[#7A9E7E] hover:bg-[#DCEAD8]"
              title="Privacy & Security Center"
            >
              <ShieldCheck className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                playTactileClick();
                setDarkMode((d) => !d);
              }}
              className="p-2 rounded-full bg-[#FAF7F2] border border-[#E8E4DC] hover:border-[#7BAFD4] transition-colors"
              title={darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            >
              {darkMode ? (
                <Sun className="w-4 h-4 text-[#C8853A]" />
              ) : (
                <Moon className="w-4 h-4 text-[#6B6B6B]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setRainEnabled((r) => !r)}
              className="p-2 rounded-full bg-[#FAF7F2] border border-[#E8E4DC] hover:border-[#7BAFD4]"
              title={rainEnabled ? 'Mute Ambient Rain' : 'Play Ambient Rain'}
            >
              {rainEnabled ? (
                <Volume2 className="w-4 h-4 text-[#4D8FB8]" />
              ) : (
                <VolumeX className="w-4 h-4 text-[#6B6B6B]" />
              )}
            </button>

            <div className="flex items-center gap-1.5 pl-1 border-l border-[#E8E4DC]">
              <span className="hidden xl:inline text-xs font-medium text-[#2D2D2D] max-w-[110px] truncate">
                {user.display_name}
              </span>
              <button
                type="button"
                onClick={() => {
                  localStorage.removeItem('nighthawk_token');
                  setToken(null);
                  setUser(null);
                }}
                className="p-2 rounded-full bg-[#FAF7F2] border border-[#E8E4DC] hover:bg-[#FAEAEA] hover:text-[#B5363A]"
                title={`Sign out (${user.email})`}
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Active Workspace */}
      <main className="flex-1">
        {activeTab === 'vault' && (
          <>
            <MediaVaultGallery
              apiBase={API_BASE}
              token={token}
              userEmail={user.email}
              snapshot={state}
              refreshKey={vaultRefreshKey}
              connectedFolderName={folderSync.folderName}
              isWatchingFolder={folderSync.isWatching}
              onConnectLocalFolder={folderSync.connectFolder}
              onRefreshAll={refreshAll}
              onToast={showToast}
            />
            <SyncTray
              folderName={folderSync.folderName}
              isWatching={folderSync.isWatching}
              isSyncing={folderSync.isSyncing}
              syncProgress={folderSync.syncProgress}
              syncLabel={folderSync.syncLabel}
              simProgress={simProgress}
              simLabel={simLabel}
              syncedCount={folderSync.syncedCount}
              totalFiles={vaultFiles.length}
              lastScanAt={folderSync.lastScanAt}
              stripExif={folderSync.stripExif}
              onToggleStripExif={folderSync.setStripExif}
              onConnectFolder={folderSync.connectFolder}
              onSyncNow={folderSync.syncNow}
              onDisconnectFolder={folderSync.disconnectFolder}
              fallbackInputRef={folderSync.fallbackInputRef}
              onFallbackFiles={folderSync.handleFallbackFiles}
            />
          </>
        )}

        {activeTab === 'mesh' && (
          <MeshLabView
            apiBase={API_BASE}
            token={token}
            userEmail={user.email}
            snapshot={state}
            vaultFiles={vaultFiles}
            logs={logs}
            dropletStats={dropletStats}
            isProcessing={isProcessing}
            inspectRefreshKey={inspectRefreshKey}
            lastRecoveryMs={lastRecoveryMs}
            rejectedShardAlert={rejectedShardAlert}
            simProgress={simProgress}
            simLabel={simLabel}
            scrubberEnabled={scrubberEnabled}
            onToggleScrubber={handleToggleScrubber}
            onSelectNode={(n) => setSelectedNode(n)}
            onSelectVaultFile={handleSelectVaultFile}
            onSeedDemo={handleSeedDemoFromLab}
            onSimulateDeadNodes={handleSimulateDeadNodes}
            onSimulateCorrupt={handleSimulateCorrupt}
            onKillNodes={handleKillNodes}
            onCorruptShard={handleCorruptShard}
            onChaosRoulette={handleChaosRoulette}
            onReconstruct={handleReconstruct}
            onSelfHeal={handleSelfHeal}
            onUpdateNetwork={handleUpdateNetwork}
            onReset={handleReset}
            onDownload={() => window.open(`${API_BASE}/api/download`, '_blank')}
            onDownloadDegraded={() => window.open(`${API_BASE}/api/download/degraded`, '_blank')}
            onExportCsv={() => window.open(`${API_BASE}/api/benchmarks/export`, '_blank')}
            onClearLogs={() => setLogs([])}
          />
        )}

        {activeTab === 'plans' && (
          <PlansAndQuotaView
            apiBase={API_BASE}
            token={token}
            snapshot={state}
            onPlanUpdated={refreshAll}
            onToast={showToast}
          />
        )}
      </main>

      {/* Node Inspector Slide-Over Drawer */}
      <NodeDrawer
        hasManifest={Boolean(state.manifest)}
        node={selectedNode}
        shard={selectedShard}
        apiBase={API_BASE}
        refreshTrigger={inspectRefreshKey}
        onClose={() => setSelectedNode(null)}
        onCorruptNode={(id) => handleCorruptShard(id)}
        onKillNode={(id) => handleKillNodes(1, false, [id])}
        onHealMesh={handleSelfHeal}
      />

      {/* Security & Privacy Audit Center Modal */}
      <SecurityCenterModal
        open={securityOpen}
        apiBase={API_BASE}
        token={token}
        onClose={() => setSecurityOpen(false)}
        onToast={showToast}
      />

      {/* Phone QR Sync Modal */}
      {qrOpen && (
        <div
          className="fixed inset-0 z-50 bg-[#1A1A1A]/40 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setQrOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-[#FFFFFF] border border-[#E8E4DC] rounded-3xl p-6 shadow-2xl space-y-4 text-center"
          >
            <div className="flex items-center justify-between border-b border-[#E8E4DC] pb-3">
              <span className="font-semibold text-sm flex items-center gap-1.5">
                <Smartphone className="w-4 h-4 text-[#4D8FB8]" /> LAN Phone QR Sync
              </span>
              <button
                type="button"
                onClick={() => setQrOpen(false)}
                className="p-1.5 rounded-xl bg-[#FAF7F2] border border-[#D4D0CA]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {lanInfo ? (
              (() => {
                const syncUrlWithToken = token
                  ? `${lanInfo.mobile_sync_url}?token=${encodeURIComponent(token)}`
                  : lanInfo.mobile_sync_url;
                return (
                  <>
                    <img
                      src={`https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(syncUrlWithToken)}`}
                      alt="Phone Sync QR"
                      className="w-44 h-44 mx-auto rounded-2xl border border-[#E8E4DC] p-2 bg-white"
                    />
                    <div className="text-[11px] font-mono-tech break-all bg-[#FAF7F2] p-2.5 rounded-xl border border-[#E8E4DC] max-h-20 overflow-y-auto">
                      {syncUrlWithToken}
                    </div>
                    <p className="text-[11px] text-[#6B6B6B] leading-relaxed">
                      Scan with your phone camera (on the same Wi-Fi/hotspot or public HTTPS URL) to upload photos directly into <strong>{user.email}</strong>&apos;s Vault.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(syncUrlWithToken);
                        showToast('Copied authenticated Mobile Sync URL!', '#7A9E7E');
                      }}
                      className="w-full py-2 rounded-xl bg-[#1A1A1A] text-white text-xs font-semibold flex items-center justify-center gap-1.5"
                    >
                      <Copy className="w-3.5 h-3.5" /> Copy Sync Link
                    </button>
                  </>
                );
              })()
            ) : (
              <div className="py-8 text-xs text-[#6B6B6B]">Detecting LAN interface...</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
