import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UpdateProvider, useUpdate } from "@/contexts/UpdateContext";
import { readStoredView, VIEW_STORAGE_KEY } from "@/lib/navigation";

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  status: vi.fn(),
  download: vi.fn(),
}));
vi.mock("@/lib/updater", () => ({ checkForUpdate: mocks.check }));
vi.mock("@/lib/api/settings", () => ({
  settingsApi: {
    getAutoUpdateStatus: mocks.status,
    downloadAppUpdate: mocks.download,
  },
}));

function Probe() {
  const update = useUpdate();
  return (
    <button
      onClick={() => {
        void update.checkUpdate();
        void update.refreshAutoUpdate();
        void update.startAutoDownload();
      }}
    >
      check
    </button>
  );
}

describe("FrameAI native entry and updates", () => {
  afterEach(() => {
    localStorage.clear();
    vi.useRealTimers();
  });

  it("opens the original Auth Center on a fresh install and preserves saved pages", () => {
    localStorage.clear();
    expect(readStoredView()).toBe("auth");
    localStorage.setItem(VIEW_STORAGE_KEY, "usage");
    expect(readStoredView()).toBe("usage");
    localStorage.setItem(VIEW_STORAGE_KEY, "unknown");
    expect(readStoredView()).toBe("auth");
  });

  it("never calls upstream checks or downloads on startup or explicit requests", async () => {
    vi.useFakeTimers();
    const { getByRole } = render(
      <UpdateProvider>
        <Probe />
      </UpdateProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120000);
      getByRole("button").click();
    });
    expect(mocks.check).not.toHaveBeenCalled();
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
  });
});
