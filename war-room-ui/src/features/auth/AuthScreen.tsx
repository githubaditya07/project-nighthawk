import React, { useState } from 'react';
import {
  ShieldCheck,
  Lock,
  Mail,
  User,
  Sparkles,
  ArrowRight,
  Send,
  Server,
  Inbox,
} from 'lucide-react';

export interface AuthUser {
  id: string;
  email: string;
  display_name: string;
  plan_id: string;
  plan_name: string;
  storage_limit_bytes: number;
  logical_used_bytes: number;
  physical_mesh_bytes: number;
  replication_3x_equivalent_bytes: number;
  has_safe_pin: boolean;
}

interface AuthScreenProps {
  apiBase: string;
  onAuthenticated: (token: string, user: AuthUser) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ apiBase, onAuthenticated }) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const body =
        mode === 'login'
          ? { email, password }
          : { email, display_name: displayName, password };
      const res = await fetch(`${apiBase}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Authentication failed');
        return;
      }
      onAuthenticated(data.token, data.user);
    } catch {
      setError('Unable to reach NIGHTHAWK gateway');
    } finally {
      setLoading(false);
    }
  };

  const handleDemoLogin = async () => {
    setError(null);
    setLoading(true);
    try {
      const res = await fetch(`${apiBase}/api/auth/demo-login`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Demo login failed');
        return;
      }
      onAuthenticated(data.token, data.user);
    } catch {
      setError('Unable to reach NIGHTHAWK gateway');
    } finally {
      setLoading(false);
    }
  };

  const handleRoleLogin = async (roleEmail: string) => {
    setError(null);
    setLoading(true);
    try {
      const res = await fetch(`${apiBase}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: roleEmail, password: 'Nighthawk@2026' }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || `Failed login for ${roleEmail}`);
        return;
      }
      onAuthenticated(data.token, data.user);
    } catch {
      setError('Unable to reach NIGHTHAWK gateway');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#111318] text-[#FAF7F2] flex items-center justify-center p-5 relative overflow-hidden">
      <video
        src="/bg-mesh.mp4"
        autoPlay
        muted
        loop
        playsInline
        className="absolute inset-0 w-full h-full object-cover opacity-55 pointer-events-none"
      />
      <div className="absolute inset-0 bg-gradient-to-br from-[#0B0E14]/75 via-[#111318]/65 to-[#0B0E14]/80 pointer-events-none" />

      <div className="relative z-10 w-full max-w-md bg-[#1A1D24]/90 backdrop-blur-xl border border-white/10 rounded-3xl p-7 sm:p-8 shadow-2xl space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-[#7BAFD4]/20 border border-[#7BAFD4]/40 flex items-center justify-center text-[#7BAFD4]">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-semibold tracking-tight text-lg text-white">NIGHTHAWK</h1>
              <p className="text-[11px] font-mono-tech text-white/50">
                RS(8,4) Zero-Knowledge Storage Mesh
              </p>
            </div>
          </div>
          <span className="text-[10px] font-mono-tech px-2.5 py-1 rounded-full bg-[#7A9E7E]/15 border border-[#7A9E7E]/30 text-[#B4CDB6]">
            Argon2id + SQLite
          </span>
        </div>

        {/* Mode Switch */}
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-black/30 border border-white/10 text-xs font-medium">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`py-2 rounded-lg transition-all ${
              mode === 'login' ? 'bg-[#7BAFD4] text-[#111318] font-semibold' : 'text-white/60 hover:text-white'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError(null);
            }}
            className={`py-2 rounded-lg transition-all ${
              mode === 'register' ? 'bg-[#7BAFD4] text-[#111318] font-semibold' : 'text-white/60 hover:text-white'
            }`}
          >
            Create Account
          </button>
        </div>

        {error && (
          <div className="bg-[#B5363A]/20 border border-[#B5363A]/50 text-[#F5B8BA] text-xs rounded-xl px-3.5 py-2.5">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {mode === 'register' && (
            <div className="space-y-1">
              <label className="text-[11px] text-white/60 font-medium">Display Name</label>
              <div className="relative">
                <User className="w-4 h-4 text-white/40 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Team StrawHats"
                  className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-black/30 border border-white/10 focus:border-[#7BAFD4] outline-none text-sm text-white placeholder:text-white/30"
                />
              </div>
            </div>
          )}

          <div className="space-y-1">
            <label className="text-[11px] text-white/60 font-medium">Email</label>
            <div className="relative">
              <Mail className="w-4 h-4 text-white/40 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="demo@nighthawk.io"
                className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-black/30 border border-white/10 focus:border-[#7BAFD4] outline-none text-sm text-white placeholder:text-white/30"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] text-white/60 font-medium">Password</label>
            <div className="relative">
              <Lock className="w-4 h-4 text-white/40 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-black/30 border border-white/10 focus:border-[#7BAFD4] outline-none text-sm text-white placeholder:text-white/30"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 rounded-xl bg-[#FAF7F2] hover:bg-white text-[#111318] font-semibold text-sm transition-all flex items-center justify-center gap-2 disabled:opacity-50"
          >
            <span>{loading ? 'Authenticating...' : mode === 'login' ? 'Sign In' : 'Create Account'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        <div className="relative flex items-center py-1">
          <div className="flex-grow border-t border-white/10" />
          <span className="shrink mx-3 text-[10px] font-mono-tech uppercase text-white/40">
            3-Laptop Role Quick Login
          </span>
          <div className="flex-grow border-t border-white/10" />
        </div>

        <div className="space-y-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => handleRoleLogin('user1@nighthawk.io')}
            className="w-full py-2.5 px-3.5 rounded-xl bg-[#4D8FB8]/20 hover:bg-[#4D8FB8]/30 border border-[#7BAFD4]/40 text-white text-xs font-semibold flex items-center justify-between transition-all disabled:opacity-50"
          >
            <span className="flex items-center gap-2">
              <Send className="w-3.5 h-3.5 text-[#7BAFD4]" />
              <span>Laptop 1: Login as User 1 (Sender)</span>
            </span>
            <span className="text-[10px] font-mono-tech text-white/50">user1</span>
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => handleRoleLogin('mesh@nighthawk.io')}
            className="w-full py-2.5 px-3.5 rounded-xl bg-[#C8907A]/20 hover:bg-[#C8907A]/30 border border-[#C8907A]/40 text-white text-xs font-semibold flex items-center justify-between transition-all disabled:opacity-50"
          >
            <span className="flex items-center gap-2">
              <Server className="w-3.5 h-3.5 text-[#E8C89A]" />
              <span>Laptop 2: Login as Middleman (12-Node Mesh)</span>
            </span>
            <span className="text-[10px] font-mono-tech text-white/50">mesh</span>
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => handleRoleLogin('user2@nighthawk.io')}
            className="w-full py-2.5 px-3.5 rounded-xl bg-[#7A9E7E]/20 hover:bg-[#7A9E7E]/30 border border-[#B4CDB6]/40 text-white text-xs font-semibold flex items-center justify-between transition-all disabled:opacity-50"
          >
            <span className="flex items-center gap-2">
              <Inbox className="w-3.5 h-3.5 text-[#B4CDB6]" />
              <span>Laptop 3: Login as User 2 (Receiver)</span>
            </span>
            <span className="text-[10px] font-mono-tech text-white/50">user2</span>
          </button>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={handleDemoLogin}
          className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#4D8FB8] to-[#7A9E7E] hover:opacity-95 text-white font-semibold text-xs transition-all flex items-center justify-center gap-2 shadow-lg disabled:opacity-50"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>Instant Demo Account Login (demo@nighthawk.io)</span>
        </button>

        <div className="pt-2 border-t border-white/10 space-y-1 text-center">
          <p className="text-[11px] text-white/50 font-mono-tech">
            Default Private Safe PIN: <span className="text-white/90 font-semibold">1234</span>
          </p>
          <p className="text-[10px] text-white/35 font-mono-tech tracking-wider">
            RS(8,4) GF(2⁸) &bull; BLAKE3 MERKLE &bull; AES-256-GCM &bull; ARGON2ID
          </p>
        </div>
      </div>
    </div>
  );
};
