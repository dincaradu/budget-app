import { useEffect, useState, type FormEvent } from "react";
import { AlertCircle, CheckCircle2, Lock, ShieldCheck, UserPlus, Wallet } from "lucide-react";
import { api } from "../api";
import { useTheme } from "../theme";
import type { AuthUser, BudgetInfo, InviteInfoResponse } from "../types";
import { ThemeSelector } from "./ThemeSelector";

interface AuthSuccessPayload {
  user: AuthUser;
  activeBudget: BudgetInfo;
  budgets: BudgetInfo[];
}

export function AuthScreen({
  initialized,
  inviteToken,
  onClearInvite,
  onAuthenticated,
}: {
  initialized: boolean;
  inviteToken: string | null;
  onClearInvite: () => void;
  onAuthenticated: (payload: AuthSuccessPayload) => void;
}) {
  const { theme, setTheme } = useTheme();

  const [inviteLoading, setInviteLoading] = useState(Boolean(inviteToken));
  const [inviteInfo, setInviteInfo] = useState<InviteInfoResponse | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [budgetName, setBudgetName] = useState("Personal Budget");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!inviteToken) {
      setInviteLoading(false);
      setInviteInfo(null);
      setInviteError(null);
      return;
    }
    let cancelled = false;
    setInviteLoading(true);
    setInviteError(null);
    api
      .getInvite(inviteToken)
      .then((info) => {
        if (!cancelled) {
          setInviteInfo(info);
          setEmail(info.email);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setInviteError(err instanceof Error ? err.message : "Invalid or expired invitation");
        }
      })
      .finally(() => {
        if (!cancelled) setInviteLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [inviteToken]);

  const mode: "invite" | "setup" | "login" = inviteToken
    ? "invite"
    : !initialized
      ? "setup"
      : "login";

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (mode === "setup" || mode === "invite") {
      if (!name.trim()) {
        setError("Please enter your name.");
        return;
      }
      if (password.length < 8) {
        setError("Password must be at least 8 characters long.");
        return;
      }
      if (password !== confirmPassword) {
        setError("Passwords do not match.");
        return;
      }
    }

    setSubmitting(true);
    try {
      if (mode === "setup") {
        const res = await api.setupAuth({
          name: name.trim(),
          email: email.trim(),
          password,
          budgetName: budgetName.trim() || "Personal Budget",
        });
        onAuthenticated(res);
      } else if (mode === "invite" && inviteToken) {
        const res = await api.acceptInvite({
          token: inviteToken,
          name: name.trim(),
          password,
        });
        onClearInvite();
        onAuthenticated(res);
      } else {
        const res = await api.login({
          email: email.trim(),
          password,
        });
        onAuthenticated(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      <div className="flex items-center justify-between px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs">
            <Wallet className="h-5 w-5" />
          </div>
          <div>
            <div className="text-sm font-bold text-slate-900 dark:text-slate-100 leading-tight">
              Budget RON
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Multi-currency tracking · Bank reconciliation
            </div>
          </div>
        </div>
        <ThemeSelector theme={theme} onChange={setTheme} />
      </div>

      <div className="flex-1 flex items-center justify-center px-4 pb-12">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-7 shadow-sm space-y-5">
          {mode === "invite" && inviteLoading ? (
            <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
              Validating invitation...
            </div>
          ) : mode === "invite" && inviteError ? (
            <div className="space-y-4">
              <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 p-3.5 text-xs text-rose-700 dark:text-rose-300">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">Invitation unavailable</div>
                  <p className="mt-0.5">{inviteError}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClearInvite}
                className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-500 transition-colors"
              >
                Back to Sign In
              </button>
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                  {mode === "setup" ? (
                    <>
                      <ShieldCheck className="h-3.5 w-3.5" /> First-Run Setup
                    </>
                  ) : mode === "invite" ? (
                    <>
                      <UserPlus className="h-3.5 w-3.5" /> Accept Invitation
                    </>
                  ) : (
                    <>
                      <Lock className="h-3.5 w-3.5" /> Sign In
                    </>
                  )}
                </div>
                <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  {mode === "setup"
                    ? "Create your admin account"
                    : mode === "invite"
                      ? "Set up your account"
                      : "Sign in to Budget RON"}
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {mode === "setup"
                    ? "Creates the primary administrator account and assigns any existing budget data to your initial budget."
                    : mode === "invite" && inviteInfo
                      ? inviteInfo.budgetName
                        ? `You have been invited to "${inviteInfo.budgetName}" as ${inviteInfo.budgetRole ?? "editor"}.`
                        : "You have been invited to create your own personal Budget RON workspace."
                      : "Enter your email and password to access your budgets."}
                </p>
              </div>

              {mode === "invite" && inviteInfo && (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-3 py-2.5 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>
                    Invited email: <strong>{inviteInfo.email}</strong>
                    {inviteInfo.isAdmin ? " · Administrator" : ""}
                  </span>
                </div>
              )}

              {error && (
                <div className="flex items-start gap-2 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-3 py-2.5 text-xs text-rose-700 dark:text-rose-300">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
                {(mode === "setup" || mode === "invite") && (
                  <label className="block">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      Full Name
                    </span>
                    <input
                      type="text"
                      required
                      autoFocus
                      placeholder="e.g. Radu Dinca"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                    />
                  </label>
                )}

                <label className="block">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Email</span>
                  <input
                    type="email"
                    required
                    autoFocus={mode === "login"}
                    readOnly={mode === "invite"}
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className={`mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 ${
                      mode === "invite"
                        ? "bg-slate-100 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 cursor-not-allowed"
                        : "bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                    }`}
                  />
                </label>

                <label className="block">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Password</span>
                  <input
                    type="password"
                    required
                    minLength={mode === "login" ? 1 : 8}
                    placeholder={mode === "login" ? "Enter your password" : "Minimum 8 characters"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                  />
                </label>

                {(mode === "setup" || mode === "invite") && (
                  <label className="block">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      Confirm Password
                    </span>
                    <input
                      type="password"
                      required
                      minLength={8}
                      placeholder="Re-enter your password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                    />
                  </label>
                )}

                {mode === "setup" && (
                  <label className="block">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      Initial Budget Name
                    </span>
                    <input
                      type="text"
                      placeholder="Personal Budget"
                      value={budgetName}
                      onChange={(e) => setBudgetName(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                    />
                  </label>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 transition-colors"
                >
                  {submitting
                    ? "Please wait..."
                    : mode === "setup"
                      ? "Complete Setup & Sign In"
                      : mode === "invite"
                        ? "Create Account & Join"
                        : "Sign In"}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
