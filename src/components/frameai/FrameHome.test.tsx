import { beforeEach, afterEach, vi, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FrameHome } from "./FrameHome";
import { titles } from "../../../website/app.js";

const mock = vi.hoisted(() => ({ invoke: vi.fn(), visit: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: mock.invoke,
  isTauri: () => true,
}));
vi.mock("@/lib/api/settings", () => ({
  settingsApi: { openExternal: mock.visit },
}));
vi.mock("@/components/settings/AuthCenterPanel", () => ({
  AuthCenterPanel: ({ compactHome }: { compactHome?: boolean }) => (
    <div data-testid="login-owner">{compactHome ? "统一管理" : "高级授权"}</div>
  ),
}));
vi.mock("./TaskSplit", () => ({ TaskSplit: () => <span>任务分工</span> }));

beforeEach(() => {
  mock.invoke.mockReset().mockImplementation(async (cmd) => {
    if (cmd === "frame_shop_catalog") {
      return {
        status: 200,
        body: { items: [...titles.keys()].map((id) => ({ id, price: null })) },
      };
    }
    if (cmd === "frame_shop_request") {
      return {
        status: 201,
        body: {
          orderId: "50000000-1111-4123-8abc-000000000000",
          status: "pending",
          price: null,
        },
      };
    }
    throw new Error("Unexpected command");
  });
  mock.visit.mockReset().mockResolvedValue(undefined);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});
afterEach(() => vi.clearAllMocks());

it("keeps a single account surface and never reads the catalog just for signing in", async () => {
  const onTabChange = vi.fn(),
    onConfigure = vi.fn();
  const props = { onTabChange, onConfigure };
  const view = render(<FrameHome tab="accounts" {...props} />);
  const login = screen.getByTestId("login-owner");
  expect(login).toHaveTextContent("统一管理");
  expect(mock.invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "网页商城" }));
  expect(mock.visit).toHaveBeenCalledWith("https://ai.thelinkfx.com/#catalog");
  fireEvent.click(screen.getByRole("button", { name: /会员充值/ }));
  expect(onTabChange).toHaveBeenCalledWith("store");
  view.rerender(<FrameHome {...props} tab="api" />);
  fireEvent.click(screen.getByRole("button", { name: "Claude Code" }));
  expect(onConfigure).toHaveBeenCalledWith("claude");
  view.rerender(
    <FrameHome {...props} tab="skills" skills={<span>已安装技能</span>} />,
  );
  expect(screen.getByText("已安装技能")).toBeVisible();
  view.rerender(<FrameHome {...props} tab="accounts" />);
  expect(screen.getByTestId("login-owner")).toBe(login);
  expect(mock.invoke).not.toHaveBeenCalled();
});

it("submits only the chosen product, explicit contact and consent, never a managed login", async () => {
  const view = render(<FrameHome tab="store" onTabChange={vi.fn()} />);
  const launch = await screen.findByRole("button", {
    name: /^ChatGPT Plus · 1 个月 .*询价$/,
  });
  expect(mock.invoke.mock.calls).toEqual([["frame_shop_catalog"]]);
  fireEvent.click(launch);
  const form = view.container.querySelector("form")!;
  fireEvent.submit(form);
  expect(mock.invoke).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "client@example.invalid" },
  });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.submit(form);
  await waitFor(() =>
    expect(
      screen.getByText("50000000-1111-4123-8abc-000000000000"),
    ).toBeVisible(),
  );
  expect(mock.invoke.mock.calls[1]).toEqual([
    "frame_shop_request",
    {
      order: {
        service: "chatgpt-plus",
        expectedPrice: null,
        email: "client@example.invalid",
        consent: true,
        requestId: expect.stringMatching(/^[a-f0-9-]{36}$/),
      },
    },
  ]);
  expect(mock.visit).not.toHaveBeenCalled();
});

it("submits the displayed price through the desktop bridge and keeps the receipt unpaid", async () => {
  mock.invoke
    .mockResolvedValueOnce({
      status: 200,
      body: { items: [...titles.keys()].map((id) => ({ id, price: 123 })) },
    })
    .mockResolvedValueOnce({
      status: 201,
      body: {
        orderId: "50000000-1111-4123-8abc-000000000001",
        status: "pending",
        price: 123,
      },
    });
  const view = render(<FrameHome tab="store" onTabChange={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("button", { name: /^ChatGPT Go .*¥123 · 购买$/ }),
  );
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("¥123");
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "guest@example.invalid" },
  });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.submit(view.container.querySelector("form")!);
  expect(await screen.findByText("待人工确认 · 未付款")).toBeVisible();
  expect(mock.invoke.mock.calls[1]).toEqual([
    "frame_shop_request",
    {
      order: {
        service: "chatgpt-go",
        expectedPrice: 123,
        email: "guest@example.invalid",
        consent: true,
        requestId: expect.any(String),
      },
    },
  ]);
  expect(mock.invoke).toHaveBeenCalledTimes(2);
  expect(mock.visit).not.toHaveBeenCalled();
});
