import { createContext, useContext } from "react";
import type { AuthCenterTarget } from "@/lib/api";

export interface CompactAccountSummary {
  count: number;
  matched: number;
  status: "loading" | "error" | "ready";
  busy: boolean;
  blocked: boolean;
  /** A native login-method selector must be shown before starting authorization. */
  requiresSetup: boolean;
  add: () => void;
}

/** The native account groups remain the sole owners of queries and login flows. */
export const CompactAccountsContext = createContext<{
  target: AuthCenterTarget;
  query: string;
  platform: AuthCenterTarget | "all";
  addTarget: AuthCenterTarget | null;
  report: (
    target: AuthCenterTarget,
    summary: CompactAccountSummary | null,
  ) => void;
} | null>(null);

export const useCompactAccounts = () => useContext(CompactAccountsContext);
