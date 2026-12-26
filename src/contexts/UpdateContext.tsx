import React, { createContext, useContext } from "react";
import type { ReadyUpdate, UpdateInfo } from "../lib/updater";

interface UpdateContextValue {
  // 更新状态
  hasUpdate: boolean;
  updateInfo: UpdateInfo | null;
  isChecking: boolean;
  error: string | null;

  // 提示状态
  isDismissed: boolean;
  dismissUpdate: () => void;

  // 操作方法
  checkUpdate: () => Promise<boolean>;
  resetDismiss: () => void;

  // 自动更新（下载状态在后端，主窗口重建后从后端取回）
  /** 后台已下好、等确认安装的版本 */
  readyUpdate: ReadyUpdate | null;
  /** 这台机器能不能自动安装（便携版、Linux 非 AppImage 不行） */
  autoUpdateSupported: boolean;
  /** 有应用在用路由服务（重启会切断进行中的请求），随 refreshAutoUpdate 更新 */
  routingInUse: boolean;
  /** 后台正在下载新版本 */
  autoUpdateDownloading: boolean;
  /** 重新向后端要一次自动更新状态（开关改动后调用） */
  refreshAutoUpdate: () => Promise<void>;
  /** 立刻在后台检查并下载（开关打开时调用）；已在下载就不重复发起 */
  startAutoDownload: () => Promise<void>;
}

const UpdateContext = createContext<UpdateContextValue | undefined>(undefined);

// This fork has no FrameAI update channel. Keep consumers compatible while
// preventing checks, downloads and installation prompts for upstream binaries.
const FRAMEAI_UPDATE_STATE: UpdateContextValue = {
  hasUpdate: false,
  updateInfo: null,
  isChecking: false,
  error: null,
  isDismissed: true,
  dismissUpdate: () => {},
  checkUpdate: async () => false,
  resetDismiss: () => {},
  readyUpdate: null,
  autoUpdateSupported: false,
  routingInUse: false,
  autoUpdateDownloading: false,
  refreshAutoUpdate: async () => {},
  startAutoDownload: async () => {},
};

export function UpdateProvider({ children }: { children: React.ReactNode }) {
  return (
    <UpdateContext.Provider value={FRAMEAI_UPDATE_STATE}>
      {children}
    </UpdateContext.Provider>
  );
}

export function useUpdate() {
  const context = useContext(UpdateContext);
  if (!context) {
    throw new Error("useUpdate must be used within UpdateProvider");
  }
  return context;
}
