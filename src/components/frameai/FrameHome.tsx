import { useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronRight, ShoppingBag } from "lucide-react";
import type { AppId } from "@/lib/api/types";
import { AuthCenterPanel } from "@/components/settings/AuthCenterPanel";
import { settingsApi } from "@/lib/api/settings";
import { Button } from "@/components/ui/button";
import { ProviderIcon } from "@/components/ProviderIcon";
import { TaskSplit } from "./TaskSplit";
import { MemberShop } from "./MemberShop";
import "./home.css";

type Tab = "accounts" | "store" | "api" | "skills";
interface Props {
  tab: Tab;
  onTabChange: (tab: Tab) => void;
  onConfigure?: (app: AppId) => void;
  skills?: ReactNode;
  authActive?: boolean;
}

export function FrameHome({
  tab,
  onTabChange,
  onConfigure,
  skills,
  authActive = true,
}: Props) {
  const [linkError, setLinkError] = useState(false);
  const visit = () => {
    setLinkError(false);
    void settingsApi
      .openExternal("https://ai.thelinkfx.com/#catalog")
      .catch(() => setLinkError(true));
  };
  return (
    <div className="frame-home flex min-h-0 flex-1 flex-col">
      <div className="frame-scroll" hidden={tab !== "accounts"}>
        <div className="frame-workspace">
          <div className="frame-shop-link">
            <button
              type="button"
              className="frame-offer"
              onClick={() => onTabChange("store")}
            >
              <span className="frame-offer-icon">
                <ShoppingBag size={16} aria-hidden />
              </span>
              会员充值
              <span>ChatGPT · Claude · Google AI · Codex</span>
              <ChevronRight size={15} aria-hidden />
            </button>
            <button type="button" onClick={visit} className="frame-external">
              网页商城 <ArrowUpRight size={14} aria-hidden />
            </button>
          </div>
          {linkError && (
            <p role="alert" className="frame-link-error">
              无法打开官网，请访问 ai.thelinkfx.com。
            </p>
          )}
          {authActive && <AuthCenterPanel compactHome showIntro={false} />}
          <TaskSplit />
        </div>
      </div>
      <div className="frame-scroll" hidden={tab !== "store"}>
        <MemberShop active={tab === "store"} />
      </div>
      {tab === "api" && (
        <div className="frame-scroll">
          <section className="frame-workspace frame-api">
            <h2 className="text-xl font-semibold">API 配置</h2>
            <p className="mb-4 mt-1 text-sm text-fg-2">
              选择要配置的工具。API 用量与会员额度分别计费。
            </p>
            <div className="frame-tool-list">
              {(["codex", "claude", "gemini", "opencode"] as const).map(
                (id, i) => (
                  <button
                    type="button"
                    key={id}
                    className="frame-tool"
                    onClick={() => onConfigure?.(id)}
                  >
                    <span className="frame-tool-identity">
                      <span className="frame-tool-icon" aria-hidden>
                        <ProviderIcon
                          icon={id === "codex" ? "openai" : id}
                          name={id}
                          size={23}
                        />
                      </span>
                      {["Codex", "Claude Code", "Gemini CLI", "OpenCode"][i]}
                    </span>
                    <ChevronRight size={16} aria-hidden />
                  </button>
                ),
              )}
            </div>
            <Button
              type="button"
              variant="quiet"
              className="mt-4"
              onClick={() => onTabChange("accounts")}
            >
              返回账号
            </Button>
          </section>
        </div>
      )}
      {tab === "skills" && skills}
    </div>
  );
}
