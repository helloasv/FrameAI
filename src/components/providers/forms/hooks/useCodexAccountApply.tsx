import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { providersApi, type SwitchResult } from "@/lib/api/providers";
import { proxyApi } from "@/lib/api/proxy";
import { resolveManagedAccountId } from "@/lib/authBinding";
import { useSwitchProviderMutation } from "@/lib/query/mutations";
import { resolveCodexOfficialIdentity } from "@/utils/providerCapabilities";
import type { Provider } from "@/types";

function matchesAccount(provider: Provider, accountId: string) {
  return (
    resolveCodexOfficialIdentity("codex", provider) === "managed_account" &&
    resolveManagedAccountId(provider.meta, "codex_oauth") === accountId
  );
}

export function codexApplyResultMessage(result: SwitchResult): string {
  const route = result.route;
  let message = route
    ? route.kind === "remembered"
      ? "模式已变化：仅记住了 Codex 路由选择，未应用账号到直连配置。"
      : route.kind === "route"
        ? "模式已变化：已更新 Codex 路由目标，未确认直连账号已应用。"
        : "模式已变化：已更新 Codex 聚合模式选择，未确认直连账号已应用。"
    : "已更新 Codex 配置，已打开的桌面端可能需要彻底退出再重开，当前窗口账号未验证。";
  if (route) {
    message += route.clientConfigChanged
      ? "客户端配置有变更；当前窗口账号未验证。"
      : "客户端配置未变更；当前窗口账号未验证。";
  }
  if (result.warnings?.length) {
    // Backend details may contain paths or credential material: only display known meanings.
    message += result.warnings.some((warning) =>
      warning.startsWith("codex_auth_cleanup_failed"),
    )
      ? "警告：旧登录凭据清理未完成。"
      : "警告：部分配置处理未完成，请在 Codex 配置页检查。";
  }
  if (result.codexHistorySplit) {
    message += `会话分组已变化，原分组的 ${result.codexHistorySplit.lockedThreads} 个会话可能只能查看。`;
  }
  return message;
}

/** Only the existing provider switch writes configuration. No login or process operations. */
export function useCodexAccountApply(
  blocked: boolean,
  availableAccountIds: readonly string[],
) {
  const mutation = useSwitchProviderMutation("codex", { reportErrors: false });
  const lock = useRef(false);
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const availableRef = useRef(availableAccountIds);
  availableRef.current = availableAccountIds;
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Record<string, string>>({});
  const [choice, setChoice] = useState<{
    accountId: string;
    providers: Pick<Provider, "id" | "name">[];
  } | null>(null);

  const apply = async (accountId: string, providerId?: string) => {
    const unavailable = () =>
      blockedRef.current || !availableRef.current.includes(accountId);
    if (lock.current || unavailable()) return;
    lock.current = true;
    setPending(true);
    const tell = (message: string) =>
      setFeedback((current) => ({ ...current, [accountId]: message }));
    try {
      setChoice(null);
      setFeedback({});
      if ((await proxyApi.getAppMode("codex")).mode !== "direct") {
        tell("请先在 Codex 配置页切换到直连模式，再应用此账号。");
        return;
      }
      // getAll also syncs managed account cards. Never run it just for this action at startup.
      const matches = Object.values(await providersApi.getAll("codex")).filter(
        (provider) => matchesAccount(provider, accountId),
      );
      if (unavailable()) return;
      if (!matches.length) {
        tell(
          "未找到精确绑定此账号的 Codex 官方卡，请在 Codex 配置页检查绑定。",
        );
        return;
      }
      if (!providerId && matches.length > 1) {
        setChoice({
          accountId,
          providers: matches.map(({ id, name }) => ({ id, name })),
        });
        tell("此账号绑定了多个 Codex 官方卡，请选择要应用的卡片。");
        return;
      }
      const provider = providerId
        ? matches.find((candidate) => candidate.id === providerId)
        : matches[0];
      if (!provider) {
        tell("卡片绑定已变化，请重新点击应用到 Codex。");
        return;
      }
      if ((await proxyApi.getAppMode("codex")).mode !== "direct") {
        tell("Codex 模式已变化，请切换到直连模式后重试。");
        return;
      }
      if (unavailable()) return;
      tell(codexApplyResultMessage(await mutation.mutateAsync(provider.id)));
    } catch {
      tell(
        "应用到 Codex 失败，请检查账号授权和 Codex 配置后重试；当前窗口账号未验证。",
      );
    } finally {
      lock.current = false;
      setPending(false);
    }
  };

  return (accountId: string, needsReauth: boolean) => ({
    applyAction: (
      <Button
        type="button"
        variant="default"
        size="compact"
        className="shrink-0"
        disabled={needsReauth || blocked || pending || mutation.isPending}
        onClick={() => void apply(accountId)}
      >
        {pending ? "正在应用…" : "应用到 Codex"}
      </Button>
    ),
    applyFeedback: (
      <div className="text-caption text-fg-2" role="status">
        {feedback[accountId]}
        {choice?.accountId === accountId && (
          <div className="flex flex-wrap gap-2 pt-1">
            {choice.providers.map((provider) => (
              <Button
                key={provider.id}
                type="button"
                variant="neutral"
                size="compact"
                disabled={blocked || needsReauth || pending}
                onClick={() => void apply(accountId, provider.id)}
              >
                {provider.name}
              </Button>
            ))}
            <Button
              type="button"
              variant="quiet"
              size="compact"
              onClick={() => setChoice(null)}
            >
              取消
            </Button>
          </div>
        )}
      </div>
    ),
  });
}
