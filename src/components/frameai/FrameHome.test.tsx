import { beforeEach, afterEach, vi, expect, it } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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

const orderId = "50000000-1111-4123-8abc-000000000000";
const paymentUrl = "https://qr.alipay.com/synthetic_123-ABC";
function mockStatus(payment: string | null = paymentUrl) {
  const original = mock.invoke.getMockImplementation()!;
  mock.invoke.mockImplementation(async (command, args) => {
    if (command !== "frame_shop_status") return original(command, args);
    const action = args.input.action;
    return {
      status: 200,
      body: {
        orderId,
        service: "chatgpt-plus",
        price: 150,
        stage: action === "reported" ? "reported" : "awaiting_payment",
        paymentUrl: action === "reported" ? null : payment,
        contact: { kind: "email", value: "support@example.invalid" },
        supportRequested: action === "support",
      },
    };
  });
}

it("looks up a newly submitted order and opens payment only on an explicit click", async () => {
  mockStatus();
  const view = render(<FrameHome tab="store" onTabChange={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("button", {
      name: /^ChatGPT Plus · 1 个月 .*询价$/,
    }),
  );
  const purchase = screen.getByRole("dialog");
  fireEvent.change(within(purchase).getByRole("textbox"), {
    target: { value: "client@example.invalid" },
  });
  fireEvent.click(within(purchase).getByRole("checkbox"));
  fireEvent.submit(view.container.querySelector(".ms-order")!);
  fireEvent.click(
    await screen.findByRole("button", { name: "查看订单与付款" }),
  );
  const pay = await screen.findByRole("button", { name: "进入支付宝付款" });
  expect(mock.invoke).toHaveBeenLastCalledWith("frame_shop_status", {
    input: { orderId, email: "client@example.invalid", action: "read" },
  });
  expect(mock.visit).not.toHaveBeenCalled();
  fireEvent.click(pay);
  await waitFor(() => expect(mock.visit).toHaveBeenCalledWith(paymentUrl));
  expect(mock.visit).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("button", { name: "请求人工客服" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "请求人工客服" })).toBeDisabled(),
  );
  expect(mock.invoke).toHaveBeenLastCalledWith("frame_shop_status", {
    input: { orderId, email: "client@example.invalid", action: "support" },
  });
  fireEvent.click(screen.getByRole("button", { name: "我已付款，申请核对" }));
  expect(await screen.findByText("已上报付款 · 待人工核对")).toBeVisible();
  expect(mock.invoke).toHaveBeenLastCalledWith("frame_shop_status", {
    input: { orderId, email: "client@example.invalid", action: "reported" },
  });
  expect(screen.queryByRole("button", { name: "进入支付宝付款" })).toBeNull();
  expect(mock.visit).toHaveBeenCalledTimes(1);
});

it.each([
  "http://qr.alipay.com/synthetic123",
  "https://qr.alipay.com.evil.invalid/synthetic123",
  "https://qr.alipay.com@evil.invalid/synthetic123",
  "https://qr.alipay.com/synthetic123?next=other",
  "https://qr.alipay.com/synthetic123#fragment",
  "https://qr.alipay.com/synthetic123/extra",
  "https://qr.alipay.com/short",
  `https://qr.alipay.com/${"a".repeat(161)}`,
  "https://qr.alipay.com/synthetic123\n",
  "javascript:alert(1)",
])("rejects an unsafe payment response without opening it: %s", async (url) => {
  mockStatus(url);
  const view = render(<FrameHome tab="store" onTabChange={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "我的订单" }));
  fireEvent.change(screen.getByRole("textbox", { name: "订单号" }), {
    target: { value: orderId },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "下单邮箱" }), {
    target: { value: "client@example.invalid" },
  });
  fireEvent.submit(view.container.querySelector(".ms-lookup")!);
  expect(
    await screen.findByText("暂时无法查询订单，请稍后重试。"),
  ).toBeVisible();
  expect(mock.invoke).toHaveBeenCalledWith("frame_shop_status", {
    input: { orderId, email: "client@example.invalid", action: "read" },
  });
  expect(screen.queryByRole("button", { name: "进入支付宝付款" })).toBeNull();
  expect(mock.visit).not.toHaveBeenCalled();
});
