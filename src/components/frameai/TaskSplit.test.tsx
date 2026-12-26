import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TaskSplit } from "./TaskSplit";

const mocks = vi.hoisted(() => ({
  copy: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/lib/clipboard", () => ({ copyText: mocks.copy }));
vi.mock("@/lib/toast", () => ({
  toast: { success: mocks.success, error: mocks.error },
}));

const open = () => {
  const result = render(<TaskSplit />);
  const details = screen.getByText("任务分工").closest("details")!;
  expect(details).not.toHaveAttribute("open");
  fireEvent.click(screen.getByText("任务分工"));
  return result;
};

describe("TaskSplit manual handoff", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    mocks.copy.mockResolvedValue(undefined);
  });

  it("generates separate planning and execution prompts with the task, confirmed plan and acceptance", async () => {
    open();
    expect(screen.getByRole("button", { name: "生成规划提示" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "生成执行交接" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("要完成的任务"), {
      target: { value: "制作合成数据报告" },
    });
    fireEvent.change(screen.getByLabelText("验收要求（选填）"), {
      target: { value: "输出两页报告并检查合计" },
    });
    fireEvent.change(screen.getByLabelText("执行工具"), {
      target: { value: "DeepSeek" },
    });
    fireEvent.click(screen.getByRole("button", { name: "生成规划提示" }));
    const planning = screen.getByRole("textbox", {
      name: "规划提示",
    }) as HTMLTextAreaElement;
    expect(planning.value).toContain("Claude Code");
    expect(planning.value).toContain("DeepSeek");
    expect(planning.value).toContain("制作合成数据报告");
    expect(planning.value).toContain("输出两页报告并检查合计");
    fireEvent.change(screen.getByLabelText("粘贴并确认规划结果"), {
      target: { value: "第一步汇总，第二步复核，第三步输出" },
    });
    fireEvent.click(screen.getByRole("button", { name: "生成执行交接" }));
    const handoff = screen.getByRole("textbox", {
      name: "执行交接提示",
    }) as HTMLTextAreaElement;
    expect(handoff.value).toContain("第一步汇总，第二步复核，第三步输出");
    expect(handoff.value).toContain("制作合成数据报告");
    expect(handoff.value).toContain("输出两页报告并检查合计");
    fireEvent.click(screen.getByRole("button", { name: "复制执行交接" }));
    expect(mocks.copy).toHaveBeenCalledWith(handoff.value);
  });

  it("persists only the chosen tools and starts the next mount with empty task content", () => {
    const { unmount } = open();
    fireEvent.change(screen.getByLabelText("规划工具"), {
      target: { value: "Gemini CLI" },
    });
    fireEvent.change(screen.getByLabelText("要完成的任务"), {
      target: { value: "temporary synthetic task" },
    });
    fireEvent.change(screen.getByLabelText("粘贴并确认规划结果"), {
      target: { value: "temporary synthetic plan" },
    });
    const stored = localStorage.getItem("frameai.taskSplit.tools.v1")!;
    expect(JSON.parse(stored)).toEqual({
      planner: "Gemini CLI",
      executor: "Codex",
    });
    expect(stored).not.toContain("temporary");
    unmount();
    open();
    expect(screen.getByLabelText("规划工具")).toHaveValue("Gemini CLI");
    expect(screen.getByLabelText("要完成的任务")).toHaveValue("");
    expect(screen.getByLabelText("粘贴并确认规划结果")).toHaveValue("");
  });

  it("recovers from malformed stored preferences", () => {
    localStorage.setItem(
      "frameai.taskSplit.tools.v1",
      '{"planner":"unknown","executor":"Codex"}',
    );
    open();
    expect(screen.getByLabelText("规划工具")).toHaveValue("Claude Code");
    expect(screen.getByLabelText("执行工具")).toHaveValue("Codex");
  });
});
