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
  adcStatus: AdcStatus | null;
  oauthDefaults: OAuthClientConfig | null;
  loading: boolean;
  testing: boolean;
  oauthSigningIn: boolean;
  testResult: ConnectionTestResult | null;
  testError: string | null;
  init: () => Promise<void>;
  refreshAdcStatus: () => Promise<void>;
  saveProfile: (profile: ConnectionProfile) => Promise<ConnectionProfile>;
  testConnection: (profileOverride?: ConnectionProfile) => Promise<void>;
  oauthSignIn: (profileOverride?: ConnectionProfile) => Promise<ConnectionProfile>;
  oauthSignOut: () => Promise<ConnectionProfile>;
}

export const useAuthStore = create<AuthState>((set) => ({
  profile: null,
  adcStatus: null,
  oauthDefaults: null,
  loading: true,
  testing: false,
  oauthSigningIn: false,
  testResult: null,
  testError: null,

  init: async () => {
    set({ loading: true });
    try {
      const [profile, adcStatus, oauthDefaults] = await Promise.all([
        tauriApi.getActiveProfile(),
        tauriApi.detectAdc(),
        tauriApi.getOAuthDefaults(),
      ]);
      set({ profile, adcStatus, oauthDefaults, loading: false });
    } catch {
      set({ loading: false });
    }
  },

  refreshAdcStatus: async () => {
    const adcStatus = await tauriApi.detectAdc();
    set({ adcStatus });
  },

  saveProfile: async (profile) => {
    const saved = await tauriApi.saveProfile(profile);
    const oauthDefaults = await tauriApi.getOAuthDefaults();
    set({ profile: saved, oauthDefaults, testResult: null, testError: null });
    return saved;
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
      const oauthDefaults = await tauriApi.getOAuthDefaults();
      set({
        profile: updated,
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
    const updated = await tauriApi.oauthSignOut();
    set({ profile: updated, testResult: null, testError: null });
    return updated;
  },
}));
