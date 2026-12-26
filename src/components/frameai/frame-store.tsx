import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { settingsApi } from "@/lib/api/settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import "./frame-store.css";

interface Item {
  id: string;
  category: string;
  name: string;
  note: string;
  price: number | null;
  cost: number | null;
  usd: number | null;
  feeUsd: number;
  market: number | null;
  marketUsd: number | null;
  referenceOnly: boolean;
}
interface PriceOverride {
  price: number | null;
  cost: number | null;
  commissionPercent: number | null;
  targetMarginPercent: number | null;
}
interface Settings {
  fx: number;
  feePercent: number;
  commissionPercent: number;
  targetMarginPercent: number;
  promotionTitle: string;
  promotionUrl: string;
  overrides: Record<string, PriceOverride>;
}
interface Snapshot {
  items: Item[];
  settings: Settings;
  internalCatalog: boolean;
}

const money = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value) ? "待报价" : `¥${value.toFixed(2)}`;

function Amount({
  label,
  value,
  onChange,
  max = 1_000_000_000,
  required = false,
}: {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  max?: number;
  required?: boolean;
}) {
  return (
    <label className="frame-field">
      {label}
      <Input
        type="number"
        min="0"
        max={max}
        step="any"
        required={required}
        value={value ?? ""}
        placeholder="未设置"
        onChange={(event) =>
          onChange(
            event.target.value === "" ? null : event.target.valueAsNumber,
          )
        }
      />
    </label>
  );
}

export function FrameStore() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [view, setView] = useState<"catalog" | "settings" | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("全部");
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    invoke<Snapshot>("frame_store_load")
      .then((data) => {
        if (active) {
          setSnapshot(data);
          setDraft(data.settings);
        }
      })
      .catch(() => {
        if (active) setError("本地目录加载失败，请检查用户数据目录后重试。");
      });
    return () => {
      active = false;
    };
  }, []);

  const close = () => {
    if (!busy) {
      setView(null);
      setEditing(null);
      setDraft(snapshot?.settings ?? null);
      setSaved(false);
    }
  };
  const open = (next: "catalog" | "settings") => {
    setDraft(snapshot?.settings ?? null);
    setView(next);
    setSaved(false);
    setEditing(null);
  };
  const update = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    if (draft) {
      setDraft({ ...draft, [key]: value });
      setSaved(false);
    }
  };
  const override = (
    id: string,
    key: keyof PriceOverride,
    value: number | null,
  ) => {
    if (!draft) return;
    const previous = draft.overrides[id] ?? {
      price: null,
      cost: null,
      commissionPercent: null,
      targetMarginPercent: null,
    };
    update("overrides", {
      ...draft.overrides,
      [id]: { ...previous, [key]: value },
    });
  };
  const save = async () => {
    if (!draft || !snapshot) return;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const settings = await invoke<Settings>("frame_store_save", {
        settings: draft,
      });
      setSnapshot({ ...snapshot, settings });
      setDraft(settings);
      setSaved(true);
    } catch (cause) {
      setError(
        typeof cause === "string" ? cause : "设置保存失败，请检查输入后重试。",
      );
    } finally {
      setBusy(false);
    }
  };
  const settings = draft ?? snapshot?.settings;
  const categories = [
    "全部",
    ...new Set(snapshot?.items.map((item) => item.category) ?? []),
  ];
  const items =
    snapshot?.items.filter(
      (item) =>
        (category === "全部" || item.category === category) &&
        `${item.name} ${item.category} ${item.note}`
          .toLocaleLowerCase()
          .includes(query.toLocaleLowerCase()),
    ) ?? [];

  return (
    <section className="frame-store" aria-label="FrameAI 产品与推广">
      <Button
        type="button"
        className="frame-promo"
        variant="quiet"
        size="compact"
        disabled={!snapshot || busy}
        onClick={async () => {
          if (!snapshot?.settings.promotionUrl) {
            open("catalog");
            return;
          }
          setBusy(true);
          setError("");
          try {
            await invoke("frame_store_open_promotion");
          } catch {
            setError("推广地址未能打开，请检查推广设置。");
          } finally {
            setBusy(false);
          }
        }}
      >
        <span className="frame-promo-body">
          <strong>
            {snapshot?.settings.promotionTitle ?? "FrameAI · 产品与服务目录"}
          </strong>
          <span className="frame-promo-sub">
            {snapshot?.settings.promotionUrl
              ? snapshot.settings.promotionUrl ===
                "https://ai.thelinkfx.com/#catalog"
                ? "会员充值 · 人工询价 ↗"
                : "打开推广 ↗"
              : "本地估算 · 非实时账单"}
          </span>
        </span>
      </Button>
      <div className="frame-store-actions">
        <Button
          type="button"
          variant="neutral"
          size="compact"
          disabled={!snapshot}
          onClick={() => open("catalog")}
        >
          产品目录{" "}
          <span className="frame-count">{snapshot?.items.length ?? "—"}</span>
        </Button>
        <Button
          type="button"
          variant="neutral"
          size="compact"
          disabled={!snapshot}
          onClick={() => open("settings")}
        >
          推广设置
        </Button>
      </div>
      {error && !view && (
        <p className="frame-error" role="alert">
          {error}
        </p>
      )}
      {view && settings && (
        <Dialog
          open
          onOpenChange={(isOpen) => {
            if (!isOpen) close();
          }}
        >
          <DialogContent
            className="frame-store-sheet"
            onEscapeKeyDown={(event) => {
              if (busy) event.preventDefault();
            }}
          >
            <DialogHeader className="frame-sheet-header">
              <div>
                <DialogTitle>
                  {view === "catalog" ? "产品目录" : "推广与报价设置"}
                </DialogTitle>
                <DialogDescription>
                  {snapshot?.internalCatalog ? "内部历史目录" : "本地服务目录"}{" "}
                  · 金额为估算，非实时账单
                </DialogDescription>
              </div>
              <Button
                type="button"
                variant="neutral"
                size="compact"
                onClick={close}
                disabled={busy}
                aria-label="关闭目录"
              >
                关闭
              </Button>
            </DialogHeader>
            {view === "catalog" ? (
              <>
                <Input
                  className="frame-search"
                  type="search"
                  aria-label="搜索产品"
                  placeholder="搜索产品、分类或备注…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                <nav className="frame-categories" aria-label="产品分类">
                  {categories.map((name) => (
                    <Button
                      type="button"
                      key={name}
                      variant="quiet"
                      size="compact"
                      aria-pressed={category === name}
                      onClick={() => setCategory(name)}
                    >
                      {name}
                    </Button>
                  ))}
                </nav>
                <div className="frame-items">
                  {items.length === 0 && (
                    <p className="frame-empty">
                      没有匹配产品，试试其他关键词。
                    </p>
                  )}
                  {items.map((item) => {
                    if (
                      item.id === "frame-install" ||
                      item.id === "frame-setup"
                    ) {
                      const service =
                        item.id === "frame-install" ? "install" : "setup";
                      return (
                        <article className="frame-item" key={item.id}>
                          <div className="frame-item-title">
                            <strong>{item.name}</strong>
                            <b>
                              {item.price == null
                                ? "官网报价"
                                : money(item.price)}
                            </b>
                          </div>
                          <p>{item.note}</p>
                          <Button
                            type="button"
                            variant="neutral"
                            size="compact"
                            onClick={() =>
                              void settingsApi
                                .openExternal(
                                  `https://ai.thelinkfx.com/?service=${service}#catalog`,
                                )
                                .catch(() =>
                                  setError(
                                    "无法打开预约页，请访问 ai.thelinkfx.com。",
                                  ),
                                )
                            }
                          >
                            预约指导 ↗
                          </Button>
                        </article>
                      );
                    }
                    const local = settings.overrides[item.id];
                    const cost =
                      local?.cost ??
                      item.cost ??
                      (item.usd == null
                        ? null
                        : (item.usd + item.feeUsd) *
                          settings.fx *
                          (1 + settings.feePercent / 100));
                    const retail = local?.price ?? item.price;
                    const commission =
                      local?.commissionPercent ?? settings.commissionPercent;
                    const margin =
                      local?.targetMarginPercent ??
                      settings.targetMarginPercent;
                    const denominator = 1 - (commission + margin) / 100;
                    const suggested =
                      cost == null || denominator <= 0
                        ? null
                        : cost / denominator;
                    const profit =
                      retail == null || cost == null
                        ? null
                        : retail * (1 - commission / 100) - cost;
                    return (
                      <article className="frame-item" key={item.id}>
                        <div className="frame-item-title">
                          <strong>{item.name}</strong>
                          <span className="frame-badge">
                            {item.referenceOnly ? "只读参考" : "估算"}
                          </span>
                        </div>
                        <div className="frame-prices">
                          <span>
                            {item.referenceOnly ? "历史参考" : "零售价"}
                            <b>
                              {money(
                                retail ??
                                  item.market ??
                                  (item.marketUsd == null
                                    ? null
                                    : item.marketUsd * settings.fx),
                              )}
                            </b>
                          </span>
                          <span>
                            成本估算<b>{money(cost)}</b>
                          </span>
                          {!item.referenceOnly && (
                            <span>
                              目标建议价<b>{money(suggested)}</b>
                            </span>
                          )}
                        </div>
                        {item.usd != null && (
                          <p>
                            历史 ${item.usd.toFixed(2)} + 费用 $
                            {item.feeUsd.toFixed(2)} · 汇率 {settings.fx} ·
                            手续费 {settings.feePercent}%
                          </p>
                        )}
                        <p>{item.note}</p>
                        {!item.referenceOnly && (
                          <>
                            <div className="frame-item-foot">
                              <span>
                                提成 {commission}% · 目标 {margin}% · 预计利润{" "}
                                {money(profit)}
                              </span>
                              <Button
                                type="button"
                                className="frame-text-button"
                                variant="quiet"
                                size="compact"
                                onClick={() =>
                                  setEditing(
                                    editing === item.id ? null : item.id,
                                  )
                                }
                              >
                                {editing === item.id ? "收起" : "调整报价"}
                              </Button>
                            </div>
                            {editing === item.id && (
                              <div className="frame-edit-grid">
                                <Amount
                                  label="零售价 / CNY"
                                  value={local?.price ?? null}
                                  onChange={(v) =>
                                    override(item.id, "price", v)
                                  }
                                />
                                <Amount
                                  label="成本覆盖 / CNY"
                                  value={local?.cost ?? null}
                                  onChange={(v) => override(item.id, "cost", v)}
                                />
                                <Amount
                                  label="提成 / %"
                                  max={100}
                                  value={local?.commissionPercent ?? null}
                                  onChange={(v) =>
                                    override(item.id, "commissionPercent", v)
                                  }
                                />
                                <Amount
                                  label="目标利润率 / %"
                                  max={99}
                                  value={local?.targetMarginPercent ?? null}
                                  onChange={(v) =>
                                    override(item.id, "targetMarginPercent", v)
                                  }
                                />
                                <small>
                                  留空沿用历史金额或全局假设；利润扣除成本与提成。费用已包含的成本请直接覆盖。
                                </small>
                              </div>
                            )}
                          </>
                        )}
                      </article>
                    );
                  })}
                </div>
              </>
            ) : (
              <form
                id="frame-store-settings"
                className="frame-settings"
                onSubmit={(event) => {
                  event.preventDefault();
                  void save();
                }}
              >
                <label className="frame-field">
                  推广标题
                  <Input
                    required
                    maxLength={80}
                    value={settings.promotionTitle}
                    onChange={(event) =>
                      update("promotionTitle", event.target.value)
                    }
                  />
                </label>
                <label className="frame-field">
                  推广链接 / HTTPS
                  <Input
                    type="url"
                    placeholder="留空时打开本地产品目录"
                    value={settings.promotionUrl}
                    onChange={(event) =>
                      update("promotionUrl", event.target.value)
                    }
                  />
                </label>
                <p>
                  仅填写自己有权推广的公开页面。保存不会访问地址；点击横幅才会打开浏览器。
                </p>
                <div className="frame-edit-grid">
                  <Amount
                    required
                    label="历史美元汇率 / USD→CNY"
                    max={1000}
                    value={settings.fx}
                    onChange={(v) => update("fx", v ?? 0)}
                  />
                  <Amount
                    required
                    label="换算手续费 / %"
                    max={100}
                    value={settings.feePercent}
                    onChange={(v) => update("feePercent", v ?? 0)}
                  />
                  <Amount
                    required
                    label="默认提成 / %"
                    max={100}
                    value={settings.commissionPercent}
                    onChange={(v) => update("commissionPercent", v ?? 0)}
                  />
                  <Amount
                    required
                    label="目标利润率 / %"
                    max={99}
                    value={settings.targetMarginPercent}
                    onChange={(v) => update("targetMarginPercent", v ?? 0)}
                  />
                </div>
                <p>
                  历史假设可编辑，不代表当前汇率。目标建议价 = 成本 ÷（1 −
                  提成率 − 目标利润率）；比例之和须小于 100% 才能估算。
                </p>
              </form>
            )}
            <div className="frame-save-row">
              <span role="status">
                {saved ? "已保存到本机用户目录" : "修改仅保存于当前用户"}
              </span>
              <Button
                type="button"
                variant="solid"
                size="compact"
                disabled={busy}
                onClick={() => {
                  if (view === "settings") {
                    const form = document.getElementById(
                      "frame-store-settings",
                    ) as HTMLFormElement | null;
                    form?.requestSubmit();
                  } else void save();
                }}
              >
                {busy ? "保存中…" : "保存设置"}
              </Button>
            </div>
            {error && (
              <p className="frame-error" role="alert">
                {error}
              </p>
            )}
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
