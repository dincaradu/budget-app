import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Check,
  Copy,
  KeyRound,
  LogOut,
  Monitor,
  Pencil,
  Plus,
  Shield,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { api } from "../api";
import type {
  AdminInvitationInfo,
  AdminUserInfo,
  AuthUser,
  BudgetInfo,
  BudgetListItem,
  BudgetRole,
  SessionInfo,
} from "../types";

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function summarizeUserAgent(ua: string): string {
  const trimmed = ua.trim();
  if (!trimmed) return "Browser / API Client";
  if (trimmed.length <= 48) return trimmed;
  return `${trimmed.slice(0, 45)}...`;
}

function RoleBadge({ role }: { role: BudgetRole }) {
  const styles: Record<BudgetRole, string> = {
    owner:
      "bg-indigo-100 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300",
    editor:
      "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300",
    viewer:
      "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  };
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${styles[role]}`}
    >
      {role}
    </span>
  );
}

export function AccountSecuritySection({
  user,
  activeBudget,
  onUserUpdated,
  onBudgetsChanged,
  onSignedOut,
}: {
  user: AuthUser;
  activeBudget: BudgetInfo;
  onUserUpdated: (nextUser: AuthUser) => void;
  onBudgetsChanged: (nextActive: BudgetInfo, nextBudgets: BudgetInfo[], switched: boolean) => void;
  onSignedOut: () => void;
}) {
  // Profile
  const [profileName, setProfileName] = useState(user.name);
  const [profileEmail, setProfileEmail] = useState(user.email);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);

  useEffect(() => {
    setProfileName(user.name);
    setProfileEmail(user.email);
  }, [user.name, user.email]);

  // Password
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordMsg, setPasswordMsg] = useState<string | null>(null);
  const [passwordErr, setPasswordErr] = useState<string | null>(null);

  // Sessions
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);

  // Budgets
  const [budgets, setBudgets] = useState<BudgetListItem[]>([]);
  const [newBudgetName, setNewBudgetName] = useState("");
  const [newBudgetCurrency, setNewBudgetCurrency] = useState("RON");
  const [creatingBudget, setCreatingBudget] = useState(false);
  const [budgetErr, setBudgetErr] = useState<string | null>(null);
  const [editingBudgetId, setEditingBudgetId] = useState<string | null>(null);
  const [editingBudgetName, setEditingBudgetName] = useState("");

  // Admin
  const [adminUsers, setAdminUsers] = useState<AdminUserInfo[]>([]);
  const [adminInvites, setAdminInvites] = useState<AdminInvitationInfo[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteBudgetId, setInviteBudgetId] = useState("");
  const [inviteBudgetRole, setInviteBudgetRole] = useState<BudgetRole>("editor");
  const [inviteIsAdmin, setInviteIsAdmin] = useState(false);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [generatedInviteUrl, setGeneratedInviteUrl] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [adminErr, setAdminErr] = useState<string | null>(null);

  const loadAccountData = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const [sessionList, budgetList] = await Promise.all([
        api.getSessions(),
        api.getBudgets(),
      ]);
      setSessions(sessionList);
      setBudgets(budgetList);

      if (user.isAdmin) {
        const [usersList, invitesList] = await Promise.all([
          api.getAdminUsers(),
          api.getAdminInvitations(),
        ]);
        setAdminUsers(usersList);
        setAdminInvites(invitesList);
      }
    } finally {
      setLoadingSessions(false);
    }
  }, [user.isAdmin]);

  useEffect(() => {
    void loadAccountData();
  }, [loadAccountData, activeBudget.id]);

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    setProfileErr(null);
    setProfileMsg(null);
    setSavingProfile(true);
    try {
      const res = await api.updateProfile({
        name: profileName.trim(),
        email: profileEmail.trim(),
      });
      onUserUpdated(res.user);
      setProfileMsg("Profile updated");
    } catch (err) {
      setProfileErr(err instanceof Error ? err.message : "Failed to update profile");
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setPasswordErr(null);
    setPasswordMsg(null);
    if (newPassword.length < 8) {
      setPasswordErr("New password must be at least 8 characters long.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordErr("Passwords do not match.");
      return;
    }
    setSavingPassword(true);
    try {
      await api.changePassword({ currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordMsg("Password updated and other sessions signed out.");
      await loadAccountData();
    } catch (err) {
      setPasswordErr(err instanceof Error ? err.message : "Failed to change password");
    } finally {
      setSavingPassword(false);
    }
  }

  async function handleRevokeSession(session: SessionInfo) {
    await api.revokeSession(session.id);
    if (session.isCurrent) {
      onSignedOut();
      return;
    }
    await loadAccountData();
  }

  async function handleRevokeOthers() {
    await api.revokeOtherSessions();
    await loadAccountData();
  }

  async function handleCreateBudget(e: FormEvent) {
    e.preventDefault();
    if (!newBudgetName.trim()) return;
    setBudgetErr(null);
    setCreatingBudget(true);
    try {
      const res = await api.createBudget({
        name: newBudgetName.trim(),
        currency: newBudgetCurrency.trim().toUpperCase() || "RON",
        switchTo: true,
      });
      setNewBudgetName("");
      onBudgetsChanged(res.activeBudget, res.budgets, true);
      await loadAccountData();
    } catch (err) {
      setBudgetErr(err instanceof Error ? err.message : "Failed to create budget");
    } finally {
      setCreatingBudget(false);
    }
  }

  async function handleSwitchBudget(budgetId: string) {
    setBudgetErr(null);
    try {
      const res = await api.switchBudget(budgetId);
      onBudgetsChanged(res.activeBudget, res.budgets, true);
    } catch (err) {
      setBudgetErr(err instanceof Error ? err.message : "Failed to switch budget");
    }
  }

  async function handleSaveRenameBudget(budgetId: string) {
    if (!editingBudgetName.trim()) return;
    setBudgetErr(null);
    try {
      const res = await api.updateBudget(budgetId, { name: editingBudgetName.trim() });
      setEditingBudgetId(null);
      onBudgetsChanged(res.activeBudget, res.budgets, false);
      await loadAccountData();
    } catch (err) {
      setBudgetErr(err instanceof Error ? err.message : "Failed to rename budget");
    }
  }

  async function handleDeleteBudget(budgetId: string) {
    setBudgetErr(null);
    try {
      const res = await api.deleteBudget(budgetId);
      onBudgetsChanged(res.activeBudget, res.budgets, budgetId === activeBudget.id);
      await loadAccountData();
    } catch (err) {
      setBudgetErr(err instanceof Error ? err.message : "Failed to delete budget");
    }
  }

  async function handleToggleUserActive(u: AdminUserInfo) {
    setAdminErr(null);
    try {
      await api.updateAdminUser(u.id, { isActive: !u.isActive });
      await loadAccountData();
    } catch (err) {
      setAdminErr(err instanceof Error ? err.message : "Failed to update user");
    }
  }

  async function handleToggleUserAdmin(u: AdminUserInfo) {
    setAdminErr(null);
    try {
      await api.updateAdminUser(u.id, { isAdmin: !u.isAdmin });
      await loadAccountData();
    } catch (err) {
      setAdminErr(err instanceof Error ? err.message : "Failed to update user");
    }
  }

  async function handleCreateInvite(e: FormEvent) {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    setAdminErr(null);
    setGeneratedInviteUrl(null);
    setCopiedInvite(false);
    setCreatingInvite(true);
    try {
      const res = await api.createAdminInvitation({
        email: inviteEmail.trim(),
        isAdmin: inviteIsAdmin,
        budgetId: inviteBudgetId || null,
        budgetRole: inviteBudgetId ? inviteBudgetRole : null,
      });
      setInviteEmail("");
      setGeneratedInviteUrl(`${window.location.origin}${res.invitePath}`);
      await loadAccountData();
    } catch (err) {
      setAdminErr(err instanceof Error ? err.message : "Failed to create invitation");
    } finally {
      setCreatingInvite(false);
    }
  }

  async function handleCopyInvite() {
    if (!generatedInviteUrl) return;
    try {
      await navigator.clipboard.writeText(generatedInviteUrl);
      setCopiedInvite(true);
    } catch {
      // clipboard unavailable
    }
  }

  async function handleDeleteInvite(id: string) {
    setAdminErr(null);
    try {
      await api.deleteAdminInvitation(id);
      await loadAccountData();
    } catch (err) {
      setAdminErr(err instanceof Error ? err.message : "Failed to revoke invitation");
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Card 1: Account & Security */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs space-y-5">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Account &amp; Security
            </h3>
          </div>

          <form onSubmit={handleSaveProfile} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block">
                <span className="text-slate-600 dark:text-slate-400">Name</span>
                <input
                  type="text"
                  required
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                />
              </label>
              <label className="block">
                <span className="text-slate-600 dark:text-slate-400">Email</span>
                <input
                  type="email"
                  required
                  value={profileEmail}
                  onChange={(e) => setProfileEmail(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                />
              </label>
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs">
                {profileErr && <span className="text-rose-600 dark:text-rose-400">{profileErr}</span>}
                {!profileErr && profileMsg && (
                  <span className="text-emerald-600 dark:text-emerald-400">{profileMsg}</span>
                )}
              </div>
              <button
                type="submit"
                disabled={savingProfile}
                className="rounded-lg bg-slate-900 dark:bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-slate-800 dark:hover:bg-indigo-500 disabled:opacity-50"
              >
                {savingProfile ? "Saving..." : "Save Profile"}
              </button>
            </div>
          </form>

          <hr className="border-slate-100 dark:border-slate-800" />

          <form onSubmit={handleChangePassword} className="space-y-3 text-xs">
            <div className="font-semibold text-slate-700 dark:text-slate-300">Change Password</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                type="password"
                required
                placeholder="Current password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
              />
              <input
                type="password"
                required
                minLength={8}
                placeholder="New password (8+)"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
              />
              <input
                type="password"
                required
                minLength={8}
                placeholder="Confirm new"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs">
                {passwordErr && (
                  <span className="text-rose-600 dark:text-rose-400">{passwordErr}</span>
                )}
                {!passwordErr && passwordMsg && (
                  <span className="text-emerald-600 dark:text-emerald-400">{passwordMsg}</span>
                )}
              </div>
              <button
                type="submit"
                disabled={savingPassword}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50"
              >
                {savingPassword ? "Updating..." : "Update Password"}
              </button>
            </div>
          </form>

          <hr className="border-slate-100 dark:border-slate-800" />

          <div className="space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300">
                <Monitor className="h-3.5 w-3.5 text-slate-400" />
                <span>Active Sessions ({sessions.length})</span>
              </div>
              {sessions.length > 1 && (
                <button
                  type="button"
                  onClick={() => void handleRevokeOthers()}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:underline"
                >
                  <LogOut className="h-3 w-3" /> Sign out other devices
                </button>
              )}
            </div>

            {loadingSessions && sessions.length === 0 ? (
              <div className="text-slate-500 dark:text-slate-400">Loading sessions...</div>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                {sessions.map((s) => (
                  <div
                    key={s.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                          {summarizeUserAgent(s.userAgent)}
                        </span>
                        {s.isCurrent && (
                          <span className="rounded-full bg-emerald-100 dark:bg-emerald-950/70 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                            Current
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        IP: {s.ipAddress || "unknown"} · Last seen {formatShortDate(s.lastSeenAt)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRevokeSession(s)}
                      className="rounded-md px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400 shrink-0"
                    >
                      {s.isCurrent ? "Sign out" : "Revoke"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Card 2: Budgets (Workspaces) */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Wallet className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Budgets &amp; Workspaces
              </h3>
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {budgets.length} {budgets.length === 1 ? "budget" : "budgets"}
            </span>
          </div>

          <p className="text-xs text-slate-500 dark:text-slate-400">
            Each budget keeps its own transactions, cards, cash wallet, loans, recurring rules, and
            bank imports isolated.
          </p>

          {budgetErr && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {budgetErr}
            </div>
          )}

          <div className="space-y-2">
            {budgets.map((b) => {
              const isEditing = editingBudgetId === b.id;
              return (
                <div
                  key={b.id}
                  className={`rounded-xl border px-3.5 py-2.5 text-xs transition ${
                    b.isActive
                      ? "border-indigo-300 dark:border-indigo-700 bg-indigo-50/50 dark:bg-indigo-950/25"
                      : "border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      {isEditing ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={editingBudgetName}
                            onChange={(e) => setEditingBudgetName(e.target.value)}
                            className="w-full max-w-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveRenameBudget(b.id)}
                            className="rounded bg-indigo-600 p-1 text-white hover:bg-indigo-500"
                            aria-label="Save budget name"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingBudgetId(null)}
                            className="rounded border border-slate-200 dark:border-slate-700 p-1 text-slate-500"
                            aria-label="Cancel rename"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {b.name}
                          </span>
                          <RoleBadge role={b.role} />
                          {b.isActive && (
                            <span className="rounded-full bg-emerald-100 dark:bg-emerald-950/70 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                              Active
                            </span>
                          )}
                        </div>
                      )}
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {b.currency} · {b.memberCount} {b.memberCount === 1 ? "member" : "members"}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {!b.isActive && (
                        <button
                          type="button"
                          onClick={() => void handleSwitchBudget(b.id)}
                          className="rounded-lg border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                        >
                          Switch
                        </button>
                      )}
                      {b.role === "owner" && !isEditing && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingBudgetId(b.id);
                              setEditingBudgetName(b.name);
                            }}
                            title="Rename budget"
                            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-700/70 hover:text-slate-800 dark:hover:text-slate-200"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={budgets.length <= 1}
                            onClick={() => void handleDeleteBudget(b.id)}
                            title={
                              budgets.length <= 1
                                ? "Cannot delete your only budget"
                                : "Delete budget"
                            }
                            className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-35 disabled:cursor-not-allowed"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <form
            onSubmit={handleCreateBudget}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/35 p-3.5 space-y-2.5 text-xs"
          >
            <div className="font-semibold text-slate-700 dark:text-slate-300">
              Create New Budget
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                required
                placeholder="e.g. Household, Business, Vacation..."
                value={newBudgetName}
                onChange={(e) => setNewBudgetName(e.target.value)}
                className="flex-1 min-w-[160px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-3 py-1.5"
              />
              <input
                type="text"
                maxLength={6}
                value={newBudgetCurrency}
                onChange={(e) => setNewBudgetCurrency(e.target.value.toUpperCase())}
                className="w-20 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 font-mono uppercase"
                aria-label="Budget currency"
              />
              <button
                type="submit"
                disabled={creatingBudget || !newBudgetName.trim()}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                {creatingBudget ? "Creating..." : "Create"}
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Card 3: Admin — Users & Invitations */}
      {user.isAdmin && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs space-y-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Users &amp; Invitations (Admin)
              </h3>
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {adminUsers.length} {adminUsers.length === 1 ? "user" : "users"}
            </span>
          </div>

          {adminErr && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {adminErr}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* User Directory */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Registered Users
              </div>
              <div className="space-y-2">
                {adminUsers.map((u) => {
                  const isSelf = u.id === user.id;
                  return (
                    <div
                      key={u.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {u.name}
                          </span>
                          {u.isAdmin && (
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/70 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                              <Shield className="h-2.5 w-2.5" /> Admin
                            </span>
                          )}
                          {!u.isActive && (
                            <span className="rounded-full bg-rose-100 dark:bg-rose-950/70 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 dark:text-rose-300">
                              Disabled
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {u.email} · {u.budgetCount} {u.budgetCount === 1 ? "budget" : "budgets"}
                        </div>
                      </div>

                      {!isSelf && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleToggleUserAdmin(u)}
                            className="rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                          >
                            {u.isAdmin ? "Remove Admin" : "Make Admin"}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleUserActive(u)}
                            className={`rounded-md px-2 py-1 text-[11px] font-medium ${
                              u.isActive
                                ? "border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                                : "border border-emerald-200 dark:border-emerald-900/60 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                            }`}
                          >
                            {u.isActive ? "Deactivate" : "Reactivate"}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Invitations */}
            <div className="space-y-3">
              <form
                onSubmit={handleCreateInvite}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/35 p-3.5 space-y-2.5 text-xs"
              >
                <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300">
                  <UserPlus className="h-3.5 w-3.5 text-indigo-500" />
                  <span>Invite User</span>
                </div>

                <input
                  type="email"
                  required
                  placeholder="invitee@example.com"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-3 py-1.5"
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <select
                    value={inviteBudgetId}
                    onChange={(e) => setInviteBudgetId(e.target.value)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-2.5 py-1.5"
                  >
                    <option value="">Personal budget (separate)</option>
                    {budgets.map((b) => (
                      <option key={b.id} value={b.id}>
                        Join: {b.name}
                      </option>
                    ))}
                  </select>

                  {inviteBudgetId && (
                    <select
                      value={inviteBudgetRole}
                      onChange={(e) => setInviteBudgetRole(e.target.value as BudgetRole)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-2.5 py-1.5"
                    >
                      <option value="editor">Editor (read &amp; write)</option>
                      <option value="viewer">Viewer (read only)</option>
                      <option value="owner">Owner (full control)</option>
                    </select>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={inviteIsAdmin}
                      onChange={(e) => setInviteIsAdmin(e.target.checked)}
                      className="rounded border-slate-300 dark:border-slate-600 text-indigo-600"
                    />
                    <span>Grant admin privileges</span>
                  </label>
                  <button
                    type="submit"
                    disabled={creatingInvite || !inviteEmail.trim()}
                    className="rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    {creatingInvite ? "Creating..." : "Create Invite Link"}
                  </button>
                </div>
              </form>

              {generatedInviteUrl && (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 text-xs space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold text-emerald-800 dark:text-emerald-200">
                    <UserCheck className="h-3.5 w-3.5" />
                    <span>Invite link ready (shown once — share with invitee)</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={generatedInviteUrl}
                      className="flex-1 rounded border border-emerald-200 dark:border-emerald-800 bg-white dark:bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-700 dark:text-slate-200"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCopyInvite()}
                      className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-500"
                    >
                      {copiedInvite ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      {copiedInvite ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              )}

              {adminInvites.length > 0 && (
                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5 text-xs">
                  {adminInvites.map((inv) => {
                    const isAccepted = Boolean(inv.acceptedAt);
                    const isExpired = !isAccepted && inv.expiresAt <= new Date().toISOString();
                    return (
                      <div
                        key={inv.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
                            {inv.email}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {inv.budgetName
                              ? `${inv.budgetName} (${inv.budgetRole ?? "editor"})`
                              : "Personal budget"}
                            {" · "}
                            {isAccepted
                              ? "Accepted"
                              : isExpired
                                ? "Expired"
                                : `Expires ${formatShortDate(inv.expiresAt)}`}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteInvite(inv.id)}
                          className="rounded p-1 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400"
                          title="Delete invitation"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
