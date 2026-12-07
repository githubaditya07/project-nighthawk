import React, { useEffect, useState } from 'react';
import { ShieldCheck, X, Lock, EyeOff, KeyRound, Link2, Trash2, RefreshCw } from 'lucide-react';

interface AuditRow {
  id: number;
  event_type: string;
  severity: string;
  details: string;
  created_at: string;
}

interface ShareLinkItem {
  token: string;
  file_id: string;
  expires_at: string | null;
  max_views: number | null;
  current_views: number;
  revoked: number;
  created_at: string;
}

interface SecurityCenterModalProps {
  open: boolean;
  apiBase: string;
  token: string;
  onClose: () => void;
  onToast: (msg: string, color?: string) => void;
}

export const SecurityCenterModal: React.FC<SecurityCenterModalProps> = ({
  open,
  apiBase,
  token,
  onClose,
  onToast,
}) => {
  const [logs, setLogs] = useState<AuditRow[]>([]);
  const [links, setLinks] = useState<ShareLinkItem[]>([]);
  const [loading, setLoading] = useState(false);

  const loadData = async () => {
    setLoading(true);
    try {
      const [logsRes, linksRes] = await Promise.all([
        fetch(`${apiBase}/api/security/audit-logs`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        fetch(`${apiBase}/api/share/links`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
      ]);
      if (logsRes.ok) setLogs(await logsRes.json());
      if (linksRes.ok) setLinks(await linksRes.json());
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) loadData();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleRevoke = async (tok: string) => {
    try {
      const res = await fetch(`${apiBase}/api/share/${tok}/revoke`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        onToast('Share link revoked immediately.', '#C8853A');
        loadData();
      }
    } catch {
      onToast('Failed to revoke share link', '#B5363A');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#1A1A1A]/40 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[85vh] bg-[#FFFFFF] border border-[#E8E4DC] rounded-3xl p-6 shadow-2xl flex flex-col gap-5 overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-[#E8E4DC] pb-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-[#EAF2EA] border border-[#B4CDB6] text-[#7A9E7E]">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-semibold text-base text-[#1A1A1A]">
                Privacy &amp; Security Audit Center
              </h2>
              <p className="text-[11px] font-mono-tech text-[#6B6B6B]">
                SQLite Audit Trail &middot; Active Protections &middot; Capability Links
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadData}
              className="p-2 rounded-xl bg-[#FAF7F2] border border-[#E8E4DC] hover:border-[#7BAFD4]"
              title="Refresh logs"
            >
              <RefreshCw className={`w-4 h-4 text-[#4D8FB8] ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-[#FAF7F2] border border-[#D4D0CA] hover:bg-[#1A1A1A] hover:text-white transition-colors"
              aria-label="Close Security Center"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="overflow-y-auto space-y-5 pr-1">
          {/* Active Protections */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="bg-[#EAF2EA] border border-[#B4CDB6] rounded-xl p-3 space-y-1">
              <Lock className="w-4 h-4 text-[#7A9E7E]" />
              <div className="font-semibold text-[#1A1A1A]">Client E2EE</div>
              <div className="text-[10px] font-mono-tech text-[#7A9E7E]">AES-256-GCM</div>
            </div>
            <div className="bg-[#EAF3F9] border border-[#B8D4E8] rounded-xl p-3 space-y-1">
              <EyeOff className="w-4 h-4 text-[#4D8FB8]" />
              <div className="font-semibold text-[#1A1A1A]">EXIF Stripper</div>
              <div className="text-[10px] font-mono-tech text-[#4D8FB8]">Auto JPEG/PNG</div>
            </div>
            <div className="bg-[#FBF2E8] border border-[#E8C89A] rounded-xl p-3 space-y-1">
              <KeyRound className="w-4 h-4 text-[#C8853A]" />
              <div className="font-semibold text-[#1A1A1A]">Argon2id Auth</div>
              <div className="text-[10px] font-mono-tech text-[#C8853A]">JWT + Safe PIN</div>
            </div>
            <div className="bg-[#FAF7F2] border border-[#E8E4DC] rounded-xl p-3 space-y-1">
              <ShieldCheck className="w-4 h-4 text-[#1A1A1A]" />
              <div className="font-semibold text-[#1A1A1A]">RS(8,4)+Blake3</div>
              <div className="text-[10px] font-mono-tech text-[#6B6B6B]">15s Scrubber</div>
            </div>
          </div>

          {/* Active Share Links */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[#1A1A1A] flex items-center gap-1.5">
              <Link2 className="w-4 h-4 text-[#4D8FB8]" />
              <span>Capability Share Links ({links.length})</span>
            </div>
            <div className="bg-[#FAF7F2] border border-[#E8E4DC] rounded-2xl p-3 space-y-2 max-h-44 overflow-y-auto">
              {links.length === 0 ? (
                <div className="text-xs text-[#6B6B6B] text-center py-3">
                  No share links created yet.
                </div>
              ) : (
                links.map((lk) => (
                  <div
                    key={lk.token}
                    className="flex flex-wrap items-center justify-between gap-2 bg-[#FFFFFF] border border-[#E8E4DC] rounded-xl px-3 py-2 text-[11px] font-mono-tech"
                  >
                    <div className="min-w-0">
                      <div className="text-[#1A1A1A] font-semibold truncate">
                        /share/{lk.token.slice(0, 14)}&hellip;
                      </div>
                      <div className="text-[10px] text-[#6B6B6B]">
                        Views: {lk.current_views}
                        {lk.max_views ? `/${lk.max_views} (Burn)` : ''} &middot;{' '}
                        {lk.revoked ? 'REVOKED' : 'ACTIVE'}
                      </div>
                    </div>
                    {lk.revoked === 0 && (
                      <button
                        type="button"
                        onClick={() => handleRevoke(lk.token)}
                        className="px-2.5 py-1 rounded-lg bg-[#FAEAEA] border border-[#E8AAAC] text-[#B5363A] hover:bg-[#F5D8D8] flex items-center gap-1 text-[10px] font-semibold"
                      >
                        <Trash2 className="w-3 h-3" /> Revoke
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* SQLite Security Audit Trail */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[#1A1A1A]">
              SQLite Security Audit Trail (Latest 50)
            </div>
            <div className="bg-[#FAF7F2] border border-[#E8E4DC] rounded-2xl p-3 space-y-2 max-h-56 overflow-y-auto font-mono-tech text-[11px]">
              {logs.length === 0 ? (
                <div className="text-xs text-[#6B6B6B] text-center py-4">No audit logs yet.</div>
              ) : (
                logs.map((row) => (
                  <div
                    key={row.id}
                    className="flex items-start gap-2 pb-1.5 border-b border-[#E8E4DC] last:border-b-0"
                  >
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9px] font-semibold shrink-0 border ${
                        row.severity === 'WARN' || row.severity === 'ERROR'
                          ? 'bg-[#FAEAEA] border-[#E8AAAC] text-[#B5363A]'
                          : 'bg-[#EAF3F9] border-[#B8D4E8] text-[#4D8FB8]'
                      }`}
                    >
                      {row.event_type}
                    </span>
                    <span className="text-[#2D2D2D] break-words min-w-0">{row.details}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
