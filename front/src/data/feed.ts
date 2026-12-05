// Une ligne du fil des reçus : un appel payé et réglé sur Hedera, lu dans les livres des machines par l'indexeur
// (services/api, `GET /api/ledger?kind=revenue`), converti par src/data/live.ts (toReceipts).
export type Receipt = {
  consensus_timestamp: string; // secondes.nanosecondes, format du mirror node
  transaction_id: string;
  skill: string;
  amount_usdc: string;
  machine: string;
  /** ce que la machine peut joindre : rien pour une compétence */
  network: string;
  hashscan_url: string;
};

export const timeOf = (r: Receipt) => {
  const d = new Date(parseFloat(r.consensus_timestamp) * 1000);
  return d.toISOString().slice(11, 19);
};

/** La date du reçu, quand il n'est pas d'aujourd'hui (UTC). */
export const dayOf = (r: Receipt, now = Date.now()) => {
  const d = new Date(parseFloat(r.consensus_timestamp) * 1000).toISOString().slice(0, 10);
  return d === new Date(now).toISOString().slice(0, 10) ? null : d;
};
