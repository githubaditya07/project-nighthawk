import React, { useEffect, useState } from 'react';
import { Check, Sparkles, HardDrive, Server, ShieldCheck, X, CreditCard } from 'lucide-react';
import { SystemSnapshot } from '../../types';

interface PlanTier {
  id: string;
  name: string;
  price_inr: number;
  storage_limit_bytes: number;
  storage_label: string;
  overhead: string;
  features: string[];
}

interface PlansAndQuotaViewProps {
  apiBase: string;
  token: string;
  snapshot: SystemSnapshot;
  onPlanUpdated: () => Promise<void>;
  onToast: (msg: string, color?: string) => void;
}

const formatBytes = (bytes: number) => {
  if (bytes >= 1024 ** 4) return `${(bytes / 1024 ** 4).toFixed(2)} TB`;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
};

export const PlansAndQuotaView: React.FC<PlansAndQuotaViewProps> = ({
  apiBase,
  token,
  snapshot,
  onPlanUpdated,
  onToast,
}) => {
  const [plans, setPlans] = useState<PlanTier[]>([]);
  const [annualBilling, setAnnualBilling] = useState(false);
  const [testMode, setTestMode] = useState(true);
  const [checkoutPlan, setCheckoutPlan] = useState<PlanTier | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);

  useEffect(() => {
    const loadPlans = async () => {
      try {
        const res = await fetch(`${apiBase}/api/plans`);
        if (res.ok) {
          const data = await res.json();
          setPlans(data.plans || []);
          setTestMode(Boolean(data.test_mode));
        }
      } catch {
        // ignore
      }
    };
    loadPlans();
  }, [apiBase]);

  const handleActivatePlan = async (plan: PlanTier, modeLabel: string) => {
    setIsUpdating(true);
    try {
      const res = await fetch(`${apiBase}/api/plans/select`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ plan_id: plan.id }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Plan switch failed' }));
        onToast(err.error || 'Plan switch failed', '#B5363A');
        return;
      }
      await onPlanUpdated();
      setCheckoutPlan(null);
      onToast(`Activated ${plan.name} (${modeLabel})`, '#7A9E7E');
    } catch {
      onToast('Network error updating plan', '#B5363A');
    } finally {
      setIsUpdating(false);
    }
  };

  const logical = snapshot.logical_used_bytes || 0;
  const physical = snapshot.physical_mesh_bytes || Math.round(logical * 1.5);
  const rep3x = snapshot.replication_3x_equivalent_bytes || logical * 3;
  const savedBytes = Math.max(0, rep3x - physical);
  const limit = snapshot.storage_limit_bytes || 15 * 1024 ** 3;
  const pct = Math.min(100, Math.max(0, (logical / Math.max(1, limit)) * 100));

  return (
    <div className="max-w-7xl mx-auto px-5 sm:px-8 py-8 space-y-8">
      {/* Top Quota & Storage Savings Banner */}
      <div className="editorial-card rounded-3xl p-6 sm:p-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <span className="text-[11px] font-mono-tech uppercase tracking-widest text-[#4D8FB8]">
              Active Subscription &middot; {snapshot.plan_name}
            </span>
            <h2 className="font-serif-editorial text-3xl sm:text-4xl text-[#1A1A1A] mt-1">
              50% Less Disk Overhead Than 3&times; Replication
            </h2>
          </div>
          <span className="px-3.5 py-1.5 rounded-full bg-[#EAF2EA] border border-[#B4CDB6] text-xs font-mono-tech font-semibold text-[#7A9E7E]">
            {testMode ? 'Razorpay Test Mode Ready' : 'Razorpay Live Connected'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-[#FAF7F2] border border-[#E8E4DC] rounded-2xl p-4">
            <div className="text-[11px] font-mono-tech uppercase text-[#6B6B6B]">
              Logical Data Stored
            </div>
            <div className="text-2xl font-semibold text-[#1A1A1A] mt-1">
              {formatBytes(logical)}
            </div>
            <div className="text-xs text-[#6B6B6B] mt-1">
              of {formatBytes(limit)} quota ({pct.toFixed(2)}% used)
            </div>
            <div className="w-full h-2 rounded-full bg-[#E8E4DC] mt-2.5 overflow-hidden">
              <div
                className="h-full rounded-full bg-[#4D8FB8] transition-all duration-300"
                style={{ width: `${Math.max(logical > 0 ? 2 : 0, pct)}%` }}
              />
            </div>
          </div>

          <div className="bg-[#FAF7F2] border border-[#E8E4DC] rounded-2xl p-4">
            <div className="text-[11px] font-mono-tech uppercase text-[#4D8FB8]">
              Physical Mesh Footprint (1.50&times;)
            </div>
            <div className="text-2xl font-semibold text-[#1A1A1A] mt-1">
              {formatBytes(physical)}
            </div>
            <div className="text-xs text-[#6B6B6B] mt-1">
              Distributed across 12 RS(8,4) shards (8 data + 4 parity)
            </div>
          </div>

          <div className="bg-[#EAF2EA] border border-[#B4CDB6] rounded-2xl p-4">
            <div className="text-[11px] font-mono-tech uppercase text-[#7A9E7E]">
              Storage Saved vs. 3&times; Replication
            </div>
            <div className="text-2xl font-semibold text-[#7A9E7E] mt-1">
              {formatBytes(savedBytes)}
            </div>
            <div className="text-xs text-[#2D2D2D] mt-1">
              3&times; mirror would consume {formatBytes(rep3x)}
            </div>
          </div>
        </div>
      </div>

      {/* Billing Cycle Toggle */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h3 className="font-serif-editorial text-2xl text-[#1A1A1A]">
            Storage Plans &amp; Cluster Quotas
          </h3>
          <p className="text-xs text-[#6B6B6B]">
            50% lower hardware footprint than traditional 3&times; cloud replication.
          </p>
        </div>
        <div className="inline-flex items-center p-1 rounded-full bg-[#FFFFFF] border border-[#E8E4DC] text-xs font-medium">
          <button
            type="button"
            onClick={() => setAnnualBilling(false)}
            className={`px-3.5 py-1.5 rounded-full transition-all ${
              !annualBilling ? 'bg-[#1A1A1A] text-white' : 'text-[#6B6B6B]'
            }`}
          >
            Monthly
          </button>
          <button
            type="button"
            onClick={() => setAnnualBilling(true)}
            className={`px-3.5 py-1.5 rounded-full transition-all flex items-center gap-1.5 ${
              annualBilling ? 'bg-[#1A1A1A] text-white' : 'text-[#6B6B6B]'
            }`}
          >
            <span>Annual</span>
            <span className="text-[10px] font-mono-tech px-1.5 py-0.2 rounded-full bg-[#EAF2EA] text-[#7A9E7E] font-semibold">
              -20%
            </span>
          </button>
        </div>
      </div>

      {/* 4 Pricing Tier Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-5">
        {plans.map((plan) => {
          const isActive = snapshot.active_plan === plan.id;
          const isPopular = plan.id === 'vault_pro';
          const displayPrice = annualBilling ? Math.round(plan.price_inr * 0.8) : plan.price_inr;
          return (
            <div
              key={plan.id}
              className={`editorial-card rounded-2xl p-6 flex flex-col justify-between space-y-5 border-2 transition-all relative ${
                isActive
                  ? 'border-[#4D8FB8] bg-[#FFFFFF]'
                  : isPopular
                  ? 'border-[#7BAFD4]/60 bg-[#FFFFFF]'
                  : 'border-[#E8E4DC]'
              }`}
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-base text-[#1A1A1A]">{plan.name}</span>
                  {isActive ? (
                    <span className="text-[10px] font-mono-tech px-2.5 py-0.5 rounded-full bg-[#EAF3F9] border border-[#B8D4E8] text-[#4D8FB8] font-semibold">
                      ACTIVE
                    </span>
                  ) : isPopular ? (
                    <span className="text-[10px] font-mono-tech px-2.5 py-0.5 rounded-full bg-[#FBF2E8] border border-[#E8C89A] text-[#C8853A] font-semibold">
                      POPULAR
                    </span>
                  ) : null}
                </div>

                <div>
                  <span className="text-3xl font-bold text-[#1A1A1A]">
                    &#8377;{displayPrice.toLocaleString()}
                  </span>
                  <span className="text-xs text-[#6B6B6B]">
                    {' '}
                    / month {annualBilling && plan.price_inr > 0 ? '(billed yearly)' : ''}
                  </span>
                </div>

                <div className="inline-block text-xs font-mono-tech px-2.5 py-1 rounded-lg bg-[#FAF7F2] border border-[#E8E4DC] text-[#1A1A1A]">
                  {plan.storage_label} &middot; {plan.overhead}
                </div>

                <ul className="space-y-2 pt-2 text-xs text-[#2D2D2D]">
                  {plan.features.map((f, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <Check className="w-3.5 h-3.5 text-[#7A9E7E] shrink-0 mt-0.5" />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <button
                type="button"
                disabled={isActive}
                onClick={() => setCheckoutPlan(plan)}
                className={`w-full py-2.5 rounded-xl text-xs font-semibold transition-all ${
                  isActive
                    ? 'bg-[#F5F0E8] text-[#6B6B6B] border border-[#E8E4DC] cursor-default'
                    : 'bg-[#1A1A1A] hover:bg-[#2D2D2D] text-[#FAF7F2]'
                }`}
              >
                {isActive ? 'Current Plan' : `Select ${plan.name}`}
              </button>
            </div>
          );
        })}
      </div>

      {/* How Storage Supply Works */}
      <div className="space-y-4">
        <h3 className="font-serif-editorial text-2xl text-[#1A1A1A]">How Storage Supply Works</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="editorial-card rounded-2xl p-6 space-y-2">
            <HardDrive className="w-5 h-5 text-[#4D8FB8]" />
            <h4 className="font-semibold text-sm text-[#1A1A1A]">On-Premise Idle Drives</h4>
            <p className="text-xs text-[#6B6B6B] leading-relaxed">
              Team laptops, NAS boxes, or local nodes expose spare storage over LAN HTTP workers (`worker.rs`) with zero cloud lock-in.
            </p>
          </div>
          <div className="editorial-card rounded-2xl p-6 space-y-2">
            <Server className="w-5 h-5 text-[#7A9E7E]" />
            <h4 className="font-semibold text-sm text-[#1A1A1A]">Bare-Metal RS(8,4) Pool</h4>
            <p className="text-xs text-[#6B6B6B] leading-relaxed">
              Every object is striped across 8 data + 4 parity shards over GF(2&sup8;), surviving up to 4 drive failures at 1.50&times; overhead.
            </p>
          </div>
          <div className="editorial-card rounded-2xl p-6 space-y-2">
            <ShieldCheck className="w-5 h-5 text-[#C8907A]" />
            <h4 className="font-semibold text-sm text-[#1A1A1A]">Verified Storage Operators</h4>
            <p className="text-xs text-[#6B6B6B] leading-relaxed">
              Every 15 seconds, the autonomous scrubber verifies Blake3 Merkle digests and silently regenerates bit-rotted shards.
            </p>
          </div>
        </div>
      </div>

      {/* Upgrade Modal (Demo Mode + Razorpay Test Mode) */}
      {checkoutPlan && (
        <div
          className="fixed inset-0 z-50 bg-[#1A1A1A]/40 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setCheckoutPlan(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-[#FFFFFF] border border-[#E8E4DC] rounded-3xl p-6 shadow-2xl space-y-5"
          >
            <div className="flex items-center justify-between border-b border-[#E8E4DC] pb-3">
              <div>
                <div className="text-[11px] font-mono-tech uppercase text-[#4D8FB8]">
                  Plan Upgrade
                </div>
                <h3 className="font-semibold text-lg text-[#1A1A1A]">{checkoutPlan.name}</h3>
              </div>
              <button
                type="button"
                onClick={() => setCheckoutPlan(null)}
                className="p-2 rounded-xl bg-[#FAF7F2] border border-[#E8E4DC] hover:bg-[#1A1A1A] hover:text-white transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-[#FAF7F2] border border-[#E8E4DC] rounded-2xl p-4 space-y-1 text-xs">
              <div className="flex justify-between font-semibold text-[#1A1A1A]">
                <span>Monthly Rate</span>
                <span>&#8377;{checkoutPlan.price_inr.toLocaleString()} / mo</span>
              </div>
              <div className="flex justify-between text-[#6B6B6B]">
                <span>Storage Quota</span>
                <span>{checkoutPlan.storage_label}</span>
              </div>
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                disabled={isUpdating}
                onClick={() => handleActivatePlan(checkoutPlan, 'Instant Demo Mode')}
                className="w-full py-3 rounded-xl bg-[#1A1A1A] hover:bg-[#2D2D2D] text-[#FAF7F2] text-xs font-semibold flex items-center justify-center gap-2 transition-all disabled:opacity-50"
              >
                <Sparkles className="w-4 h-4 text-[#7BAFD4]" />
                <span>{isUpdating ? 'Activating...' : 'Activate Instantly (Demo Mode)'}</span>
              </button>

              <button
                type="button"
                disabled={isUpdating}
                onClick={() => handleActivatePlan(checkoutPlan, 'Razorpay Test Checkout')}
                className="w-full py-3 rounded-xl bg-[#EAF3F9] hover:bg-[#DCEAF5] border border-[#B8D4E8] text-[#4D8FB8] text-xs font-semibold flex items-center justify-center gap-2 transition-all disabled:opacity-50"
              >
                <CreditCard className="w-4 h-4" />
                <span>Pay via Razorpay Test Mode</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
