import type { CSSProperties, ReactNode } from "react";
import logo from "@/assets/icons/logo.svg";
import { DRAG_REGION_ATTR, DRAG_REGION_STYLE, isMac } from "@/lib/platform";

type FrameTab = "accounts" | "store" | "api" | "skills";
const tabs: { id: FrameTab; label: string }[] = [
  { id: "accounts", label: "账号" },
  { id: "store", label: "会员充值" },
  { id: "api", label: "API" },
  { id: "skills", label: "Skills" },
];
const noDrag = { WebkitAppRegion: "no-drag" } as CSSProperties;

export function FrameShellHeader({
  tab,
  onTabChange,
  onAdvanced,
  windowControls,
}: {
  tab: FrameTab;
  onTabChange: (tab: FrameTab) => void;
  onAdvanced: () => void;
  windowControls: ReactNode;
}) {
  const drag = windowControls
    ? { "data-tauri-drag-region": true }
    : DRAG_REGION_ATTR;
  return (
    <header
      {...drag}
      style={DRAG_REGION_STYLE as CSSProperties}
      className={`flex h-14 shrink-0 items-center gap-4 border-b border-border bg-white pe-3 dark:bg-zinc-950 ${isMac() ? "ps-20" : "ps-5"}`}
    >
      <div
        {...drag}
        className="flex shrink-0 items-center gap-2 font-semibold tracking-tight"
      >
        <img src={logo} alt="" className="pointer-events-none h-7 w-7" />
        <span {...drag}>FrameAI</span>
      </div>
      <nav
        aria-label="FrameAI"
        style={noDrag}
        className="flex min-w-0 items-center gap-1 overflow-x-auto"
      >
        {tabs.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-current={tab === id ? "page" : undefined}
            onClick={() => onTabChange(id)}
            className={`shrink-0 rounded-md px-3 py-2 text-sm transition-colors ${tab === id ? "bg-[#4854de]/10 font-medium text-[#4854de] dark:text-indigo-300" : id === "store" ? "font-medium text-[#4854de] hover:bg-[#4854de]/5 dark:text-indigo-300" : "text-fg-2 hover:bg-subtle hover:text-fg-1"}`}
          >
            {label}
          </button>
        ))}
      </nav>
      <div {...drag} className="min-w-2 flex-1 self-stretch" />
      <button
        type="button"
        style={noDrag}
        onClick={onAdvanced}
        className="shrink-0 rounded-md px-3 py-2 text-sm text-fg-2 hover:bg-subtle hover:text-fg-1"
      >
        高级
      </button>
      {windowControls && (
        <div style={noDrag} className="flex shrink-0 items-center gap-1">
          {windowControls}
        </div>
      )}
    </header>
  );
}
