import {
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import logo from "@/assets/icons/logo.svg";
import { Boxes, Code2, Settings2, ShoppingBag, UsersRound } from "lucide-react";
import { DRAG_REGION_ATTR, DRAG_REGION_STYLE, isMac } from "@/lib/platform";
import "@/components/frameai/home.css";

type FrameTab = "accounts" | "store" | "api" | "skills";
const tabs: { id: FrameTab; label: string }[] = [
  { id: "accounts", label: "账号" },
  { id: "store", label: "会员充值" },
  { id: "api", label: "API" },
  { id: "skills", label: "Skills" },
];
const tabIcons = {
  accounts: UsersRound,
  store: ShoppingBag,
  api: Code2,
  skills: Boxes,
};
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
  const segments = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const bar = segments.current;
    const active = bar?.querySelector<HTMLButtonElement>(
      '[aria-current="page"]',
    );
    if (!bar || !active) return;
    const measure = () => {
      if (!active.offsetWidth) return;
      bar.style.setProperty("--selected-x", active.offsetLeft + "px");
      bar.style.setProperty("--selected-w", active.offsetWidth + "px");
      bar.dataset.measured = "true";
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    for (const button of bar.children) observer.observe(button);
    return () => observer.disconnect();
  }, [tab]);
  const drag = windowControls
    ? { "data-tauri-drag-region": true }
    : DRAG_REGION_ATTR;
  return (
    <header
      {...drag}
      style={DRAG_REGION_STYLE as CSSProperties}
      className={`frame-shell-header flex shrink-0 items-center pe-3 ${isMac() ? "ps-20" : "ps-5"}`}
    >
      <div
        {...drag}
        className="frame-brand flex shrink-0 items-center gap-2 font-semibold tracking-tight"
      >
        <img src={logo} alt="" className="pointer-events-none h-7 w-7" />
        <span {...drag}>FrameAI</span>
      </div>
      <nav
        ref={segments}
        aria-label="FrameAI"
        style={noDrag}
        className="frame-segments flex min-w-0 items-center overflow-x-auto"
      >
        {tabs.map(({ id, label }) => {
          const Icon = tabIcons[id];
          return (
            <button
              key={id}
              type="button"
              aria-current={tab === id ? "page" : undefined}
              onClick={() => onTabChange(id)}
              className="frame-segment"
            >
              <Icon size={15} strokeWidth={1.8} aria-hidden />
              {label}
            </button>
          );
        })}
      </nav>
      <div {...drag} className="min-w-2 flex-1 self-stretch" />
      <button
        type="button"
        style={noDrag}
        onClick={onAdvanced}
        className="frame-advanced shrink-0 text-sm text-fg-2"
      >
        <Settings2 size={15} strokeWidth={1.8} aria-hidden />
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
