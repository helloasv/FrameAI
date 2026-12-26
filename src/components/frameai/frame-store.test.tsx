import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { FrameStore } from "./frame-store";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => false,
}));
const settings = {
  fx: 7,
  feePercent: 0,
  commissionPercent: 10,
  targetMarginPercent: 20,
  promotionTitle: "合成目录",
  promotionUrl: "",
  overrides: {},
};
const baseItem = {
  note: "合成样本",
  price: 100,
  cost: 50,
  usd: null,
  feeUsd: 0,
  market: null,
  marketUsd: null,
};
const items = [
  {
    ...baseItem,
    id: "service",
    category: "自有服务",
    name: "合成服务",
    referenceOnly: false,
  },
  {
    ...baseItem,
    id: "reference",
    category: "订阅参考",
    name: "合成订阅",
    referenceOnly: true,
  },
];
const mockedInvoke = vi.mocked(invoke);
beforeEach(() => {
  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation(async (command, args) => {
    if (command === "frame_store_load")
      return { items, settings, internalCatalog: false };
    if (command === "frame_store_save")
      return (args as { settings: unknown }).settings;
    return undefined;
  });
});

describe("FrameStore", () => {
  it("opens the chosen service on the public booking page without sending account data", async () => {
    mockedInvoke.mockResolvedValueOnce({
      settings,
      internalCatalog: false,
      items: [
        {
          ...baseItem,
          id: "frame-setup",
          category: "FrameAI",
          name: "配置指导",
          price: 59,
          referenceOnly: true,
        },
      ],
    });
    render(<FrameStore />);
    fireEvent.click(await screen.findByRole("button", { name: /合成目录/ }));
    expect(screen.getByText("¥59.00")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /预约指导/ }));
    expect(mockedInvoke).toHaveBeenCalledWith("open_external", {
      url: "https://ai.thelinkfx.com/?service=setup#catalog",
    });
  });

  it("opens the catalog by default, filters items and keeps references read only", async () => {
    render(<FrameStore />);
    const banner = await screen.findByRole("button", { name: /合成目录/ });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(banner);
    const dialog = screen.getByRole("dialog", { name: "产品目录" });
    expect(within(dialog).getAllByRole("article")).toHaveLength(2);
    const reference = within(dialog).getByText("合成订阅").closest("article")!;
    expect(within(reference).getByText("只读参考")).toBeInTheDocument();
    expect(
      within(reference).queryByRole("button", { name: "调整报价" }),
    ).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole("searchbox"), {
      target: { value: "订阅" },
    });
    expect(within(dialog).getAllByRole("article")).toHaveLength(1);
    expect(mockedInvoke.mock.calls.map(([command]) => command)).toEqual([
      "frame_store_load",
    ]);
  });

  it("saves editable assumptions and discards unsaved overrides on close", async () => {
    render(<FrameStore />);
    await screen.findByRole("button", { name: /合成目录/ });
    fireEvent.click(screen.getByRole("button", { name: /产品目录/ }));
    fireEvent.click(screen.getByRole("button", { name: "调整报价" }));
    fireEvent.change(screen.getByLabelText("零售价 / CNY"), {
      target: { value: "120" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await screen.findByText("已保存到本机用户目录");
    expect(mockedInvoke).toHaveBeenCalledWith("frame_store_save", {
      settings: {
        ...settings,
        overrides: {
          service: {
            price: 120,
            cost: null,
            commissionPercent: null,
            targetMarginPercent: null,
          },
        },
      },
    });
    fireEvent.change(screen.getByLabelText("零售价 / CNY"), {
      target: { value: "999" },
    });
    fireEvent.click(screen.getByRole("button", { name: "关闭目录" }));
    fireEvent.click(screen.getByRole("button", { name: /产品目录/ }));
    fireEvent.click(screen.getByRole("button", { name: "调整报价" }));
    expect(screen.getByLabelText("零售价 / CNY")).toHaveValue(120);
  });

  it("opens saved promotion only after an explicit banner click", async () => {
    mockedInvoke.mockResolvedValue({
      items,
      settings: { ...settings, promotionUrl: "https://example.com/catalog" },
      internalCatalog: false,
    });
    render(<FrameStore />);
    const banner = await screen.findByRole("button", { name: /合成目录/ });
    expect(mockedInvoke).toHaveBeenCalledTimes(1);
    fireEvent.click(banner);
    await waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith("frame_store_open_promotion"),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("reports load failure without presenting an empty writable catalog", async () => {
    mockedInvoke.mockRejectedValue("synthetic load failure");
    render(<FrameStore />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "本地目录加载失败",
    );
    expect(screen.getByRole("button", { name: /产品目录/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "推广设置" })).toBeDisabled();
  });
});
