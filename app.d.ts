export const titles: ReadonlyMap<string,string>;
export type ShopReply = {status: number; body: unknown};
export interface ShopOrder {
  requestId: string;
  service: string;
  email: string;
  consent: true;
  expectedPrice: number | null;
}
export function mountShop(root: HTMLElement, transport: {
  catalog: () => Promise<ShopReply>;
  submit: (order: ShopOrder) => Promise<ShopReply>;
  preset?: string | null;
}): { destroy(): void; refresh(): Promise<void> };
