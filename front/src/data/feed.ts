// Flux simulé, à la forme d'une ligne de reçu de l'indexeur (services/api, lecture du mirror node Hedera).
// Rien ici n'est un vrai appel : la légende du bloc le dit en clair tant que le flux n'est pas branché.
export type Receipt = {
  consensus_timestamp: string; // secondes.nanosecondes, format du mirror node
  transaction_id: string;
  skill: string;
  amount_usdc: string;
  machine: string;
  hashscan_url: string;
};

const SKILLS = ["subtitles", "video-cut", "subtitles", "audio-clean", "video-cut", "subtitles"];
const MACHINES = ["tdx-a1", "tdx-b4", "tdx-a1", "tdx-c2"];
const AMOUNTS = ["0.04", "0.12", "0.04", "0.02", "0.09"];
let n = 0;

export function simulatedReceipt(at = Date.now()): Receipt {
  n++;
  const secs = Math.floor(at / 1000);
  const nanos = String((at % 1000) * 1e6 + n).padStart(9, "0");
  const account = `0.0.${4810000 + ((n * 7919) % 9000)}`;
  return {
    consensus_timestamp: `${secs}.${nanos}`,
    transaction_id: `${account}@${secs}.${nanos}`,
    skill: SKILLS[n % SKILLS.length],
    amount_usdc: AMOUNTS[n % AMOUNTS.length],
    machine: MACHINES[n % MACHINES.length],
    hashscan_url: "https://hashscan.io/testnet",
  };
}

export function seedReceipts(count: number) {
  const now = Date.now();
  return Array.from({ length: count }, (_, i) => simulatedReceipt(now - (i + 1) * 17000));
}

export const timeOf = (r: Receipt) => {
  const d = new Date(parseFloat(r.consensus_timestamp) * 1000);
  return d.toISOString().slice(11, 19);
};
