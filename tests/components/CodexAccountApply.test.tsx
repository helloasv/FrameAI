import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CodexOAuthSection } from "@/components/providers/forms/CodexOAuthSection";
import { codexApplyResultMessage } from "@/components/providers/forms/hooks/useCodexAccountApply";
import { providersApi } from "@/lib/api/providers";
import { proxyApi } from "@/lib/api/proxy";
import { desktopAppApi } from "@/lib/api/desktopApp";
import { toast } from "@/lib/toast";
import { createTestQueryClient } from "../utils/testQueryClient";
import type { Provider } from "@/types";

const mocks = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/components/providers/forms/hooks/useCodexOauth", () => ({
  useCodexOauth: mocks.auth,
}));
vi.mock("@/components/providers/forms/hooks/useManagedAccountUsers", () => ({
  useManagedAccountUsers: () => () => [],
}));
vi.mock("@/lib/query/accountPlans", () => ({
  useAccountQuotaPlans: () => ({}),
}));

const card = (id: string, accountId: string): Provider => ({
  id,
  name: `Card ${id}`,
  category: "official",
  settingsConfig: { auth: {}, config: "" },
  meta: {
    authBinding: {
      source: "managed_account",
      authProvider: "codex_oauth",
      accountId,
    },
  },
});
const direct = {
  mode: "direct" as const,
  attached: false,
  directProviderId: null,
  routeProviderId: null,
};

function mount() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <CodexOAuthSection />
    </QueryClientProvider>,
  );
}

describe("apply authorized ChatGPT account to Codex", () => {
  beforeEach(() => {
    mocks.auth.mockReturnValue({
      accounts: [
        { id: "one", login: "same@example.test", reauth_required: false },
        { id: "two", login: "same@example.test", reauth_required: false },
      ],
      defaultAccountId: "one",
      isStatusSuccess: true,
      isStatusError: false,
      hasAnyAccount: true,
      pollingState: "idle",
      deviceCode: null,
      error: null,
      isPolling: false,
      isAddingAccount: false,
      isRemovingAccount: false,
      isSettingDefaultAccount: false,
      addAccount: vi.fn(),
      reauthAccount: vi.fn(),
      retryAuth: vi.fn(),
      removeAccount: vi.fn(),
      setDefaultAccount: vi.fn(),
      cancelAuth: vi.fn(),
      refetchStatus: vi.fn(),
    });
    vi.spyOn(providersApi, "getAll").mockResolvedValue({
      a: card("a", "one"),
      b: card("b", "two"),
    });
    vi.spyOn(proxyApi, "getAppMode").mockResolvedValue(direct);
    vi.spyOn(providersApi, "switch").mockResolvedValue({ warnings: [] });
    vi.spyOn(providersApi, "updateTrayMenu").mockResolvedValue(true);
    vi.spyOn(desktopAppApi, "restart").mockResolvedValue(undefined);
    vi.spyOn(proxyApi, "restartCodexAppServerDaemon").mockResolvedValue(
      {} as never,
    );
  });

  it("keeps default selection distinct and fetches exact account bindings only on apply", async () => {
    const user = userEvent.setup();
    mount();
    expect(providersApi.getAll).not.toHaveBeenCalled();
    const second = screen
      .getAllByRole("button", { name: "应用到 Codex" })[1]
      .closest(".auth-account-row") as HTMLElement;
    await user.click(within(second).getByRole("button", { name: /更多操作/ }));
    await user.click(screen.getByRole("menuitem", { name: "设为默认" }));
    expect(mocks.auth().setDefaultAccount).toHaveBeenCalledWith("two");
    expect(providersApi.switch).not.toHaveBeenCalled();
    await user.click(
      within(second).getByRole("button", { name: "应用到 Codex" }),
    );
    await waitFor(() =>
      expect(providersApi.switch).toHaveBeenCalledWith("b", "codex"),
    );
    expect(screen.getByText(/已更新 Codex 配置/)).toHaveTextContent(
      "当前窗口账号未验证",
    );
    expect(mocks.auth().setDefaultAccount).toHaveBeenCalledTimes(1);
    expect(desktopAppApi.restart).not.toHaveBeenCalled();
    expect(proxyApi.restartCodexAppServerDaemon).not.toHaveBeenCalled();
    await user.click(
      screen.getAllByRole("button", { name: "应用到 Codex" })[0],
    );
    await waitFor(() =>
      expect(providersApi.switch).toHaveBeenCalledWith("a", "codex"),
    );
    expect(screen.getAllByText(/已更新 Codex 配置/)).toHaveLength(1);
  });

  it("requires direct mode and never changes it", async () => {
    vi.mocked(proxyApi.getAppMode).mockResolvedValue({
      ...direct,
      mode: "route",
    });
    mount();
    await userEvent.click(
      screen.getAllByRole("button", { name: "应用到 Codex" })[0],
    );
    expect(
      await screen.findByText(/请先在 Codex 配置页切换到直连模式/),
    ).toBeVisible();
    expect(providersApi.getAll).not.toHaveBeenCalled();
    expect(providersApi.switch).not.toHaveBeenCalled();
  });

  it("refuses missing bindings rather than matching duplicate email", async () => {
    vi.mocked(providersApi.getAll).mockResolvedValue({ b: card("b", "two") });
    mount();
    await userEvent.click(
      screen.getAllByRole("button", { name: "应用到 Codex" })[0],
    );
    expect(await screen.findByText(/未找到精确绑定此账号/)).toBeVisible();
    expect(providersApi.switch).not.toHaveBeenCalled();
  });

  it("requires explicit choice for multiple cards and rechecks their binding", async () => {
    vi.mocked(providersApi.getAll).mockResolvedValue({
      a: card("a", "one"),
      c: card("c", "one"),
    });
    mount();
    await userEvent.click(
      screen.getAllByRole("button", { name: "应用到 Codex" })[0],
    );
    const choice = await screen.findByRole("button", { name: "Card c" });
    expect(providersApi.switch).not.toHaveBeenCalled();
    vi.mocked(providersApi.getAll).mockResolvedValue({
      a: card("a", "one"),
      c: card("c", "two"),
    });
    await userEvent.click(choice);
    expect(await screen.findByText(/卡片绑定已变化/)).toBeVisible();
    expect(providersApi.switch).not.toHaveBeenCalled();
  });

  it("rechecks mode after fetching cards", async () => {
    vi.mocked(proxyApi.getAppMode)
      .mockResolvedValueOnce(direct)
      .mockResolvedValue({ ...direct, mode: "stack" });
    mount();
    await userEvent.click(
      screen.getAllByRole("button", { name: "应用到 Codex" })[0],
    );
    expect(await screen.findByText(/Codex 模式已变化/)).toBeVisible();
    expect(providersApi.switch).not.toHaveBeenCalled();
  });

  it("guards concurrent rows while waiting", async () => {
    let resolve!: (value: Record<string, Provider>) => void;
    vi.mocked(providersApi.getAll).mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    mount();
    await userEvent.click(
      screen.getAllByRole("button", { name: "应用到 Codex" })[0],
    );
    const buttons = screen.getAllByRole("button", { name: "正在应用…" });
    expect(
      buttons.every((button) => (button as HTMLButtonElement).disabled),
    ).toBe(true);
    await userEvent.click(buttons[1]);
    expect(providersApi.getAll).toHaveBeenCalledTimes(1);
    resolve({ a: card("a", "one") });
    await screen.findByText(/已更新 Codex 配置/);
    expect(providersApi.switch).toHaveBeenCalledTimes(1);
  });

  it.each(["reauth", "pending"])("disables apply during %s", (reason) => {
    const auth = mocks.auth();
    if (reason === "reauth")
      auth.accounts.forEach((account: { reauth_required: boolean }) => {
        account.reauth_required = true;
      });
    else auth.isPolling = true;
    mount();
    expect(
      screen
        .getAllByRole("button", { name: "应用到 Codex" })
        .every((button) => (button as HTMLButtonElement).disabled),
    ).toBe(true);
  });

  it("sanitizes mutation errors without the existing raw-error toast", async () => {
    const toastError = vi.spyOn(toast, "error");
    vi.mocked(providersApi.switch).mockRejectedValue(new Error("secret-token"));
    mount();
    await userEvent.click(
      screen.getAllByRole("button", { name: "应用到 Codex" })[0],
    );
    expect(await screen.findByText(/应用到 Codex 失败/)).toBeVisible();
    expect(screen.queryByText(/secret-token/)).toBeNull();
    expect(toastError).not.toHaveBeenCalled();
  });

  it.each(["remembered", "route", "stack"] as const)(
    "reports the backend %s race truthfully",
    (kind) => {
      const message = codexApplyResultMessage({
        warnings: ["private-detail"],
        route: { kind, clientConfigChanged: false },
        codexHistorySplit: {
          previousBucket: "custom",
          currentBucket: "openai",
          lockedThreads: 3,
        },
      });
      expect(message).toContain("模式已变化");
      expect(message).toContain("客户端配置未变更");
      expect(message).toContain("3 个会话");
      expect(message).not.toContain("private-detail");
      expect(message).not.toContain("已更新 Codex 配置");
    },
  );
});
