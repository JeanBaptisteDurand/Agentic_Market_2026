// Des preuves datées, déjà écrites sur Hedera testnet, que l'accueil et la page Technologie citent telles quelles
// (5/12). Ce ne sont pas des lectures en direct : chacune est un fait passé, vérifié sur le mirror node au moment de
// l'écrire (docs/ai/journal/2026-12-05-landing.md), avec sa date. Les identifiants en direct, eux, viennent toujours de
// l'indexeur. Un seul endroit, pour que le test des sources sache où ils sont permis (test/args.test.tsx).
import { REPO_URL } from "@/lib/brand";

/** docs/tokenomics.md sur GitHub : le partage, les votes, le pool des créateurs et sa règle v1. */
export const TOKENOMICS_URL = `${REPO_URL}/blob/main/docs/tokenomics.md`;

/** Le premier acheteur extérieur (5/12, 15 h 14 UTC) : un instantané du vendeur de données, 0,02 USDC, en x402. */
export const OUTSIDE_BUY = { href: "https://hashscan.io/testnet/transaction/0.0.7162784-1796483645-908639641", at: "December 5, 15:14 UTC" } as const;

/**
 * L'époque 1 du pool des créateurs (5/12, 17 h 50 UTC), le message `rewards-epoch` sur le sujet `skills` : pool
 * 0,001375 USDC (la moitié du solde de la plateforme, 0,00275), une seule compétence pondérée (video-cut : vérifiée,
 * un vote noté 5, un appel payé), la nôtre, donc exclue : rien de payé, sa part reste dans le pool.
 */
export const EPOCH_1 = {
  href: "https://hashscan.io/testnet/transaction/0.0.11735479-1796493053-472598720",
  at: "December 5, 17:50 UTC",
  pool: "0.001375",
  skill: "video-cut",
} as const;

/** Le vote que l'époque 1 a compté (ReceiptVotes.vote, 5/12, 17 h 50 UTC), par notre propre portefeuille de test. */
export const EPOCH_1_VOTE = { href: "https://hashscan.io/testnet/transaction/0x846144659c3cccd9df7b37e44c4d60c49f3fe2c3124e67e25998542ee1893495" } as const;

/** The two Hedera agents' dated proofs (read on the mirror node on December 5, 2026), for the Technology page's block. */
export const HEDERA_AGENTS = {
  sellerBooks: "https://hashscan.io/testnet/topic/0.0.11738165",
  outsideBuy: "https://hashscan.io/testnet/transaction/0.0.7162784-1796483645-908639641",
  sellerAi: "https://hashscan.io/testnet/transaction/0.0.7162784-1796437413-789088384",
  dcaJournal: "https://hashscan.io/testnet/topic/0.0.11738304",
  dcaFirstBuy: "https://hashscan.io/testnet/transaction/0.0.7314364-1796444696-038586850",
  vaultRefusal: "https://hashscan.io/testnet/transaction/0.0.7314364-1796429792-321955828",
  ownerStop: "https://hashscan.io/testnet/transaction/0.0.11735548-1796429825-606266468",
} as const;
