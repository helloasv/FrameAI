import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UpdateProvider, useUpdate } from "@/contexts/UpdateContext";

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  status: vi.fn(),
  download: vi.fn(),
  listen: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("@/lib/api/settings", () => ({
  settingsApi: {
    getAutoUpdateStatus: mocks.status,
    downloadAppUpdate: mocks.download,
  },
}));
vi.mock("@/lib/updater", () => ({ checkForUpdate: mocks.check }));

let ctx: ReturnType<typeof useUpdate>;
function Probe() {
  ctx = useUpdate();
  return (
    <div data-testid="probe">
      {String(ctx.hasUpdate)}:{ctx.updateInfo?.availableVersion ?? "-"}
    </div>
  );
}
function renderProvider() {
  render(
    <UpdateProvider>
      <Probe />
    </UpdateProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("FrameAI upstream auto-update isolation", () => {
  it("does not check, download or subscribe during production startup", async () => {
    vi.stubEnv("DEV", false);
    renderProvider();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120000);
    });
    expect(mocks.check).not.toHaveBeenCalled();
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.listen).not.toHaveBeenCalled();
    expect(screen.getByTestId("probe")).toHaveTextContent("false:-");
  });

  it("keeps legacy explicit update actions inert", async () => {
    renderProvider();
    await act(async () => {
      expect(await ctx.checkUpdate()).toBe(false);
      await ctx.refreshAutoUpdate();
      await ctx.startAutoDownload();
      ctx.resetDismiss();
      ctx.dismissUpdate();
    });
    expect(mocks.check).not.toHaveBeenCalled();
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
    expect(ctx).toMatchObject({
      hasUpdate: false,
      isChecking: false,
      error: null,
      isDismissed: true,
      readyUpdate: null,
      autoUpdateSupported: false,
      autoUpdateDownloading: false,
    });
  });

  it("ignores upstream cached ready packages and enabled settings", async () => {
    mocks.status.mockResolvedValue({
      supported: true,
      enabled: true,
      downloading: false,
      ready: { version: "9.9.9" },
      routingInUse: true,
    });
    renderProvider();
    await act(async () => {
      await ctx.refreshAutoUpdate();
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(ctx.readyUpdate).toBeNull();
    expect(ctx.updateInfo).toBeNull();
    expect(ctx.hasUpdate).toBe(false);
    expect(mocks.status).not.toHaveBeenCalled();
  });
});
