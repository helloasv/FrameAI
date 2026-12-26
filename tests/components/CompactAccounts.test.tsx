import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CompactAccountsContext } from "@/components/settings/auth/CompactAccountsContext";
import {
  ManagedAccountsGroup,
  type GroupAccountRow,
} from "@/components/settings/auth/ManagedAccountsGroup";

const row = (id: string, login: string): GroupAccountRow => ({
  id,
  login,
  details: [],
  isDefault: false,
  needsReauth: false,
  users: [],
  quota: <span>独立账号额度 {id}</span>,
  applyAction: <button>应用 {id}</button>,
});

function Fixture({
  query = "",
  platform = "all",
  accounts = [row("one", "alice@example.test"), row("two", "bob@example.test")],
  polling = false,
  onAdd = vi.fn(),
  report = vi.fn(),
  selectedForAdd = false,
  loginDisabledReason,
  loginControl,
}: {
  query?: string;
  platform?: "all" | "codex_oauth" | "github_copilot";
  accounts?: GroupAccountRow[];
  polling?: boolean;
  onAdd?: () => void;
  report?: (...args: any[]) => void;
  selectedForAdd?: boolean;
  loginDisabledReason?: string;
  loginControl?: React.ReactNode;
}) {
  return (
    <CompactAccountsContext.Provider
      value={{
        target: "codex_oauth",
        query,
        platform,
        addTarget: selectedForAdd ? "codex_oauth" : null,
        report,
      }}
    >
      <ManagedAccountsGroup
        slug="compact-test"
        name="ChatGPT"
        iconName="openai"
        help="help"
        accounts={accounts}
        status="ready"
        statusErrorText="加载失败"
        onRetryStatus={vi.fn()}
        emptyText="尚无账号"
        onAdd={onAdd}
        loginDisabledReason={loginDisabledReason}
        loginControl={loginControl}
        canReauth={false}
        onReauth={vi.fn()}
        settingDefault={false}
        onRemove={vi.fn()}
        removing={false}
        login={{
          starting: false,
          polling,
          pollingState: polling ? "polling" : "idle",
          deviceCode: null,
          error: null,
          onCancel: vi.fn(),
          onRetry: vi.fn(),
        }}
      />
    </CompactAccountsContext.Provider>
  );
}

describe("Compact native account groups", () => {
  it("reveals the native login method before explicit continuation and explains blocked login", () => {
    const add = vi.fn();
    const report = vi.fn();
    const control = (
      <select aria-label="登录方式">
        <option>浏览器登录</option>
        <option>设备码登录</option>
      </select>
    );
    const { rerender } = render(
      <Fixture
        accounts={[]}
        selectedForAdd
        loginControl={control}
        onAdd={add}
        report={report}
      />,
    );
    expect(report.mock.calls.at(-1)![1]).toMatchObject({ requiresSetup: true });
    expect(screen.getByRole("combobox", { name: "登录方式" })).toBeVisible();
    expect(add).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("combobox", { name: "登录方式" }), {
      target: { value: "设备码登录" },
    });
    fireEvent.click(screen.getByRole("button", { name: "继续登录" }));
    expect(add).toHaveBeenCalledTimes(1);
    rerender(
      <Fixture
        accounts={[]}
        selectedForAdd
        loginControl={control}
        onAdd={add}
        loginDisabledReason="配置目录位于 WSL，暂不能登录"
      />,
    );
    expect(screen.getByText("配置目录位于 WSL，暂不能登录")).toBeVisible();
    expect(screen.getByRole("button", { name: "继续登录" })).toBeDisabled();
  });

  it("combines account search and platform filtering while retaining native quota and apply actions", () => {
    const { rerender } = render(<Fixture query="ALICE" />);
    expect(screen.getByText("alice@example.test")).toBeVisible();
    expect(screen.queryByText("bob@example.test")).not.toBeInTheDocument();
    expect(screen.getByText("独立账号额度 one")).toBeVisible();
    const apply = screen.getByRole("button", { name: "应用 one" });
    rerender(<Fixture query="ALICE" platform="github_copilot" />);
    expect(screen.getByRole("region", { hidden: true })).not.toBeVisible();
    rerender(<Fixture query="ALICE" platform="codex_oauth" />);
    expect(screen.getByRole("button", { name: "应用 one" })).toBe(apply);
    expect(
      screen.queryByRole("button", { name: "添加账号" }),
    ).not.toBeInTheDocument();
  });

  it("hides empty platforms until selected and keeps active authorization visible through filters", () => {
    const { rerender } = render(<Fixture accounts={[]} />);
    expect(screen.getByText("尚无账号")).not.toBeVisible();
    rerender(<Fixture accounts={[]} platform="codex_oauth" />);
    expect(screen.getByText("尚无账号")).toBeVisible();
    rerender(<Fixture accounts={[]} platform="github_copilot" polling />);
    expect(screen.getByText(/等待授权中/)).toBeVisible();
    expect(screen.getByRole("region", { name: "ChatGPT" })).toHaveAttribute(
      "data-frame-login-busy",
      "true",
    );
    expect(screen.getByRole("button", { name: "取消" })).toBeVisible();
  });

  it("reports real account counts and delegates adding to the existing login callback", () => {
    const report = vi.fn();
    const add = vi.fn();
    render(<Fixture query="bob" report={report} onAdd={add} />);
    const summary = report.mock.calls.at(-1)![1];
    expect(summary).toMatchObject({
      count: 2,
      matched: 1,
      status: "ready",
      busy: false,
    });
    summary.add();
    expect(add).toHaveBeenCalledTimes(1);
  });
});
