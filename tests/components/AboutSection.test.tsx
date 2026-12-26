import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AboutSection } from "@/components/settings/AboutSection";

const mocks = vi.hoisted(() => ({
  getVersion: vi.fn(),
  openExternal: vi.fn(),
  startTour: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: mocks.getVersion }));
vi.mock("@/lib/api", () => ({
  settingsApi: { openExternal: mocks.openExternal },
}));
vi.mock("@/lib/onboardingTour", () => ({
  startOnboardingTour: mocks.startTour,
}));
vi.mock("@/lib/toast", () => ({ toast: { error: mocks.error } }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getVersion.mockResolvedValue("0.4.0");
  mocks.openExternal.mockResolvedValue(undefined);
});

describe("FrameAI AboutSection", () => {
  it("shows local version, FrameAI brand and upstream license attribution", async () => {
    render(<AboutSection isPortable={false} />);
    expect(
      await screen.findByText("common.version v0.4.0"),
    ).toBeInTheDocument();
    expect(screen.getByText("FrameAI")).toBeInTheDocument();
    expect(
      screen.getByText("Based on CC Switch v4.0.62 · MIT License"),
    ).toBeInTheDocument();
    expect(screen.queryByText("settings.portableMode")).not.toBeInTheDocument();
  });

  it("retains portable mode and manual onboarding replay", async () => {
    render(<AboutSection isPortable />);
    await screen.findByText("common.version v0.4.0");
    expect(screen.getByText("settings.portableMode")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "tutorial.open" }),
    );
    expect(mocks.startTour).toHaveBeenCalledTimes(1);
  });

  it("opens only the FrameAI releases destination through the safe opener", async () => {
    render(
      <AboutSection
        isPortable={false}
        autoUpdateEnabled
        onAutoSave={vi.fn()}
      />,
    );
    await screen.findByText("common.version v0.4.0");
    expect(mocks.openExternal).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole("button", { name: "settings.releaseNotes" }),
    );
    expect(mocks.openExternal).toHaveBeenCalledTimes(1);
    expect(mocks.openExternal).toHaveBeenCalledWith(
      "https://github.com/helloasv/FrameAI/releases",
    );
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: /checkForUpdates|updateTo|officialWebsite|starOnGithub/,
      }),
    ).not.toBeInTheDocument();
  });

  it("reports a failed release-page opener", async () => {
    mocks.openExternal.mockRejectedValueOnce(new Error("unavailable"));
    render(<AboutSection isPortable={false} />);
    await userEvent.click(
      screen.getByRole("button", { name: "settings.releaseNotes" }),
    );
    expect(mocks.error).toHaveBeenCalledWith("settings.openReleaseNotesFailed");
  });

  it("shows an unknown local version when the native version request fails", async () => {
    mocks.getVersion.mockRejectedValueOnce(new Error("unavailable"));
    render(<AboutSection isPortable={false} />);
    expect(
      await screen.findByText("common.version vcommon.unknown"),
    ).toBeInTheDocument();
  });
});
