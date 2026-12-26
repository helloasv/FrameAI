import {
  useEffect,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { CopilotAuthSection } from "@/components/providers/forms/CopilotAuthSection";
import { CodexOAuthSection } from "@/components/providers/forms/CodexOAuthSection";
import { XaiOAuthSection } from "@/components/providers/forms/XaiOAuthSection";
import { AgyOAuthSection } from "@/components/providers/forms/AgyOAuthSection";
import { ClaudeOfficialSection } from "@/components/providers/forms/ClaudeOfficialSection";
import { CodebuddyAccountSection } from "@/components/providers/forms/CodebuddyAccountSection";
import { KimiAccountLogin } from "@/components/providers/KimiAccountLogin";
import { DshAccountLogin } from "@/components/providers/DshAccount";
import { WorkBuddyAccountSection } from "@/components/settings/auth/WorkBuddyAccountSection";
import { QoderAuthSection } from "@/components/providers/QoderAuthSection";
import { useAuthOpenBrowser, writeAuthOpenBrowser } from "@/lib/authLoginLink";
import type { AuthCenterTarget } from "@/lib/api";
import { ToggleCard } from "@/components/settings/auth/ToggleCard";
import { AutoQuotaToggle } from "@/components/settings/auth/AutoQuotaToggle";
import { resolveAuthSections } from "@/components/settings/auth/authSectionOrder";
import { FrameStore } from "@/components/frameai/frame-store";
import { useSettingsQuery } from "@/lib/query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Plus, Search, UsersRound } from "lucide-react";
import { ProviderIcon } from "@/components/ProviderIcon";
import {
  CompactAccountsContext,
  type CompactAccountSummary,
} from "@/components/settings/auth/CompactAccountsContext";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface AuthCenterPanelProps {
  authScrollTarget?: AuthCenterTarget | null;
  /**
   * 页头没有「?」说明时（供应商表单里打开的全屏「授权中心」）在最上面写一行说明；
   * 侧栏「授权中心」页的页头已经有了，就不再显示。
   */
  showIntro?: boolean;
  /** Unified account overview; native account sections keep their state and actions. */
  compactHome?: boolean;
}

/**
 * 「登录时自动打开浏览器」：所有服务的登录共用。关掉后只复制登录链接，用户自己选浏览器打开
 * （用独立浏览器环境管多个账号时，不让登录混进系统默认浏览器）。
 */
function OpenBrowserToggle() {
  const { t } = useTranslation();
  const openBrowser = useAuthOpenBrowser();
  return (
    <ToggleCard
      title={t("authCenter.openBrowser.title", {
        defaultValue: "登录时自动打开浏览器",
      })}
      description={t("authCenter.openBrowser.description", {
        defaultValue:
          "关掉后只复制登录链接，由你自己选浏览器打开，适合用独立的浏览器环境管理多个账号。",
      })}
      checked={openBrowser}
      onCheckedChange={writeAuthOpenBrowser}
    />
  );
}

/** 定位到某一组时，卡片上沿离正文顶部留的距离 */
const SECTION_SCROLL_MARGIN = 16;

/** 最近的纵向可滚动祖先（FullScreenPanel 的正文） */
function findScrollContainer(element: HTMLElement): HTMLElement | null {
  for (
    let node = element.parentElement;
    node && node !== document.body;
    node = node.parentElement
  ) {
    const { overflowY } = window.getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

type HelpSide = "top" | "bottom";

const AUTH_CARD_RENDERERS: Record<
  AuthCenterTarget,
  (helpSide: HelpSide) => ReactNode
> = {
  claude_official: (helpSide) => <ClaudeOfficialSection helpSide={helpSide} />,
  github_copilot: (helpSide) => <CopilotAuthSection helpSide={helpSide} />,
  codex_oauth: (helpSide) => (
    <CodexOAuthSection showAccountQuota helpSide={helpSide} />
  ),
  xai_oauth: (helpSide) => (
    <XaiOAuthSection mode="manage" helpSide={helpSide} />
  ),
  kimi_oauth: (helpSide) => <KimiAccountLogin helpSide={helpSide} />,
  dsh_account: (helpSide) => <DshAccountLogin helpSide={helpSide} />,
  agy_oauth: (helpSide) => <AgyOAuthSection helpSide={helpSide} />,
  workbuddy_account: (helpSide) => (
    <WorkBuddyAccountSection helpSide={helpSide} />
  ),
  codebuddy_oauth: (helpSide) => (
    <CodebuddyAccountSection helpSide={helpSide} />
  ),
  qoder_oauth: (helpSide) => <QoderAuthSection helpSide={helpSide} />,
};

function useOrderedAuthCards(pinned: AuthCenterTarget | null | undefined) {
  const { data: settings } = useSettingsQuery();
  const appOrder = settings?.appOrder;
  const visibleApps = settings?.visibleApps;
  const authSectionOrder = settings?.authSectionOrder;
  const hiddenAuthSections = settings?.hiddenAuthSections;
  return useMemo(
    () =>
      resolveAuthSections({
        visibleApps,
        appOrder,
        authSectionOrder:
          authSectionOrder?.length || appOrder?.length
            ? authSectionOrder
            : ["codex_oauth"],
        hiddenAuthSections,
        pinned,
      }),
    [appOrder, visibleApps, authSectionOrder, hiddenAuthSections, pinned],
  );
}

/**
 * 授权中心：Claude 官方账号、GitHub Copilot、ChatGPT、xAI、Kimi Code、DeepSeek Harness、WorkBuddy、CodeBuddy、Qoder，一组一张卡片；
 * macOS、Windows 上另有 Antigravity 一组（切 agy 的官方登录：macOS 钥匙串、Windows 凭据管理器）。
 * WorkBuddy 收录桌面端登录的快照再切换（macOS 已确认路径，Windows / Linux 按推断路径）。
 * 卡片的顺序和显示跟侧栏的应用设置走（见 `useOrderedAuthCards`）。
 * 侧栏的「授权中心」页和供应商表单里「管理账号」打开的全屏页共用。
 */
export function AuthCenterPanel({
  authScrollTarget,
  showIntro = true,
  compactHome = false,
}: AuthCenterPanelProps) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const sectionRefs = useRef(new Map<AuthCenterTarget, HTMLDivElement>());
  const { orderedEligible, visibleSections: cards } =
    useOrderedAuthCards(authScrollTarget);
  const [advanced, setAdvanced] = useState(false);
  const [otherServicesOpen, setOtherServicesOpen] = useState(false);
  const [accountQuery, setAccountQuery] = useState("");
  const [platform, setPlatform] = useState<AuthCenterTarget | "all">("all");
  const [addTarget, setAddTarget] = useState<AuthCenterTarget | null>(null);
  const [summaries, setSummaries] = useState<
    Partial<Record<AuthCenterTarget, CompactAccountSummary>>
  >({});
  const report = useCallback(
    (target: AuthCenterTarget, summary: CompactAccountSummary | null) => {
      setSummaries((previous) => {
        const next = { ...previous };
        if (summary) next[target] = summary;
        else delete next[target];
        return next;
      });
    },
    [],
  );
  const servicesId = useId();
  const isSidebarHome = !showIntro && !authScrollTarget;
  const simple = isSidebarHome && !advanced;
  const primaryCard = cards.find((card) => card.target === "codex_oauth");
  const otherCards = cards.filter((card) => card.target !== "codex_oauth");
  const renderCard = (
    card: (typeof cards)[number],
    index: number,
    count: number,
  ) => (
    <div
      key={card.target}
      id={`${servicesId}-${card.target}`}
      hidden={simple && card.target !== "codex_oauth" && !otherServicesOpen}
      ref={(element) => {
        if (element) sectionRefs.current.set(card.target, element);
        else sectionRefs.current.delete(card.target);
      }}
    >
      {AUTH_CARD_RENDERERS[card.target](
        count > 1 && index === count - 1 ? "top" : "bottom",
      )}
    </div>
  );

  useEffect(() => {
    if (!authScrollTarget) return;
    const root = rootRef.current;
    if (!root) return;

    const target = sectionRefs.current.get(authScrollTarget);
    const container = findScrollContainer(root);
    if (!target || !container) return;

    // 不用 scrollIntoView：面板滑入时目标还在右侧视口外，它会连带滚动外壳里
    // overflow-hidden 的 #content-area，把整块内容区横向/纵向带偏。只滚面板自己的正文。
    // 上面几组的账号是异步加载的，加载完会把目标挤下去：内容尺寸变化时重新对齐，
    // 直到用户自己滚动或操作。
    // 对齐期间关掉正文的滚动锚定：否则上方分组变高时浏览器（Chromium / WebView2）
    // 会自己改 scrollTop，被下面当成用户拖了滚动条而提前停止跟随。
    const previousOverflowAnchor = container.style.overflowAnchor;
    container.style.overflowAnchor = "none";
    const inputListeners = new AbortController();
    let resizeObserver: ResizeObserver | undefined;
    let frame = 0;
    let expectedTop: number | null = null;
    const stopPinning = () => {
      cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      inputListeners.abort();
      container.style.overflowAnchor = previousOverflowAnchor;
    };
    const alignTarget = () => {
      // 位置已被外部改变（比如拖滚动条）：让出控制
      if (expectedTop !== null && container.scrollTop !== expectedTop) {
        stopPinning();
        return;
      }
      const viewportTop =
        container.getBoundingClientRect().top + container.clientTop;
      const delta =
        target.getBoundingClientRect().top -
        viewportTop -
        SECTION_SCROLL_MARGIN;
      container.scrollTop = Math.max(
        0,
        Math.min(
          container.scrollTop + delta,
          container.scrollHeight - container.clientHeight,
        ),
      );
      expectedTop = container.scrollTop;
    };

    const inputOptions = {
      capture: true,
      passive: true,
      signal: inputListeners.signal,
    };
    for (const event of ["wheel", "touchstart", "pointerdown"]) {
      container.addEventListener(event, stopPinning, inputOptions);
    }
    window.addEventListener("keydown", stopPinning, inputOptions);

    frame = requestAnimationFrame(() => {
      alignTarget();
      if (
        inputListeners.signal.aborted ||
        typeof ResizeObserver === "undefined"
      )
        return;
      resizeObserver = new ResizeObserver(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(alignTarget);
      });
      resizeObserver.observe(root);
    });

    return stopPinning;
  }, [authScrollTarget]);

  if (compactHome) {
    const relevant = cards.filter(
      (card) => platform === "all" || card.target === platform,
    );
    const total = cards.reduce(
      (count, card) => count + (summaries[card.target]?.count ?? 0),
      0,
    );
    const matched = relevant.reduce(
      (count, card) => count + (summaries[card.target]?.matched ?? 0),
      0,
    );
    const loading = relevant.some(
      (card) =>
        !summaries[card.target] || summaries[card.target]?.status === "loading",
    );
    const hasError = relevant.some(
      (card) => summaries[card.target]?.status === "error",
    );
    const hasFlow = cards.some((card) => summaries[card.target]?.busy);
    return (
      <div ref={rootRef} className="frame-accounts flex min-w-0 flex-col gap-4">
        <div className="frame-accounts-heading flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h2 className="m-0 text-lg font-semibold text-fg-1">我的账号</h2>
            <span className="rounded-full bg-subtle px-2 py-0.5 text-caption tabular-nums text-fg-2">
              {total}
            </span>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                disabled={cards.length === 0}
                className="frame-primary gap-1.5 bg-[#4854de] text-white hover:bg-[#3f49c8]"
                size="compact"
              >
                <Plus className="h-4 w-4" />
                添加账号
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="max-h-80 min-w-52 overflow-y-auto bg-surface p-1"
            >
              <p className="px-2 py-1.5 text-caption text-fg-3">选择账号平台</p>
              {cards.map((card) => (
                <DropdownMenuItem
                  key={card.target}
                  disabled={summaries[card.target]?.status !== "ready"}
                  className="gap-2"
                  onSelect={() => {
                    setAddTarget(card.target);
                    setPlatform("all");
                    setAccountQuery("");
                    const summary = summaries[card.target];
                    if (
                      summary &&
                      !summary.requiresSetup &&
                      !summary.blocked &&
                      !summary.busy
                    ) {
                      summary.add();
                    }
                  }}
                >
                  <ProviderIcon
                    icon={card.iconName}
                    name={card.name}
                    size={17}
                  />
                  {card.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="frame-account-filters flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-48 flex-1">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-3"
            />
            <Input
              aria-label="搜索账号"
              placeholder="搜索账号名称或邮箱"
              value={accountQuery}
              className="h-9 pl-9"
              onChange={(event) => {
                setAccountQuery(event.target.value);
                setAddTarget(null);
              }}
            />
          </div>
          <select
            aria-label="筛选平台"
            value={platform}
            onChange={(event) => {
              setPlatform(event.target.value as AuthCenterTarget | "all");
              setAddTarget(null);
            }}
            className="h-9 min-w-36 rounded-control border border-border-strong bg-surface px-3 text-body text-fg-1 focus:outline-none focus:ring-2 focus:ring-[#4854de]/20"
          >
            <option value="all">全部平台</option>
            {cards.map((card) => (
              <option key={card.target} value={card.target}>
                {card.name}
              </option>
            ))}
          </select>
        </div>
        {!hasFlow &&
          !addTarget &&
          matched === 0 &&
          !hasError &&
          (platform === "all" || !!accountQuery.trim()) && (
            <div
              role="status"
              className="frame-account-empty flex flex-col items-center gap-2 rounded-panel border border-dashed border-border bg-surface px-5 py-10 text-center"
            >
              <UsersRound
                aria-hidden
                className="mb-1 h-7 w-7 text-fg-3"
                strokeWidth={1.4}
              />
              <p className="m-0 text-body font-medium text-fg-1">
                {loading
                  ? "正在加载账号…"
                  : accountQuery.trim()
                    ? "没有找到匹配的账号"
                    : platform !== "all"
                      ? "此平台还没有账号"
                      : "添加你的第一个账号"}
              </p>
              <p className="m-0 text-caption text-fg-3">
                {accountQuery.trim()
                  ? "试试其他名称、邮箱或平台。"
                  : cards.length
                    ? "点击右上角「添加账号」，选择平台并完成登录。"
                    : "暂无可显示的平台，请在设置中检查平台可见性。"}
              </p>
            </div>
          )}
        {cards.map((card, index) => (
          <CompactAccountsContext.Provider
            key={card.target}
            value={{
              target: card.target,
              query: accountQuery,
              platform,
              addTarget,
              report,
            }}
          >
            <div
              className="contents"
              ref={(element) => {
                if (element) sectionRefs.current.set(card.target, element);
                else sectionRefs.current.delete(card.target);
              }}
            >
              {AUTH_CARD_RENDERERS[card.target](
                index === cards.length - 1 && index > 0 ? "top" : "bottom",
              )}
            </div>
          </CompactAccountsContext.Provider>
        ))}
      </div>
    );
  }

  // Keep login sections as keyed siblings so view changes never cancel OAuth.
  const children: ReactNode[] = [];
  if (isSidebarHome && advanced)
    children.push(
      <Button
        key="back"
        variant="quiet"
        className="self-start"
        onClick={() => setAdvanced(false)}
      >
        {t("frameai.authHome.back", { defaultValue: "Back to accounts" })}
      </Button>,
    );
  if (simple && primaryCard) children.push(renderCard(primaryCard, 0, 1));
  children.push(<FrameStore key="store" />);
  if (!simple)
    children.push(
      <p key="notice" className="m-0 text-caption text-fg-2">
        {t("frameai.accountNotice", {
          defaultValue:
            "Use Add account in the ChatGPT card below to authorize your own OpenAI account. Selecting a provider can sync the target client settings; an active client may need restarting after a provider change.",
        })}
      </p>,
    );
  if (showIntro)
    children.push(
      <p key="intro" className="m-0 max-w-[700px] text-caption text-fg-2">
        {t("settings.authCenter.description")}
      </p>,
    );
  children.push(
    <details
      key="settings"
      open={simple ? undefined : true}
      className="rounded-panel border border-border bg-surface"
    >
      <summary
        hidden={!simple}
        className="cursor-pointer px-4 py-3 text-body font-medium text-fg-1"
      >
        {t("frameai.authHome.settings", { defaultValue: "Account settings" })}
      </summary>
      <div data-tour="auth-toggles" className="flex flex-col gap-3 p-3">
        <OpenBrowserToggle />
        <AutoQuotaToggle />
      </div>
    </details>,
  );
  if (simple && otherCards.length > 0)
    children.push(
      <Button
        key="other-services"
        variant="neutral"
        className="justify-start"
        aria-expanded={otherServicesOpen}
        aria-controls={otherCards
          .map((card) => `${servicesId}-${card.target}`)
          .join(" ")}
        onClick={() => setOtherServicesOpen((open) => !open)}
      >
        {t("frameai.authHome.otherServices", {
          defaultValue: "Other services",
        })}
      </Button>,
    );
  if (cards.length === 0 && orderedEligible.length > 0)
    children.push(
      <div
        key="empty"
        className="rounded-panel border border-border bg-surface px-4 py-6 text-center text-body text-fg-2"
      >
        {t("authCenter.sections.allHidden", {
          defaultValue:
            "All services are hidden. Use Customize to show them again.",
        })}
      </div>,
    );
  const remainingCards = simple ? otherCards : cards;
  children.push(
    ...remainingCards.map((card, index) =>
      renderCard(card, index, remainingCards.length),
    ),
  );
  if (simple)
    children.push(
      <Button
        key="advanced"
        variant="quiet"
        className="self-start"
        onClick={() => setAdvanced(true)}
      >
        {t("frameai.authHome.advanced", { defaultValue: "Advanced view" })}
      </Button>,
    );
  return (
    <div ref={rootRef} className="flex flex-col gap-3">
      {children}
    </div>
  );
}
