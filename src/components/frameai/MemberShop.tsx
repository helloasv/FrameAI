import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { settingsApi } from "@/lib/api/settings";
import { mountShop, type ShopReply } from "../../../website/app.js";
import "../../../website/booking.css";

export function MemberShop({ active }: { active: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const instance = useRef<ReturnType<typeof mountShop> | null>(null);
  useEffect(
    () => () => {
      instance.current?.destroy();
      instance.current = null;
    },
    [],
  );
  useEffect(() => {
    if (!active || !root.current) return;
    if (instance.current) {
      void instance.current.refresh();
      return;
    }
    instance.current = mountShop(root.current, {
      catalog: () => invoke<ShopReply>("frame_shop_catalog"),
      submit: (order) => invoke<ShopReply>("frame_shop_request", { order }),
      status: (input) => invoke<ShopReply>("frame_shop_status", { input }),
      openPayment: async (url) => {
        if (
          typeof url !== "string" ||
          !/^https:\/\/qr\.alipay\.com\/[A-Za-z0-9_-]{6,160}(?![\s\S])/.test(
            url,
          )
        ) {
          throw new Error("Invalid payment URL");
        }
        await settingsApi.openExternal(url);
      },
    });
  }, [active]);
  return <div ref={root} className="frame-workspace" />;
}
