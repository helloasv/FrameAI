import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { FrameShellHeader } from "@/components/shell/FrameShellHeader";

it("keeps named navigation and native window controls independent of the drag region", () => {
  const onTabChange = vi.fn();
  const onAdvanced = vi.fn();
  const props = {
    onTabChange,
    onAdvanced,
    windowControls: <button>最小化</button>,
  };
  const { rerender } = render(<FrameShellHeader {...props} tab="accounts" />);
  expect(screen.getByRole("navigation", { name: "FrameAI" })).toBeVisible();
  const accounts = screen.getByRole("button", { name: "账号" });
  expect(accounts).toHaveAttribute("aria-current", "page");
  for (const [name, target] of [
    ["会员充值", "store"],
    ["API", "api"],
    ["Skills", "skills"],
  ]) {
    const button = screen.getByRole("button", { name });
    expect(button).not.toHaveAttribute("aria-current");
    fireEvent.click(button);
    expect(onTabChange).toHaveBeenLastCalledWith(target);
  }
  fireEvent.click(screen.getByRole("button", { name: "高级" }));
  expect(onAdvanced).toHaveBeenCalledOnce();
  const minimize = screen.getByRole("button", { name: "最小化" });
  expect(minimize.parentElement).not.toHaveAttribute("data-tauri-drag-region");
  fireEvent.click(minimize);
  expect(onTabChange).toHaveBeenCalledTimes(3);
  expect(onAdvanced).toHaveBeenCalledOnce();
  rerender(<FrameShellHeader {...props} tab="api" />);
  expect(accounts).not.toHaveAttribute("aria-current");
  expect(screen.getByRole("button", { name: "API" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.getByRole("button", { name: "最小化" })).toBe(minimize);
});
