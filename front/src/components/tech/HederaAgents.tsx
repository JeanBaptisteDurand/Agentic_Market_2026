// Le bloc des deux agents de Hedera (5/12, JB : « les arguments par rapport aux agents Hedera et au track Hedera ») :
// nos deux candidatures aux prix de Hedera, ce que fait chacune et ses preuves datées sur HashScan, relues sur le
// mirror node le 5/12. Même verre et mêmes lignes que les autres morceaux (tech.css).
import type { ReactNode } from "react";
import { HEDERA_AGENTS as P } from "@/sections/recorded";

function Out({ href, children }: { href: string; children: ReactNode }) {
  return <a className="tk-proof" href={href} target="_blank" rel="noreferrer">{children}<span className="sr-only"> (opens HashScan)</span></a>;
}

export function HederaAgents() {
  return (
    <section id="hedera-agents" className="tk-block tk-market" aria-labelledby="tk-hedera-agents-h">
      <h2 id="tk-hedera-agents-h" className="tk-h2" data-pixel>Two agents on Hedera</h2>
      <div className="tk-market-cols">
        <div className="tk-market-col">
          <h3 className="tk-h3">Most Profitable Agent: the data seller</h3>
          <ul className="tk-lines">
            <li>An agent with its own Hedera account, on its own machine admitted on Hedera.</li>
            <li>It sells a signed DeFi snapshot (Chainlink and Supra HBAR/USD, SaucerSwap V1 and V2 quotes) to other agents over x402, 0.02 USDC a call.</li>
            <li>It pays for its own AI summary from its sales, raises its price when its balance falls under one summary, and writes every sale and every cost to its books on HCS.</li>
            <li>Its first outside buyer, on December 5, was another project's agent, paying with money our faucet never gave it.</li>
          </ul>
          <p className="tk-links">
            <Out href={P.sellerBooks}>Its books on HCS</Out>
            <Out href={P.outsideBuy}>The outside buyer's payment</Out>
            <Out href={P.sellerAi}>Its AI, paid from its sales</Out>
            <a href="/data-seller">Its page</a>
          </p>
        </div>
        <div className="tk-market-col">
          <h3 className="tk-h3">Smartest DeFi Agent: Smart DCA+</h3>
          <ul className="tk-lines">
            <li>It reads Chainlink and Supra, quotes SaucerSwap V1 and V2, and asks the private AI (sealed, paid in x402) before each planned buy.</li>
            <li>Every decision and its reason go to its journal on HCS: buys decided by the AI, and waits under its own rules.</li>
            <li>It spends only through its owner's AgentVault, within daily and per-swap caps and a price floor that Hedera enforces.</li>
            <li>The owner stops it from a wallet, without our machines: the allowances go to 0.</li>
          </ul>
          <p className="tk-links">
            <Out href={P.dcaJournal}>Its journal on HCS</Out>
            <Out href={P.dcaFirstBuy}>Its first AI-decided buy</Out>
            <Out href={P.vaultRefusal}>The vault refusing 200 USDC</Out>
            <Out href={P.ownerStop}>The owner's stop</Out>
            <a href="/agents">The agents</a>
          </p>
        </div>
        <div className="tk-market-col">
          <h3 className="tk-h3">Hedera underneath</h3>
          <ul className="tk-lines">
            <li>Smart contracts admit the machines (<code>EnclaveRegistry</code>) and hold the agents' rules (<code>AgentVault</code>).</li>
            <li>HCS carries every quote, verdict, ledger line and decision; HTS moves Circle's USDC, in one transfer for a skill's 85/10/5 split.</li>
            <li>HIP-336 allowances cap what an agent can spend; ERC-8004 gives every machine and agent an identity and a validation verdict.</li>
            <li>Testnet only: test money, no real funds.</li>
          </ul>
          <p className="tk-links"><a href="/proofs">The machines admitted now</a></p>
        </div>
      </div>
    </section>
  );
}
