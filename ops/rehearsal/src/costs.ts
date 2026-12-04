/**
 * What each payer of the run paid in HBAR, read on the local mirror node (same fee schedule as
 * testnet): every transaction whose id starts with the account (it paid the fee), grouped by type,
 * with the gas used by its contract calls. Relay transactions are paid by the relay's operator
 * (`0.0.2` locally): their gas is counted for the sender (`from` of the contract result) instead.
 */
import { REHEARSAL_ENV } from "./env.ts";

type Tx = { transaction_id: string; name: string; charged_tx_fee: number; result: string };
type Page<T> = { links?: { next?: string | null } } & T;

async function all<T>(path: string, key: string, max = 2000): Promise<T[]> {
  const out: T[] = [];
  let next: string | null = path;
  while (next !== null && out.length < max) {
    const response = await fetch(`${REHEARSAL_ENV.MIRROR_NODE_URL}${next}`);
    if (!response.ok) break;
    const json = (await response.json()) as Page<Record<string, unknown>>;
    out.push(...((json[key] as T[] | undefined) ?? []));
    next = json.links?.next ?? null;
  }
  return out;
}

export type PayerCost = { label: string; account: string; transactions: number; hbar: string; byType: string; evmGas: string; balance: string };

/** The HBAR paid by `account` (fees of the transactions it paid), and the gas of its EVM calls through the relay. */
export async function costOf(label: string, account: string, evmAddress: string | null): Promise<PayerCost> {
  const txs = (await all<Tx>(`/api/v1/transactions?account.id=${account}&limit=100&order=asc`, "transactions")).filter((t) => t.transaction_id.startsWith(`${account}-`));
  const byType = new Map<string, { n: number; fee: number }>();
  let fee = 0;
  for (const t of txs) {
    fee += t.charged_tx_fee;
    const e = byType.get(t.name) ?? { n: 0, fee: 0 };
    e.n++;
    e.fee += t.charged_tx_fee;
    byType.set(t.name, e);
  }
  let gas = 0;
  let calls = 0;
  if (evmAddress !== null) {
    const results = await all<{ gas_used: number; from: string }>(`/api/v1/contracts/results?from=${evmAddress}&limit=100&order=asc`, "results");
    for (const r of results) {
      gas += r.gas_used;
      calls++;
    }
  }
  const hbar = (tinybars: number) => (tinybars / 1e8).toFixed(4);
  const info = (await (await fetch(`${REHEARSAL_ENV.MIRROR_NODE_URL}/api/v1/accounts/${account}`)).json()) as { balance?: { balance?: number } };
  return {
    label,
    account,
    transactions: txs.length,
    hbar: hbar(fee),
    byType: [...byType.entries()].map(([name, e]) => `${name} ×${e.n} ${hbar(e.fee)}`).join(", "),
    evmGas: calls > 0 ? `${calls} calls, ${gas} gas` : "none",
    balance: hbar(info.balance?.balance ?? 0),
  };
}
