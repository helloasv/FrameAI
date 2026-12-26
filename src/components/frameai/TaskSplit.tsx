import { useEffect, useId, useState } from "react";
import { ArrowRight, ChevronDown, Copy, ListChecks } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/lib/toast";

const TOOLS = [
  "Claude Code",
  "Codex",
  "DeepSeek",
  "Gemini CLI",
  "ChatGPT",
] as const;
type Tool = (typeof TOOLS)[number];
const STORAGE_KEY = "frameai.taskSplit.tools.v1";
const DEFAULT_TOOLS = { planner: "Claude Code", executor: "Codex" } as const;

function readTools(): { planner: Tool; executor: Tool } {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (
      value &&
      TOOLS.includes(value.planner) &&
      TOOLS.includes(value.executor)
    ) {
      return { planner: value.planner, executor: value.executor };
    }
  } catch {
    /* Storage can be unavailable in a restricted webview. */
  }
  return DEFAULT_TOOLS;
}

/** Manual planning and execution handoff. Task content never leaves this component. */
export function TaskSplit() {
  const id = useId();
  const [tools, setTools] = useState(readTools);
  const [task, setTask] = useState("");
  const [acceptance, setAcceptance] = useState("");
  const [plan, setPlan] = useState("");
  const [showPlanning, setShowPlanning] = useState(false);
  const [showHandoff, setShowHandoff] = useState(false);
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(tools));
    } catch {
      /* Optional preference only. */
    }
  }, [tools]);

  const criteria =
    acceptance.trim() || "请给出可验证的验收标准，并明确需要用户确认的事项。";
  const planningPrompt = `请使用 ${tools.planner} 规划以下任务，供 ${tools.executor} 执行。\n\n任务：\n${task.trim()}\n\n验收要求：\n${criteria}\n\n请先检查现有上下文，再输出：\n1. 目标、边界及待澄清问题\n2. 推荐方案与关键取舍\n3. 按依赖排序的执行步骤和涉及的文件或产物\n4. 每一步的检查方法及最终验收标准\n5. 风险、限制和需要确认的操作\n\n将计划写成可独立交接的说明。保留现有工作；此阶段先提供计划，等待确认后再执行。`;
  const handoffPrompt = `请使用 ${tools.executor} 执行下面的任务。规划来自 ${tools.planner}，请先核对计划是否符合实际上下文；发现矛盾或缺少关键信息时先说明。\n\n任务：\n${task.trim()}\n\n已确认的计划：\n${plan.trim()}\n\n验收要求：\n${criteria}\n\n执行要求：\n- 按计划逐步完成，保留已有工作，不扩大范围。\n- 执行必要检查，以实际结果说明完成情况，不将推测写成已完成。\n- 发布、付费或破坏性操作前，确认已获明确授权。\n- 最后交付变更或产物、验证结果、剩余限制与下一步。`;

  const copy = async (text: string) => {
    try {
      await copyText(text);
      toast.success("提示已复制，请粘贴到所选工具中继续。");
    } catch {
      toast.error("复制失败，请选择提示文字手动复制。");
    }
  };
  const selectClass =
    "h-9 min-w-0 flex-1 rounded-control border border-border-strong bg-surface px-2.5 text-body text-fg-1 focus:outline-none focus:ring-2 focus:ring-[#4854de]/20";

  return (
    <details className="frame-task-split group rounded-panel border border-border bg-surface">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-4 py-3 text-body text-fg-1 [&::-webkit-details-marker]:hidden">
        <ListChecks aria-hidden className="h-4 w-4 text-fg-3" />
        <span className="font-medium">任务分工</span>
        <span className="frame-task-route ml-auto flex items-center gap-2 text-caption text-fg-2">
          {tools.planner}
          <ArrowRight aria-hidden className="h-3 w-3" />
          {tools.executor}
        </span>
        <ChevronDown
          aria-hidden
          className="ml-1 h-4 w-4 text-fg-3 transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="flex flex-col gap-4 border-t border-border p-4">
        <p className="m-0 text-caption text-fg-3">
          先规划，再交接执行。这里准备提示，由你在对应工具中运行。
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {(["planner", "executor"] as const).map((role) => (
            <label
              key={role}
              className="flex min-w-0 flex-col gap-1.5 text-caption text-fg-2"
            >
              {role === "planner" ? "规划工具" : "执行工具"}
              <select
                className={selectClass}
                value={tools[role]}
                onChange={(event) =>
                  setTools((previous) => ({
                    ...previous,
                    [role]: event.target.value as Tool,
                  }))
                }
              >
                {TOOLS.map((tool) => (
                  <option key={tool} value={tool}>
                    {tool}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        <label
          className="flex flex-col gap-1.5 text-caption text-fg-2"
          htmlFor={`${id}-task`}
        >
          要完成的任务
          <Textarea
            id={`${id}-task`}
            rows={3}
            placeholder="描述目标、背景和边界…"
            value={task}
            onChange={(event) => setTask(event.target.value)}
          />
        </label>
        <label
          className="flex flex-col gap-1.5 text-caption text-fg-2"
          htmlFor={`${id}-acceptance`}
        >
          验收要求（选填）
          <Textarea
            id={`${id}-acceptance`}
            rows={2}
            placeholder="怎样才算完成？例如需要交付的文件、应通过的检查。"
            value={acceptance}
            onChange={(event) => setAcceptance(event.target.value)}
          />
        </label>
        <div>
          <Button
            size="compact"
            variant="neutral"
            disabled={!task.trim()}
            onClick={() => setShowPlanning(true)}
          >
            生成规划提示
          </Button>
          {showPlanning && task.trim() && (
            <div className="mt-3 flex flex-col gap-2">
              <Textarea
                aria-label="规划提示"
                readOnly
                rows={8}
                value={planningPrompt}
              />
              <Button
                size="compact"
                variant="quiet"
                className="self-end gap-1.5 text-[#4854de] dark:text-indigo-300"
                onClick={() => void copy(planningPrompt)}
              >
                <Copy className="h-3.5 w-3.5" />
                复制规划提示
              </Button>
            </div>
          )}
        </div>
        <div className="flex flex-col gap-3 border-t border-border pt-4">
          <label
            className="flex flex-col gap-1.5 text-caption text-fg-2"
            htmlFor={`${id}-plan`}
          >
            粘贴并确认规划结果
            <Textarea
              id={`${id}-plan`}
              rows={4}
              placeholder="在规划工具中完成后，将认可的计划粘贴到这里。"
              value={plan}
              onChange={(event) => setPlan(event.target.value)}
            />
          </label>
          <Button
            size="compact"
            variant="neutral"
            className="self-start"
            disabled={!task.trim() || !plan.trim()}
            onClick={() => setShowHandoff(true)}
          >
            生成执行交接
          </Button>
          {showHandoff && task.trim() && plan.trim() && (
            <div className="flex flex-col gap-2">
              <Textarea
                aria-label="执行交接提示"
                readOnly
                rows={8}
                value={handoffPrompt}
              />
              <Button
                size="compact"
                variant="quiet"
                className="self-end gap-1.5 text-[#4854de] dark:text-indigo-300"
                onClick={() => void copy(handoffPrompt)}
              >
                <Copy className="h-3.5 w-3.5" />
                复制执行交接
              </Button>
            </div>
          )}
        </div>
        <p className="m-0 text-caption text-fg-3">
          仅记住工具组合；任务与计划不会保存，离开此页会清空。
        </p>
      </div>
    </details>
  );
}
