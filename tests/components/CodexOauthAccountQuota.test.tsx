import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import CodexOauthAccountQuota from "@/components/CodexOauthAccountQuota";
import type { SubscriptionQuota } from "@/types/subscription";
import en from "@/i18n/locales/en.json";

const mocks = vi.hoisted(() => ({ query: vi.fn(), refetch: vi.fn() }));
vi.mock("@/lib/query/subscription", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/query/subscription")>()),
  useCodexOauthQuotaByAccountId: mocks.query,
}));
vi.mock("@/components/quota/useQuotaDisplay", () => ({
  useQuotaDisplay: () => "used",
}));
vi.mock("@/components/quota/useQuotaPaceDisplay", () => ({
  useShowQuotaPace: () => false,
}));

const quota = (utilization: number): SubscriptionQuota => ({
  tool: "codex",
  credentialStatus: "valid",
  credentialMessage: null,
  success: true,
  tiers: [{ name: "five_hour", utilization, resetsAt: null }],
  extraUsage: null,
  error: null,
  queriedAt: null,
});

const i18n = createInstance();

beforeEach(async () => {
  await i18n.use(initReactI18next).init({
    lng: "en",
    fallbackLng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  mocks.query.mockReturnValue({
    data: quota(25),
    isFetching: false,
    isError: false,
    manualIdle: false,
    refetch: mocks.refetch,
  });
});

const renderQuota = () =>
  render(
    <I18nextProvider i18n={i18n}>
      <CodexOauthAccountQuota
        accountId="synthetic-account"
        login="Test account"
      />
    </I18nextProvider>,
  );

describe("ChatGPT account remaining quota", () => {
  it("shows remaining even when the provider display preference is used, and preserves refresh", () => {
    renderQuota();
    expect(screen.getByText("Remaining")).toBeInTheDocument();
    expect(screen.getByText(/75%/)).toBeInTheDocument();
    expect(screen.queryByText(/25%/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Test account/ }));
    expect(mocks.refetch).toHaveBeenCalledOnce();
    expect(mocks.query).toHaveBeenCalledWith("synthetic-account", {
      enabled: true,
      autoQuery: false,
    });
  });

  it("distinguishes exhausted zero from unavailable quota", () => {
    mocks.query.mockReturnValue({ data: quota(100), refetch: mocks.refetch });
    const { unmount } = renderQuota();
    expect(screen.getByText("0%")).toBeInTheDocument();
    expect(screen.queryByText("Quota unavailable")).not.toBeInTheDocument();
    unmount();
    mocks.query.mockReturnValue({
      data: quota(Number.NaN),
      refetch: mocks.refetch,
    });
    renderQuota();
    expect(screen.getByText("Quota unavailable")).toBeInTheDocument();
    expect(screen.queryByText("0%")).not.toBeInTheDocument();
  });

  it.each([true, false])(
    "hides a stale result after refresh (rejected %s)",
    (rejected) => {
      mocks.query.mockReturnValue({
        data: quota(25),
        isError: rejected,
        usingPreviousQuota: !rejected,
        error: new Error("Synthetic quota failure"),
        refetch: mocks.refetch,
      });
      renderQuota();
      expect(
        screen.getByText("No fresh quota. Try again later."),
      ).toBeInTheDocument();
      expect(
        screen.queryByText("Synthetic quota failure"),
      ).not.toBeInTheDocument();
      expect(screen.queryByText(/75%/)).not.toBeInTheDocument();
    },
  );

  it("keeps the manual query prompt before any quota is fetched", () => {
    mocks.query.mockReturnValue({ manualIdle: true, refetch: mocks.refetch });
    renderQuota();
    expect(screen.getByText(en.quota.manualIdle)).toBeInTheDocument();
    expect(screen.queryByText("Quota unavailable")).not.toBeInTheDocument();
  });
});
