import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { useCodexOauthQuotaByAccountId } from "@/lib/query/subscription";

vi.mock("@/lib/query/quotaPolicy", () => ({
  useQuotaPolicy: () => ({ autoAllowed: false, manualOnly: true }),
  isManualIdle: (_: unknown, q: { data: unknown }) => q.data === undefined,
}));

it.each([429, 503])("identifies stale per-account quota after HTTP %s", async (status) => {
  const client = new QueryClient();
  const key = ["codex_oauth", "quota", "sample-a"];
  const quota = { success: true, tiers: [{ name: "five_hour", utilization: 25 }] };
  client.setQueryData(key, quota);
  const hook = renderHook(
    (account: string) => useCodexOauthQuotaByAccountId(account),
    {
      initialProps: "sample-a",
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  expect(hook.result.current.usingPreviousQuota).toBe(false);
  act(() => {
    client.setQueryData(key, { success: false, error: "HTTP " + status, tiers: [] });
  });
  await waitFor(() => expect(hook.result.current.usingPreviousQuota).toBe(true));
  expect(hook.result.current.data).toEqual(quota);
  hook.rerender("sample-b");
  expect(hook.result.current.data).toBeUndefined();
  expect(hook.result.current.usingPreviousQuota).toBe(false);
  hook.unmount();
  client.clear();
});
