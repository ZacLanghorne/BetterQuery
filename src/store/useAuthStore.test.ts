import { beforeEach, describe, expect, it, vi } from "vitest";
import { tauriApi } from "../lib/tauri-api";
import type { AdcStatus, ConnectionProfile } from "../types/ipc";
import { useAuthStore } from "./useAuthStore";

vi.mock("../lib/tauri-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/tauri-api")>();
  return {
    ...actual,
    tauriApi: {
      ...actual.tauriApi,
      detectAdc: vi.fn(),
      gcloudAdcLogin: vi.fn(),
      oauthSignOut: vi.fn(),
      profilesList: vi.fn(),
    },
  };
});

describe("useAuthStore gcloudAdcLogin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      profile: null,
      profiles: [],
      adcStatus: null,
      oauthDefaults: null,
      loading: false,
      testing: false,
      adcChecking: false,
      oauthSigningIn: false,
      oauthSigningOut: false,
      gcloudLoggingIn: false,
      testResult: null,
      testError: null,
    });
  });

  it("updates adcStatus and clears gcloudLoggingIn on success", async () => {
    const readyStatus: AdcStatus = {
      found: true,
      sourcePath: "C:\\Users\\dev\\AppData\\Roaming\\gcloud\\application_default_credentials.json",
      credentialType: "authorized_user",
      clientEmail: null,
      quotaProjectId: "demo-project",
      message: "Google Application Default Credentials (authorized_user) detected.",
    };
    vi.mocked(tauriApi.gcloudAdcLogin).mockResolvedValue(readyStatus);

    const result = await useAuthStore.getState().gcloudAdcLogin();

    expect(result).toEqual(readyStatus);
    expect(useAuthStore.getState().adcStatus).toEqual(readyStatus);
    expect(useAuthStore.getState().gcloudLoggingIn).toBe(false);
    expect(useAuthStore.getState().testError).toBeNull();
  });

  it("normalizes backend error and resets gcloudLoggingIn on failure", async () => {
    vi.mocked(tauriApi.gcloudAdcLogin).mockRejectedValue({
      code: "AUTH_ERROR",
      message: "Google Cloud CLI (`gcloud`) was not found.",
    });

    await expect(useAuthStore.getState().gcloudAdcLogin()).rejects.toMatchObject({
      code: "AUTH_ERROR",
    });

    expect(useAuthStore.getState().gcloudLoggingIn).toBe(false);
    expect(useAuthStore.getState().testError).toBe(
      "Google Cloud CLI (`gcloud`) was not found."
    );
  });

  it("rejects concurrent gcloudAdcLogin calls while one is already in progress", async () => {
    let resolvePending!: (value: AdcStatus) => void;
    const pendingPromise = new Promise<AdcStatus>((resolve) => {
      resolvePending = resolve;
    });
    vi.mocked(tauriApi.gcloudAdcLogin).mockReturnValueOnce(pendingPromise);

    const first = useAuthStore.getState().gcloudAdcLogin();
    expect(useAuthStore.getState().gcloudLoggingIn).toBe(true);

    await expect(useAuthStore.getState().gcloudAdcLogin()).rejects.toThrow(
      "gcloud ADC login is already in progress."
    );
    expect(tauriApi.gcloudAdcLogin).toHaveBeenCalledTimes(1);

    const readyStatus: AdcStatus = {
      found: true,
      sourcePath: null,
      credentialType: "authorized_user",
      clientEmail: null,
      quotaProjectId: null,
      message: "ADC ready",
    };
    resolvePending(readyStatus);
    await expect(first).resolves.toEqual(readyStatus);
    expect(useAuthStore.getState().gcloudLoggingIn).toBe(false);
  });

  it("tracks adcChecking during refreshAdcStatus and resets on completion", async () => {
    let resolveAdc!: (value: AdcStatus) => void;
    vi.mocked(tauriApi.detectAdc).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveAdc = resolve;
      })
    );

    const pending = useAuthStore.getState().refreshAdcStatus();
    expect(useAuthStore.getState().adcChecking).toBe(true);

    // Concurrent call is ignored while checking
    await useAuthStore.getState().refreshAdcStatus();
    expect(tauriApi.detectAdc).toHaveBeenCalledTimes(1);

    const ready: AdcStatus = {
      found: true,
      sourcePath: null,
      credentialType: "authorized_user",
      clientEmail: null,
      quotaProjectId: "p",
      message: "ADC ok",
    };
    resolveAdc(ready);
    await pending;
    expect(useAuthStore.getState().adcChecking).toBe(false);
    expect(useAuthStore.getState().adcStatus).toEqual(ready);
  });

  it("tracks oauthSigningOut during oauthSignOut", async () => {
    let resolveSignOut!: (value: ConnectionProfile) => void;
    vi.mocked(tauriApi.oauthSignOut).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSignOut = resolve;
      })
    );
    const updatedProfile: ConnectionProfile = {
      id: "prof-1",
      name: "Default",
      authType: "oauth_pkce",
      serviceAccountPath: null,
      oauthClientId: null,
      oauthClientSecret: null,
      oauthAccountEmail: null,
      billingProjectId: "proj",
      defaultLocation: "US",
      visibleProjects: [],
      isActive: true,
      createdAt: 0,
      updatedAt: 0,
    };
    vi.mocked(tauriApi.profilesList).mockResolvedValue([updatedProfile]);

    const pending = useAuthStore.getState().oauthSignOut();
    expect(useAuthStore.getState().oauthSigningOut).toBe(true);

    resolveSignOut(updatedProfile);
    await expect(pending).resolves.toEqual(updatedProfile);
    expect(useAuthStore.getState().oauthSigningOut).toBe(false);
  });
});
