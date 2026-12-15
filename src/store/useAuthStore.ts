import { create } from "zustand";
import { normalizeIpcError, tauriApi } from "../lib/tauri-api";
import type {
  AdcStatus,
  ConnectionProfile,
  ConnectionTestResult,
  OAuthClientConfig,
} from "../types/ipc";

interface AuthState {
  profile: ConnectionProfile | null;
  profiles: ConnectionProfile[];
  adcStatus: AdcStatus | null;
  oauthDefaults: OAuthClientConfig | null;
  loading: boolean;
  testing: boolean;
  adcChecking: boolean;
  oauthSigningIn: boolean;
  oauthSigningOut: boolean;
  gcloudLoggingIn: boolean;
  testResult: ConnectionTestResult | null;
  testError: string | null;
  init: () => Promise<void>;
  refreshAdcStatus: () => Promise<void>;
  gcloudAdcLogin: () => Promise<AdcStatus>;
  saveProfile: (profile: ConnectionProfile) => Promise<ConnectionProfile>;
  switchProfile: (profileId: string) => Promise<ConnectionProfile>;
  createProfile: (base?: Partial<ConnectionProfile>) => Promise<ConnectionProfile>;
  deleteProfile: (profileId: string) => Promise<ConnectionProfile>;
  testConnection: (profileOverride?: ConnectionProfile) => Promise<void>;
  oauthSignIn: (profileOverride?: ConnectionProfile) => Promise<ConnectionProfile>;
  oauthSignOut: () => Promise<ConnectionProfile>;
}

function nextDefaultProfileName(existing: ConnectionProfile[]): string {
  const taken = new Set(existing.map((p) => p.name.trim().toLowerCase()));
  let idx = existing.length + 1;
  while (taken.has(`profile ${idx}`)) {
    idx += 1;
  }
  return `Profile ${idx}`;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  profile: null,
  profiles: [],
  adcStatus: null,
  oauthDefaults: null,
  loading: true,
  testing: false,
  adcChecking: false,
  oauthSigningIn: false,
  oauthSigningOut: false,
  gcloudLoggingIn: false,
  testResult: null,
  testError: null,

  init: async () => {
    set({ loading: true });
    try {
      const [profile, profiles, adcStatus, oauthDefaults] = await Promise.all([
        tauriApi.getActiveProfile(),
        tauriApi.profilesList(),
        tauriApi.detectAdc(),
        tauriApi.getOAuthDefaults(),
      ]);
      set({ profile, profiles, adcStatus, oauthDefaults, loading: false });
    } catch {
      set({ loading: false });
    }
  },

  refreshAdcStatus: async () => {
    if (get().adcChecking) return;
    set({ adcChecking: true });
    try {
      const adcStatus = await tauriApi.detectAdc();
      set({ adcStatus, adcChecking: false });
    } catch {
      set({ adcChecking: false });
    }
  },

  gcloudAdcLogin: async () => {
    if (get().gcloudLoggingIn) {
      throw new Error("gcloud ADC login is already in progress.");
    }
    set({ gcloudLoggingIn: true, testResult: null, testError: null });
    try {
      const adcStatus = await tauriApi.gcloudAdcLogin();
      set({ adcStatus, gcloudLoggingIn: false, testError: null });
      return adcStatus;
    } catch (err) {
      const normalized = normalizeIpcError(err);
      set({ gcloudLoggingIn: false, testError: normalized.message });
      throw err;
    }
  },

  saveProfile: async (profile) => {
    const saved = await tauriApi.saveProfile(profile);
    const [profiles, oauthDefaults] = await Promise.all([
      tauriApi.profilesList(),
      tauriApi.getOAuthDefaults(),
    ]);
    set({
      profile: saved,
      profiles,
      oauthDefaults,
      testResult: null,
      testError: null,
    });
    return saved;
  },

  switchProfile: async (profileId) => {
    const active = await tauriApi.profileSetActive(profileId);
    const [profiles, oauthDefaults] = await Promise.all([
      tauriApi.profilesList(),
      tauriApi.getOAuthDefaults(),
    ]);
    set({
      profile: active,
      profiles,
      oauthDefaults,
      testResult: null,
      testError: null,
    });
    return active;
  },

  createProfile: async (base) => {
    const existing = get().profiles;
    const now = Math.floor(Date.now() / 1000);
    const draft: ConnectionProfile = {
      id:
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `profile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: base?.name?.trim() || nextDefaultProfileName(existing),
      authType: base?.authType ?? "adc",
      serviceAccountPath: base?.serviceAccountPath ?? null,
      oauthClientId: base?.oauthClientId ?? null,
      oauthClientSecret: base?.oauthClientSecret ?? null,
      oauthAccountEmail: base?.oauthAccountEmail ?? null,
      billingProjectId: base?.billingProjectId ?? "",
      defaultLocation: base?.defaultLocation ?? "US",
      visibleProjects: base?.visibleProjects ?? ["bigquery-public-data"],
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };
    const saved = await tauriApi.saveProfile(draft);
    const [profiles, oauthDefaults] = await Promise.all([
      tauriApi.profilesList(),
      tauriApi.getOAuthDefaults(),
    ]);
    set({
      profile: saved,
      profiles,
      oauthDefaults,
      testResult: null,
      testError: null,
    });
    return saved;
  },

  deleteProfile: async (profileId) => {
    const nextActive = await tauriApi.profileDelete(profileId);
    const [profiles, oauthDefaults] = await Promise.all([
      tauriApi.profilesList(),
      tauriApi.getOAuthDefaults(),
    ]);
    set({
      profile: nextActive,
      profiles,
      oauthDefaults,
      testResult: null,
      testError: null,
    });
    return nextActive;
  },

  testConnection: async (profileOverride) => {
    set({ testing: true, testResult: null, testError: null });
    try {
      const result = await tauriApi.testConnection(profileOverride);
      set({ testing: false, testResult: result, testError: null });
    } catch (err) {
      const normalized = normalizeIpcError(err);
      set({ testing: false, testResult: null, testError: normalized.message });
    }
  },

  oauthSignIn: async (profileOverride) => {
    set({ oauthSigningIn: true, testResult: null, testError: null });
    try {
      const updated = await tauriApi.oauthSignIn(profileOverride);
      const [profiles, oauthDefaults] = await Promise.all([
        tauriApi.profilesList(),
        tauriApi.getOAuthDefaults(),
      ]);
      set({
        profile: updated,
        profiles,
        oauthDefaults,
        oauthSigningIn: false,
        testError: null,
      });
      return updated;
    } catch (err) {
      const normalized = normalizeIpcError(err);
      set({ oauthSigningIn: false, testError: normalized.message });
      throw err;
    }
  },

  oauthSignOut: async () => {
    if (get().oauthSigningOut) {
      throw new Error("Google OAuth sign out is already in progress.");
    }
    set({ oauthSigningOut: true, testError: null });
    try {
      const updated = await tauriApi.oauthSignOut();
      const profiles = await tauriApi.profilesList();
      set({
        profile: updated,
        profiles,
        oauthSigningOut: false,
        testResult: null,
        testError: null,
      });
      return updated;
    } catch (err) {
      const normalized = normalizeIpcError(err);
      set({ oauthSigningOut: false, testError: normalized.message });
      throw err;
    }
  },
}));
