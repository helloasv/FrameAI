import React from "react";
import { useTranslation } from "react-i18next";
import { useCodexOauthQuotaByAccountId } from "@/lib/query/subscription";
import {
  AccountQuotaColumn,
  subscriptionQuotaState,
} from "@/components/settings/auth/AccountQuota";

interface CodexOauthAccountQuotaProps {
  /** cc-switch 自管的 ChatGPT 账号 ID */
  accountId: string;
  /** 账号名，拼进刷新按钮的无障碍名字 */
  login?: string;
}

/**
 * 授权中心里单个 ChatGPT (Codex OAuth) 账号的额度：账号行右侧的额度条 + 「x 分钟前 ↻」。
 *
 * 按 accountId 查 cc-switch 自管 OAuth token 的订阅额度（和绑定同一账号的供应商卡片共用缓存），
 * 打开页面时查一次，不轮询；点 ↻ 手动重查。
 */
const CodexOauthAccountQuota: React.FC<CodexOauthAccountQuotaProps> = ({
  accountId,
  login = "",
}) => {
  const { t, i18n } = useTranslation();
  const {
    data: quota,
    isFetching: loading,
    refetch,
    manualIdle,
    isError,
    usingPreviousQuota,
  } = useCodexOauthQuotaByAccountId(accountId, {
    enabled: true,
    autoQuery: false,
  });

  // Account management always answers how much quota is left, independently
  // of the usage display preference used by provider cards.
  const availableQuota = quota
    ? {
        ...quota,
        tiers: quota.tiers.filter(
          (tier) =>
            Number.isFinite(tier.utilization) &&
            tier.utilization >= 0 &&
            tier.utilization <= 100,
        ),
      }
    : undefined;
  const state =
    isError || usingPreviousQuota
      ? {
          kind: "failed" as const,
          reason: t("frameai.authHome.refreshFailed", {
            defaultValue: "No fresh quota. Try again later.",
          }),
        }
      : (subscriptionQuotaState(
          t,
          availableQuota,
          loading,
          i18n.language,
          "left",
        ) ??
        (manualIdle
          ? null
          : {
              kind: "note" as const,
              text: t("frameai.authHome.quotaUnavailable", {
                defaultValue: "Quota unavailable",
              }),
            }));
  if (state?.kind === "rows") {
    state.rows = state.rows.map((row) =>
      row.line.tierName && row.line.left === 0
        ? { ...row, line: { ...row.line, value: "0%" } }
        : row,
    );
  }

  return (
    <AccountQuotaColumn
      login={login}
      heading={
        state?.kind === "rows"
          ? t("frameai.authHome.remaining", { defaultValue: "Remaining" })
          : undefined
      }
      state={state}
      queriedAt={
        isError || usingPreviousQuota ? null : (quota?.queriedAt ?? null)
      }
      loading={loading}
      onRefresh={() => void refetch()}
      idle={manualIdle}
    />
  );
};

export default CodexOauthAccountQuota;
