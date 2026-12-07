import React, { useCallback, useEffect, useState } from 'react';
import {
  Send,
  Inbox,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  UploadCloud,
  ShieldCheck,
  Server,
  Download,
  RefreshCw,
} from 'lucide-react';

interface TransferItem {
  id: string;
  file_id: string;
  sender_email: string;
  recipient_email: string;
  filename: string;
  original_size: number;
  original_blake3: string;
  merkle_root: string;
  status: string;
  shards_at_receive: number | null;
  created_at: string;
  valid_shards: number;
  dead_nodes: number[];
  corrupt_nodes: number[];
}

interface TransferWorkspaceProps {
  apiBase: string;
  token: string;
  userEmail: string;
  refreshKey?: number;
  onRefreshAll: () => Promise<void>;
  onToast: (msg: string, color?: string) => void;
}

const formatSize = (bytes: number) => {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
};

const isImageName = (name: string) =>
  /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(name);

export const TransferWorkspace: React.FC<TransferWorkspaceProps> = ({
  apiBase,
  token,
  userEmail,
  refreshKey = 0,
  onRefreshAll,
  onToast,
}) => {
  const isReceiver = userEmail === 'user2@nighthawk.io';

  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [recipientEmail, setRecipientEmail] = useState('user2@nighthawk.io');
  const [stripExif, setStripExif] = useState(true);
  const [isSending, setIsSending] = useState(false);
  const [receivingId, setReceivingId] = useState<string | null>(null);
  const [healingMesh, setHealingMesh] = useState(false);
  const [receivedPreviewMap, setReceivedPreviewMap] = useState<
    Record<string, { file_id: string; shards_used: number }>
  >({});

  const loadInbox = useCallback(async () => {
    try {
      const res = await fetch(`${apiBase}/api/transfers/inbox`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setTransfers(await res.json());
      }
    } catch {
      // ignore transient network errors
    }
  }, [apiBase, token]);

  useEffect(() => {
    loadInbox();
    const timer = window.setInterval(loadInbox, 3000);
    return () => window.clearInterval(timer);
  }, [loadInbox, refreshKey]);

  const handleSendTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) return;
    setIsSending(true);
    try {
      const fd = new FormData();
      fd.append('file', selectedFile);
      fd.append('recipient_email', recipientEmail.trim() || 'user2@nighthawk.io');
      fd.append('strip_exif', String(stripExif));

      const res = await fetch(`${apiBase}/api/transfers/send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        onToast(data.error || 'Transfer staging failed', '#B5363A');
        return;
      }
      setSelectedFile(null);
      await loadInbox();
      await onRefreshAll();
      onToast(`12/12 shards staged on Middleman Mesh for ${data.recipient_email}!`, '#7A9E7E');
    } catch {
      onToast('Network error staging transfer.', '#B5363A');
    } finally {
      setIsSending(false);
    }
  };

  const handleReceiveTransfer = async (item: TransferItem) => {
    setReceivingId(item.id);
    try {
      const res = await fetch(`${apiBase}/api/transfers/${item.id}/receive`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        onToast(data.error || 'Insufficient surviving shards (<8/12)', '#B5363A');
        return;
      }
      setReceivedPreviewMap((prev) => ({
        ...prev,
        [item.id]: { file_id: data.file_id, shards_used: data.shards_used },
      }));
      await loadInbox();
      await onRefreshAll();
      onToast(
        `Recovered ${item.filename} from ${data.shards_used}/12 shards — BLAKE3 Verified!`,
        '#7A9E7E'
      );
    } catch {
      onToast('Failed to receive transfer from mesh.', '#B5363A');
    } finally {
      setReceivingId(null);
    }
  };

  const handleTriggerHeal = async () => {
    setHealingMesh(true);
    try {
      const res = await fetch(`${apiBase}/api/heal`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast(data.error || 'Middleman mesh self-heal failed', '#B5363A');
        return;
      }
      await loadInbox();
      await onRefreshAll();
      onToast('Triggered RS(8,4) Self-Heal on Middleman Mesh — 12/12 Restored!', '#7A9E7E');
    } finally {
      setHealingMesh(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Sender Panel (shown to User 1 & other non-receiver roles) */}
      {!isReceiver && (
        <form
          onSubmit={handleSendTransfer}
          className="bg-[#FFFFFF] border border-[#E8E4DC] rounded-2xl p-5 shadow-sm space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8E4DC] pb-3">
            <div>
              <h3 className="font-semibold text-base text-[#1A1A1A] flex items-center gap-2">
                <Send className="w-4 h-4 text-[#4D8FB8]" />
                <span>Send File to User 2 via NightHawk Mesh</span>
              </h3>
              <p className="text-xs text-[#6B6B6B]">
                RS(8,4) encodes your file into 12 shards across Laptop 2&apos;s Middleman Mesh for zero-trust delivery.
              </p>
            </div>
            <span className="text-[11px] font-mono-tech px-2.5 py-1 rounded-full bg-[#EAF3F9] border border-[#B8D4E8] text-[#4D8FB8] font-semibold">
              Sender: {userEmail}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
            <div className="md:col-span-5 space-y-1">
              <label className="text-[11px] font-medium text-[#6B6B6B]">Select Payload</label>
              <label className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-[#FAF7F2] border border-dashed border-[#4D8FB8] cursor-pointer hover:bg-[#EAF3F9]/40 transition-colors">
                <UploadCloud className="w-4 h-4 text-[#4D8FB8] shrink-0" />
                <span className="text-xs truncate text-[#1A1A1A]">
                  {selectedFile
                    ? `${selectedFile.name} (${formatSize(selectedFile.size)})`
                    : 'Choose photo or file to transmit...'}
                </span>
                <input
                  type="file"
                  required
                  className="hidden"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                />
              </label>
            </div>

            <div className="md:col-span-4 space-y-1">
              <label className="text-[11px] font-medium text-[#6B6B6B]">Recipient Email</label>
              <input
                type="email"
                value={recipientEmail}
                onChange={(e) => setRecipientEmail(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl bg-[#FAF7F2] border border-[#E8E4DC] text-xs font-mono-tech outline-none focus:border-[#4D8FB8]"
              />
            </div>

            <div className="md:col-span-3 flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-[11px] text-[#2D2D2D] cursor-pointer">
                <input
                  type="checkbox"
                  checked={stripExif}
                  onChange={(e) => setStripExif(e.target.checked)}
                  className="accent-[#7A9E7E]"
                />
                <span>Strip GPS/EXIF</span>
              </label>
            </div>
          </div>

          <button
            type="submit"
            disabled={!selectedFile || isSending}
            className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-[#1A1A1A] hover:bg-[#2D2D2D] text-[#FAF7F2] text-xs font-semibold flex items-center justify-center gap-2 transition-all disabled:opacity-45"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{isSending ? 'Encoding 12 Shards...' : 'Encode & Send to Middleman Mesh'}</span>
          </button>
        </form>
      )}

      {/* Transfers List (Delivery Tracker for User 1 / Incoming Inbox for User 2) */}
      <div className="bg-[#FFFFFF] border border-[#E8E4DC] rounded-2xl p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8E4DC] pb-3">
          <div className="flex items-center gap-2">
            <Inbox className="w-4 h-4 text-[#7A9E7E]" />
            <h3 className="font-semibold text-base text-[#1A1A1A]">
              {isReceiver ? 'Incoming Transfers Inbox (Laptop 3)' : 'Mesh Transfer Delivery Tracker'}
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadInbox}
              className="px-2.5 py-1.5 rounded-xl bg-[#FAF7F2] hover:bg-[#F5F0E8] border border-[#D4D0CA] text-[11px] font-medium flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" /> Refresh
            </button>
            {isReceiver && (
              <button
                type="button"
                disabled={healingMesh}
                onClick={handleTriggerHeal}
                className="px-3 py-1.5 rounded-xl bg-[#EAF2EA] hover:bg-[#DCEAD8] border border-[#B4CDB6] text-[#7A9E7E] text-[11px] font-semibold flex items-center gap-1.5 transition-all disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{healingMesh ? 'Healing Mesh...' : 'Trigger Self-Heal on Middleman Mesh'}</span>
              </button>
            )}
          </div>
        </div>

        {transfers.length === 0 ? (
          <div className="rounded-xl bg-[#FAF7F2] border border-dashed border-[#D4D0CA] p-8 text-center text-xs text-[#6B6B6B]">
            {isReceiver
              ? 'No incoming transfers yet. Have Laptop 1 (User 1) encode & send a file!'
              : 'No transfers sent yet. Upload a file above to stage 12 RS(8,4) shards on Laptop 2.'}
          </div>
        ) : (
          <div className="space-y-3">
            {transfers.map((item) => {
              const deadCount = item.dead_nodes.length;
              const corruptCount = item.corrupt_nodes.length;
              const recoverable = item.valid_shards >= 8;
              const previewInfo = receivedPreviewMap[item.id];
              const isReceived = item.status === 'RECEIVED_VERIFIED';

              return (
                <div
                  key={item.id}
                  className="bg-[#FAF8F5] border border-[#E8E4DC] rounded-2xl p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="font-semibold text-sm text-[#1A1A1A]">
                        {item.filename}{' '}
                        <span className="text-xs font-normal text-[#6B6B6B]">
                          ({formatSize(item.original_size)})
                        </span>
                      </div>
                      <div className="text-[11px] font-mono-tech text-[#6B6B6B]">
                        From: {item.sender_email} &rarr; To: {item.recipient_email}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="text-[10px] font-mono-tech px-2.5 py-1 rounded-full border font-semibold flex items-center gap-1"
                        style={{
                          backgroundColor:
                            item.valid_shards === 12
                              ? '#EAF2EA'
                              : recoverable
                              ? '#FBF2E8'
                              : '#FAEAEA',
                          borderColor:
                            item.valid_shards === 12
                              ? '#B4CDB6'
                              : recoverable
                              ? '#E8C89A'
                              : '#E8AAAC',
                          color:
                            item.valid_shards === 12
                              ? '#7A9E7E'
                              : recoverable
                              ? '#C8853A'
                              : '#B5363A',
                        }}
                      >
                        <Server className="w-3 h-3" />
                        {item.valid_shards}/12 Shards Surviving on Middleman Mesh
                        {deadCount > 0 ? ` — ${deadCount} Nodes Killed!` : ''}
                        {corruptCount > 0 ? ` • ${corruptCount} Bit-Rot` : ''}
                      </span>

                      <span
                        className={`text-[10px] font-mono-tech px-2.5 py-1 rounded-full border font-semibold ${
                          isReceived
                            ? 'bg-[#EAF2EA] border-[#B4CDB6] text-[#7A9E7E]'
                            : 'bg-[#EAF3F9] border-[#B8D4E8] text-[#4D8FB8]'
                        }`}
                      >
                        {isReceived
                          ? `RECEIVED & VERIFIED (${item.shards_at_receive ?? 12}/12)`
                          : '12/12 Staged -> Awaiting User 2 Pull'}
                      </span>
                    </div>
                  </div>

                  {/* Action Row for Receiver / Recovery Preview */}
                  {isReceiver && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="text-[10px] font-mono-tech text-[#6B6B6B] truncate max-w-md">
                        original_blake3: {item.original_blake3}
                      </span>

                      {recoverable ? (
                        <button
                          type="button"
                          disabled={receivingId === item.id}
                          onClick={() => handleReceiveTransfer(item)}
                          className="px-4 py-2 rounded-xl bg-[#4D8FB8] hover:bg-[#3F7CA3] text-white text-xs font-semibold flex items-center gap-1.5 transition-all disabled:opacity-50"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>
                            {receivingId === item.id
                              ? 'Reconstructing...'
                              : isReceived
                              ? 'Re-Verify & Pull Again'
                              : 'Receive & Reconstruct File'}
                          </span>
                        </button>
                      ) : (
                        <span className="px-3 py-1.5 rounded-xl bg-[#FAEAEA] border border-[#E8AAAC] text-[#B5363A] text-xs font-semibold flex items-center gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          Locked (&lt;8/12 Shards on Middleman)
                        </span>
                      )}
                    </div>
                  )}

                  {previewInfo && (
                    <div className="bg-[#EAF2EA] border border-[#B4CDB6] rounded-xl p-3 space-y-2">
                      <div className="flex items-center justify-between text-xs font-semibold text-[#7A9E7E]">
                        <span className="flex items-center gap-1.5">
                          <CheckCircle2 className="w-4 h-4" />
                          BLAKE3 BIT-EXACT MATCH (Reconstructed from {previewInfo.shards_used}/12 shards)
                        </span>
                        <span className="flex items-center gap-1 font-mono-tech text-[10px]">
                          <ShieldCheck className="w-3.5 h-3.5" /> Verified in Vault
                        </span>
                      </div>
                      {isImageName(item.filename) && (
                        <img
                          src={`${apiBase}/api/vault/${previewInfo.file_id}/stream?token=${encodeURIComponent(token)}`}
                          alt={`Recovered ${item.filename}`}
                          className="w-full max-h-56 object-contain rounded-lg bg-[#FFFFFF] border border-[#B4CDB6]"
                        />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
