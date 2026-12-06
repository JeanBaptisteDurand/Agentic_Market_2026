// Le septième morceau de la page Technologie (5/12, JB : « on a un marché ouvert avec une tokenomics : une part de
// l'argent généré paie ceux qui créent les compétences ou les agents ; les vérifiés les mieux votés sont payés par le
// pool général »). Même verre et mêmes lignes que les six autres (tech.css), sur toute la largeur : ce qui tourne, la
// première époque écrite sur Hedera (avec ses preuves, src/sections/recorded.ts), ce qui n'est pas construit. Le texte
// suit docs/tokenomics.md, rien de plus : la règle v2 (les modèles d'agents validés et utilisés se partagent 30 % du
// pool) est en service ; tous les modèles sont à nous aujourd'hui, donc aucun créateur de modèle n'est payé.
import type { ReactNode } from "react";
import { EPOCH_1, EPOCH_1_VOTE, TOKENOMICS_URL } from "@/sections/recorded";

function Out({ href, children }: { href: string; children: ReactNode }) {
  return <a className="tk-proof" href={href} target="_blank" rel="noreferrer">{children}<span className="sr-only"> (opens HashScan or GitHub)</span></a>;
}

export function Tokenomics() {
  return (
    <section id="open-market" className="tk-block tk-market" aria-labelledby="tk-open-market-h">
      <h2 id="tk-open-market-h" className="tk-h2" data-pixel>Open market and tokenomics</h2>
      <div className="tk-market-cols">
        <div className="tk-market-col">
          <h3 className="tk-h3">Live</h3>
          <ul className="tk-lines">
            <li>Anyone can publish a sealed skill. Our verifier marks each version verified or flagged on <code>SkillRegistry</code>.</li>
            <li>Each paid call is split in one HTS transfer by the skill's own sealed machine: 85&nbsp;% to the creator, 10&nbsp;% to the operator, 5&nbsp;% to the platform.</li>
            <li>Votes are bound to paid receipts: only the payer votes, once per receipt the admitted machine signed, rated 1 to 5 and weighted by the amount paid (<code>ReceiptVotes</code>). A fake review costs a real call.</li>
            <li>The creators' pool: each epoch, half the platform's USDC by default (at most 5 USDC). Under rule v2, 70&nbsp;% of it goes to the skills that are verified, voted and used in the epoch, in proportion to votes × rating × paid calls. Our own accounts are never paid: their share stays in the pool.</li>
            <li>The other 30&nbsp;% goes to the agent templates that are validated (an agent of theirs registered by a fleet host admitted on Hedera) and used, in proportion to the AI decisions their agents paid for in the epoch. Every template today is ours, so no template creator is paid; an outside template comes in through a reviewed pull request and an admitted fleet host image.</li>
          </ul>
        </div>
        <div className="tk-market-col">
          <h3 className="tk-h3">Epoch 1, on Hedera</h3>
          <ul className="tk-lines">
            <li>Recorded on the <code>skills</code> topic on {EPOCH_1.at}: a pool of {EPOCH_1.pool} USDC, every input and every share in one message.</li>
            <li>Its only weighted skill was <code>{EPOCH_1.skill}</code>: verified, one vote rated 5, one paid call. It is ours, so nothing was paid: its share stays in the pool for outside creators.</li>
            <li>The vote it counted was cast by our own test wallet, on a receipt it paid for.</li>
            <li>The trapped skill is flagged: never weighted.</li>
          </ul>
          <p className="tk-links"><Out href={EPOCH_1.href}>The epoch's message</Out><Out href={EPOCH_1_VOTE.href}>The vote it counted</Out></p>
        </div>
        <div className="tk-market-col">
          <h3 className="tk-h3">Not built yet</h3>
          <ul className="tk-lines tk-lines-soon">
            <li>A registry contract for templates. Today the template creators are a public list our admins review, and each epoch records its hash.</li>
            <li>A contract that holds the platform's share and pays by rule. Today our script pays it; every input and output is on Hedera, so anyone can recompute an epoch.</li>
          </ul>
          <p className="tk-links"><Out href={TOKENOMICS_URL}>The tokenomics, rule by rule</Out><a href="/skills">The skill store</a></p>
        </div>
      </div>
    </section>
  );
}
