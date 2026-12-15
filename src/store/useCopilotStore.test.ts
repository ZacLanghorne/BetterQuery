import { beforeEach, describe, expect, it, vi } from "vitest";
import { tauriApi } from "../lib/tauri-api";
import type {
  CopilotSignInInitiateResult,
  CopilotStatusPayload,
} from "../types/ipc";
import { useCopilotStore } from "./useCopilotStore";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("../lib/tauri-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/tauri-api")>();
  return {
    ...actual,
    tauriApi: {
      ...actual.tauriApi,
      copilotStatus: vi.fn(),
      copilotSignInInitiate: vi.fn(),
      copilotSignOut: vi.fn(),
      copilotListModels: vi.fn().mockResolvedValue([]),
      copilotQuota: vi.fn().mockResolvedValue(null),
    },
  };
});

describe("useCopilotStore auth loading indicators", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCopilotStore.setState({
      status: null,
      statusLoading: false,
      installing: false,
      installMessage: null,
      pendingDeviceAuth: null,
      initiatingSignIn: false,
      confirmingSignIn: false,
      signingOut: false,
      authError: null,
      models: [],
      modelsLoading: false,
      quota: null,
      quotaLoading: false,
    });
  });

  it("sets initiatingSignIn while connecting to GitHub and clears on device code response", async () => {
    let resolveInitiate!: (val: CopilotSignInInitiateResult) => void;
    vi.mocked(tauriApi.copilotSignInInitiate).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveInitiate = resolve;
      })
    );

    const pending = useCopilotStore.getState().initiateSignIn();
    expect(useCopilotStore.getState().initiatingSignIn).toBe(true);

    // Concurrent call while already initiating is ignored
    await expect(useCopilotStore.getState().initiateSignIn()).resolves.toBeNull();
    expect(tauriApi.copilotSignInInitiate).toHaveBeenCalledTimes(1);

    const devicePayload: CopilotSignInInitiateResult = {
      status: "PromptUserDeviceFlow",
      userCode: "ABCD-1234",
      verificationUri: "https://github.com/login/device",
      expiresIn: 900,
      username: null,
    };
    resolveInitiate(devicePayload);

    await expect(pending).resolves.toEqual(devicePayload);
    expect(useCopilotStore.getState().initiatingSignIn).toBe(false);
    expect(useCopilotStore.getState().pendingDeviceAuth).toEqual(devicePayload);
    expect(useCopilotStore.getState().authError).toBeNull();
  });

  it("handles AlreadySignedIn and resets initiatingSignIn on error", async () => {
    const okStatus: CopilotStatusPayload = {
      engineInstalled: true,
      engineSource: "managed",
      enginePath: null,
      nodeVersion: "20.11.0",
      running: true,
      authStatus: "OK",
      username: "octocat",
      enterpriseUri: null,
      error: null,
    };
    vi.mocked(tauriApi.copilotSignInInitiate).mockResolvedValueOnce({
      status: "AlreadySignedIn",
      userCode: null,
      verificationUri: null,
      expiresIn: null,
      username: "octocat",
    });
    vi.mocked(tauriApi.copilotStatus).mockResolvedValueOnce(okStatus);

    await useCopilotStore.getState().initiateSignIn();
    expect(useCopilotStore.getState().initiatingSignIn).toBe(false);
    expect(useCopilotStore.getState().pendingDeviceAuth).toBeNull();

    vi.mocked(tauriApi.copilotSignInInitiate).mockRejectedValueOnce(
      new Error("Network timeout")
    );
    await expect(useCopilotStore.getState().initiateSignIn()).resolves.toBeNull();
    expect(useCopilotStore.getState().initiatingSignIn).toBe(false);
    expect(useCopilotStore.getState().authError).toBe("Network timeout");
  });

  it("sets signingOut during signOut and resets on success and failure", async () => {
    let resolveSignOut!: (val: CopilotStatusPayload) => void;
    vi.mocked(tauriApi.copilotSignOut).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSignOut = resolve;
      })
    );

    const signedOutStatus: CopilotStatusPayload = {
      engineInstalled: true,
      engineSource: "managed",
      enginePath: null,
      nodeVersion: "20.11.0",
      running: true,
      authStatus: "NotSignedIn",
      username: null,
      enterpriseUri: null,
      error: null,
    };

    const pending = useCopilotStore.getState().signOut();
    expect(useCopilotStore.getState().signingOut).toBe(true);

    resolveSignOut(signedOutStatus);
    await pending;
    expect(useCopilotStore.getState().signingOut).toBe(false);
    expect(useCopilotStore.getState().status).toEqual(signedOutStatus);

    vi.mocked(tauriApi.copilotSignOut).mockRejectedValueOnce(
      new Error("Failed to sign out")
    );
    await useCopilotStore.getState().signOut();
    expect(useCopilotStore.getState().signingOut).toBe(false);
    expect(useCopilotStore.getState().authError).toBe("Failed to sign out");
  });
});
