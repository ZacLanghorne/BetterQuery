import { open } from "@tauri-apps/plugin-dialog";
import {
  CheckCircle2,
  Copy,
  FileKey,
  FolderOpen,
  FolderPlus,
  Loader2,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  ShieldAlert,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { normalizeIpcError } from "../lib/tauri-api";
import { useAuthStore } from "../store/useAuthStore";
import { useExplorerStore } from "../store/useExplorerStore";
import { useToastStore } from "../store/useToastStore";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import type { AuthType, ConnectionProfile } from "../types/ipc";

const COMMON_LOCATIONS = [
  "US",
  "EU",
  "us-central1",
  "us-east1",
  "us-west1",
  "europe-west1",
  "europe-west2",
  "asia-northeast1",
];

interface ConnectionModalProps {
  openModal: boolean;
  onClose: () => void;
}

export function ConnectionModal({ openModal, onClose }: ConnectionModalProps) {
  const {
    profile,
    profiles,
    adcStatus,
    oauthDefaults,
    testing,
    adcChecking,
    oauthSigningIn,
    oauthSigningOut,
    gcloudLoggingIn,
    testResult,
    testError,
    refreshAdcStatus,
    gcloudAdcLogin,
    saveProfile,
    switchProfile,
    createProfile,
    deleteProfile,
    testConnection,
    oauthSignIn,
    oauthSignOut,
  } = useAuthStore();
  const { showToast } = useToastStore();
  const { activeTabId, setTabLocation } = useWorkspaceStore();

  const [profileName, setProfileName] = useState("Default");
  const [authType, setAuthType] = useState<AuthType>("adc");
  const [billingProjectId, setBillingProjectId] = useState("");
  const [defaultLocation, setDefaultLocation] = useState("US");
  const [serviceAccountPath, setServiceAccountPath] = useState("");
  const [oauthClientId, setOauthClientId] = useState("");
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [visibleProjectsText, setVisibleProjectsText] = useState("bigquery-public-data");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!openModal || !profile) return;
    setProfileName(profile.name || "Default");
    setAuthType(profile.authType);
    setBillingProjectId(profile.billingProjectId);
    setDefaultLocation(profile.defaultLocation || "US");
    setServiceAccountPath(profile.serviceAccountPath ?? "");
    setOauthClientId(profile.oauthClientId ?? "");
    setOauthClientSecret(profile.oauthClientSecret ?? "");
    setVisibleProjectsText(profile.visibleProjects.join(", "));
    setSaveError(null);
  }, [openModal, profile]);

  if (!openModal || !profile) return null;

  const buildDraftProfile = (): ConnectionProfile => {
    const visibleProjects = visibleProjectsText
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    return {
      ...profile,
      name: profileName.trim() || "Default",
      authType,
      billingProjectId: billingProjectId.trim(),
      defaultLocation: defaultLocation.trim() || "US",
      serviceAccountPath: serviceAccountPath.trim() || null,
      oauthClientId: oauthClientId.trim() || null,
      oauthClientSecret: oauthClientSecret.trim() || null,
      visibleProjects,
      isActive: true,
    };
  };

  const handleSwitchProfile = async (nextId: string) => {
    if (!nextId || nextId === profile.id) return;
    setSaveError(null);
    try {
      const switched = await switchProfile(nextId);
      if (activeTabId) {
        setTabLocation(activeTabId, switched.defaultLocation || "US");
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateProfile = async () => {
    setSaveError(null);
    try {
      await createProfile();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDuplicateProfile = async () => {
    setSaveError(null);
    try {
      const draft = buildDraftProfile();
      await createProfile({
        ...draft,
        name: `${draft.name} Copy`,
        oauthAccountEmail: null,
      });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteProfile = async () => {
    if (profiles.length <= 1) return;
    setSaveError(null);
    try {
      await deleteProfile(profile.id);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBrowseKeyFile = async () => {
    const selected = await open({
      multiple: false,
      title: "Select Google Service Account JSON Key",
      filters: [{ name: "JSON Key", extensions: ["json"] }],
    });
    if (typeof selected === "string") {
      setServiceAccountPath(selected);
    }
  };

  const handleOAuthSignIn = async () => {
    setSaveError(null);
    try {
      await oauthSignIn(buildDraftProfile());
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOAuthSignOut = async () => {
    setSaveError(null);
    try {
      await oauthSignOut();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleGcloudAdcLogin = async () => {
    setSaveError(null);
    try {
      const status = await gcloudAdcLogin();
      if (status.found) {
        showToast("Google ADC credentials updated.", "success");
      } else {
        showToast(status.message, "info", 4500);
      }
    } catch (err) {
      setSaveError(normalizeIpcError(err).message);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await saveProfile(buildDraftProfile());
      if (activeTabId) {
        setTabLocation(activeTabId, saved.defaultLocation);
      }
      setSaving(false);
      onClose();
    } catch (err) {
      setSaving(false);
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTest = async () => {
    await testConnection(buildDraftProfile());
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">
              BigQuery Connection & Authentication
            </h2>
            <p className="text-xs text-zinc-400">
              Configure credentials, billing project, default location, and visible projects.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-5 text-xs">
          {/* Connection Profile Selector & Actions */}
          <div className="space-y-2.5 rounded-lg border border-zinc-800 bg-zinc-900/40 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-zinc-200">
                Connection Profile ({profiles.length || 1})
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleCreateProfile()}
                  title="Create a new connection profile (e.g. Dev, Staging, Prod)"
                  className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-200 hover:border-zinc-600 hover:bg-zinc-800"
                >
                  <Plus className="h-3 w-3 text-sky-400" />
                  New
                </button>
                <button
                  type="button"
                  onClick={() => void handleDuplicateProfile()}
                  title="Duplicate current profile settings"
                  className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-200 hover:border-zinc-600 hover:bg-zinc-800"
                >
                  <Copy className="h-3 w-3 text-zinc-400" />
                  Duplicate
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteProfile()}
                  disabled={profiles.length <= 1}
                  title={
                    profiles.length <= 1
                      ? "Cannot delete the last remaining profile"
                      : "Delete active profile"
                  }
                  className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-rose-300 hover:border-rose-500/40 hover:bg-rose-500/10 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Trash2 className="h-3 w-3" />
                  Delete
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] text-zinc-400">
                  Switch Active Profile
                </label>
                <select
                  value={profile.id}
                  onChange={(e) => void handleSwitchProfile(e.target.value)}
                  className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
                >
                  {(profiles.length > 0 ? profiles : [profile]).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name || "Default"} —{" "}
                      {p.billingProjectId.trim() || "unconfigured"}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-zinc-400">
                  Profile Name
                </label>
                <input
                  type="text"
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  placeholder="Dev / Staging / Prod"
                  className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-zinc-300">
              Authentication Method
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: "adc", label: "Google ADC", sub: "gcloud default" },
                  { id: "service_account", label: "Service Account", sub: "JSON key file" },
                  { id: "oauth_pkce", label: "Browser OAuth2", sub: "PKCE + Keyring" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setAuthType(opt.id)}
                  className={`rounded-lg border p-2.5 text-left transition ${
                    authType === opt.id
                      ? "border-sky-500 bg-sky-500/10 text-zinc-100"
                      : "border-zinc-800 bg-zinc-900/50 text-zinc-400 hover:border-zinc-700"
                  }`}
                >
                  <div className="font-medium">{opt.label}</div>
                  <div className="text-[11px] text-zinc-500">{opt.sub}</div>
                </button>
              ))}
            </div>
          </div>

          {authType === "adc" && (
            <div className="space-y-2.5 rounded-lg border border-zinc-800 bg-zinc-900/50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-zinc-200">
                  Application Default Credentials
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void refreshAdcStatus()}
                    disabled={adcChecking || gcloudLoggingIn}
                    className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-sky-400 hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${adcChecking ? "animate-spin" : ""}`}
                    />
                    {adcChecking ? "Checking..." : "Re-check"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleGcloudAdcLogin()}
                    disabled={gcloudLoggingIn}
                    title="Run gcloud auth application-default login"
                    className="flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    {gcloudLoggingIn ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Terminal className="h-3.5 w-3.5" />
                    )}
                    {gcloudLoggingIn
                      ? "Waiting for browser..."
                      : adcStatus?.found
                        ? "Re-authenticate with gcloud"
                        : "Run gcloud ADC Login"}
                  </button>
                </div>
              </div>
              <p className="text-zinc-400">{adcStatus?.message}</p>
              {adcStatus?.sourcePath && (
                <p className="font-mono-code text-[11px] text-zinc-500">
                  {adcStatus.sourcePath}
                </p>
              )}
              {!adcStatus?.found && (
                <p className="rounded bg-zinc-950 p-2 font-mono-code text-[11px] text-amber-300">
                  gcloud auth application-default login
                </p>
              )}
            </div>
          )}

          {authType === "service_account" && (
            <div>
              <label className="mb-1.5 block font-medium text-zinc-300">
                Service Account JSON Key Path
              </label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <FileKey className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-zinc-500" />
                  <input
                    type="text"
                    value={serviceAccountPath}
                    onChange={(e) => setServiceAccountPath(e.target.value)}
                    placeholder="C:\keys\bigquery-sa.json"
                    className="w-full rounded-md border border-zinc-800 bg-zinc-900 py-2 pr-3 pl-8 font-mono-code text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void handleBrowseKeyFile()}
                  className="flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-200 hover:bg-zinc-800"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Browse
                </button>
              </div>
              <p className="mt-1 text-[11px] text-zinc-500">
                Only the file path is saved in SQLite; private keys are read on demand.
              </p>
            </div>
          )}

          {authType === "oauth_pkce" && (
            <div className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900/50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-medium text-zinc-200">
                    Browser OAuth2 (PKCE)
                  </div>
                  <div className="text-[11px] text-zinc-400">
                    {profile.oauthAccountEmail
                      ? `Signed in as ${profile.oauthAccountEmail}`
                      : "Refresh token stored securely in Windows Credential Manager."}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {profile.oauthAccountEmail && (
                    <button
                      type="button"
                      disabled={oauthSigningOut || oauthSigningIn}
                      onClick={() => void handleOAuthSignOut()}
                      className="flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                    >
                      {oauthSigningOut ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <LogOut className="h-3.5 w-3.5" />
                      )}
                      {oauthSigningOut ? "Signing out..." : "Sign out"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleOAuthSignIn()}
                    disabled={oauthSigningIn || oauthSigningOut}
                    className="flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    {oauthSigningIn ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <LogIn className="h-3.5 w-3.5" />
                    )}
                    {oauthSigningIn
                      ? "Waiting for browser..."
                      : profile.oauthAccountEmail
                        ? "Re-authenticate"
                        : "Sign in with Google"}
                  </button>
                </div>
              </div>

              <div className="border-t border-zinc-800 pt-2.5">
                <label className="mb-1 block text-zinc-400">
                  OAuth2 Client ID (optional override — sensible default active)
                </label>
                <input
                  type="text"
                  value={oauthClientId}
                  onChange={(e) => setOauthClientId(e.target.value)}
                  placeholder={oauthDefaults?.clientId ?? "Using BetterQuery default Client ID"}
                  className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono-code text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-zinc-400">
                  OAuth2 Client Secret (optional override)
                </label>
                <input
                  type="password"
                  value={oauthClientSecret}
                  onChange={(e) => setOauthClientSecret(e.target.value)}
                  placeholder="Leave blank to use default"
                  className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono-code text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block font-medium text-zinc-300">
                Default Billing Project ID *
              </label>
              <input
                type="text"
                value={billingProjectId}
                onChange={(e) => setBillingProjectId(e.target.value)}
                placeholder="my-gcp-billing-project"
                className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono-code text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1.5 block font-medium text-zinc-300">
                Default Processing Location
              </label>
              <select
                value={defaultLocation}
                onChange={(e) => setDefaultLocation(e.target.value)}
                className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
              >
                {COMMON_LOCATIONS.map((loc) => (
                  <option key={loc} value={loc}>
                    {loc}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label className="block font-medium text-zinc-300">
                Visible GCP Projects (comma-separated)
              </label>
              <button
                type="button"
                onClick={() => useExplorerStore.getState().setProjectPickerOpen(true)}
                className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-sky-300 hover:border-zinc-600 hover:bg-zinc-800"
              >
                <FolderPlus className="h-3 w-3" />
                Browse &amp; Manage...
              </button>
            </div>
            <input
              type="text"
              value={visibleProjectsText}
              onChange={(e) => setVisibleProjectsText(e.target.value)}
              placeholder="my-gcp-project, bigquery-public-data"
              className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono-code text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
            />
          </div>

          {testResult && (
            <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-emerald-300">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{testResult.message}</span>
            </div>
          )}

          {(testError || saveError) && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-rose-300">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{testError ?? saveError}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-zinc-800 bg-zinc-950 px-5 py-3">
          <button
            type="button"
            onClick={() => void handleTest()}
            disabled={testing}
            className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
          >
            {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{testing ? "Testing..." : "Test Connection"}</span>
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-3 py-1.5 text-xs text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{saving ? "Saving..." : "Save Profile"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
