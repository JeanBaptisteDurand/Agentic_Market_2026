# Les specs de `<nom>`, écrites avant l'événement

> **En une ligne :** ce dossier décrit **en texte** ce que chaque pièce doit faire. Jeudi à 18 h, il est copié dans `docs/specs/` du nouveau dépôt, avec cette note, pour documenter notre travail par spécifications (exigé par ETHGlobal quand on code avec des agents).

- **Écrites le :** mardi 1/12/2026, par Claude, à partir des décisions de JB et du plan v2 (`../../research/agentic-markets-2026-11-28/X3-…`), puis relues par JB et Florent (mis à jour le 2/12 au soir : équipe à 5, panneau des agents, modèles d'agents, standards). Une 1re mise à jour date du 1/12 au soir, après les audits A1 à A5. Ces mises à jour sont faites par Claude ; la liste des changements est en bas.
- **Ce qu'elles sont :** de la **préparation** (ce que la pièce fait, ses règles, ses tests). **Ce qu'elles ne sont pas :** du code, ni des maquettes. Aucune ligne de code du projet n'existe avant le jeudi 3/12 à 18 h (heure de Paris), conformément à la piste Classic d'ETHGlobal. Une spec qui décrit un écran en donne **la liste des éléments**, pas le dessin (CRITIQUE I17).
- **Leur place dans le rendu :** elles sont déclarées, avec leur date, dans `docs/prior-work.md`. La question n° 2 du ticket « SOS » (le ticket d'aide privé du Discord d'ETHGlobal) demande si ce travail écrit avant le début est permis. Les ajouts du 2/12 (dont la spec S7) sont datés et déclarés comme le reste.
- **L'équipe compte 5 personnes** depuis le 2/12 : JB, Florent, [prénom 3], [prénom 4] et [prénom 5]. Chaque spec dit à quel **couloir** elle revient (un couloir : le morceau du produit dont une personne est responsable du début à la fin).
- **Les faits sur Hedera** viennent de `../research/HEDERA-capacites-2026-12-01.md` (recherche du 1/12, sources primaires, citée « recherche »). Ils sont **corrigés et complétés** par les vérifications du 1/12 au soir, `../research/VERIFS-avant-jeudi-2026-12-01.md` (citées « recherche A3 »).
- **Les sources du 2/12**, citées par leur nom court :
  - **R-UI** : `../research/DASHBOARD-agents-dans-Claude-2026-12-02.md` (le panneau des agents ; le brouillon de la spec S7 est son § 5) ;
  - **R-TYPES** : `../research/AGENTS-types-et-services-2026-12-02.md` (les modèles d'agents, et ce que permet le réseau de test) ;
  - **R-ERC** : `../research/ERC-agents-2026-12-02.md` (les standards : ce qu'on prend est au § 3) ;
  - **VERIFS-2** : `../research/VERIFS-2-2026-12-02.md` (les vérifications du 2/12 : relais de secours, Phala, dstack, journaux, liens HashScan, rushes) ;
  - **CRITIQUE** : `../research/CRITIQUE-a-5-2026-12-02.md` (la critique du plan à 5 : bloquants B0 à B6, points importants I1 à I17, mineurs M1 à M9) ;
  - **PLAN** : `../PLAN-A-5-2026-12-02.md` (le plan à cinq : couloirs, calendrier, ordre de coupe ; son § 9 liste les changements du dossier).
  - Les fichiers cités par `../` appartiennent au dossier de préparation : ils ne sont pas tous copiés dans le dépôt public (le PLAN n'y va pas).
- **Les noms :**
  - « spec S1 » à « spec S7 » désignent ces fichiers ;
  - « test S0 » à « test S9 » désignent les tests du jeudi soir (`../SPIKES.md`) ; le test S8 (les mods et le panneau) et le test S9 (les oracles et les places d'échange) sont nouveaux le 2/12 ;
  - « I1 » à « I18 » désignent les règles de sécurité (les invariants) de `../ARCHITECTURE.md` § 4 ;
  - on écrit toujours le mot en entier ;
  - le nom du produit n'est pas encore choisi : on écrit `<nom>`.

| Spec | Pièce | Tranche | Couloir (PLAN § 3.6) |
|---|---|---|---|
| spec S1 (`S1-contrats-hedera.md`) | les contrats de Hedera (EVM) et les fils HCS ; le verdict ERC-8004 ; le coffre générique proposé | 1, 3, 5, 6 | A (`EnclaveRegistry`), C (`AgentVault`), E (`SkillRegistry`, `ReceiptVotes`) |
| spec S2 (`S2-enclaves.md`) | le kit d'enclave, la passerelle d'IA, l'admission, Phala | 1, 2, 7 | A |
| spec S3 (`S3-poste-local.md`) | `npx <nom> init`, le pont, le MCP, les deux portefeuilles, le compteur | 2, 3, 5, 7 | D (C pour les outils `fleet_*`) |
| spec S4 (`S4-site-et-api.md`) | le site, l'indexeur (dont `/api/fleet`), le crédit de démo, les petits services, la découverte | 1 à 6, 9 | B (E pour les petits services et `/.well-known/`) |
| spec S5 (`S5-competences-et-boutique.md`) | le format de compétence, `video-cut`, la compétence piégée, la vérification | 3, 4 | E |
| spec S6 (`S6-flotte.md`) | l'hôte des agents, le coffre, les modèles d'agents (Smart DCA+, la Sentinelle, le vendeur de données, l'ordre à seuil, le feu vert), le journal, la position juridique | 5 | C (E pour le vendeur de données) |
| **spec S7 (`S7-panneau-agents.md`)** | **le panneau des agents dans Claude Code** : le module (le mod, le MCP, les compétences), le volet « *Online agents* », la bande, les notifications, `/<nom>` | **5, 9** | **D** (B pour `/api/fleet`, C pour les outils `fleet_*`) |

**Les règles qui valent pour toutes les specs :**
- réseau de test de Hedera seulement (id de chaîne EVM **296**, COMPUTED, recherche A3 § 2.1) ;
- **deux USDC de test, à ne pas confondre :**
  - celui de **Circle**, jeton HTS `0.0.429274`, 6 décimales : la monnaie de **tous les paiements** ;
  - celui de **SaucerSwap**, jeton `0.0.5449` : **seulement** pour l'échange de l'agent de nuit (spec S6) ;
- **l'USDC de Hedera n'a ni `permit` (ERC-2612) ni EIP-3009** : ces appels renvoient une réponse vide, **sans erreur**. Aucun contrat ne s'y fie (COMPUTED par R-ERC, 2/12 ; spec S1) ;
- tous nos comptes ont une **clé ECDSA (secp256k1)** et une adresse EVM ;
- les lectures et les envois EVM passent par un relais JSON-RPC **réglable**. Hashio, le relais public de Hedera, est gratuit, limité et « *development use only* » (VERIFIED le 1/12, https://docs.hedera.com/operators/json-rpc/index.md). **Le relais de secours** (VERIFIED le 2/12, VERIFS-2 § 1) :
  - **Validation Cloud** : gratuit, sans carte, 50 M d'unités par mois, 120 requêtes par seconde pour toute l'équipe ;
  - puis **QuickNode** : un mois d'essai, sans carte ;
  - en dernier recours, `https://296.rpc.thirdweb.com`, sans clé ;
  - **une adresse avec clé reste côté serveur** : jamais dans git, le site public, le paquet npm ni le module Claude Code (spec S4 § 4) ;
- **chez Phala** (VERIFIED le 2/12, VERIFS-2 § 5) :
  - toujours **`--image dstack-0.6.6`** : Phala propose dstack 0.6.7 depuis le 2/12, et sa CLI prend la plus récente par défaut ;
  - **aucun accès SSH** (règle I14, reformulée le 2/12) : ni ancienne image « dev » (0.5.x), ni conteneur `dev-box` (dstack 0.6). C'est l'empreinte exacte du compose qui arrête le `dev-box` ;
  - `public_logs: false` et `public_sysinfo: false` dans le compose : le réglage est mesuré dans l'empreinte ;
- aucun secret dans git, et **jamais** une clé ni un jeton affiché, copié ou journalisé. **Le mod du panneau ne lit aucune clé et ne signe rien** (règle I15) ;
- **toute dépense de la flotte** lancée depuis le poste passe par une fenêtre de confirmation du MCP, **avec au moins un champ obligatoire** (règle I15). Les paiements de la boutique (`skill_run`) et du pont restent sous les plafonds I11, sans fenêtre ;
- **avant de payer une machine, on vérifie son `payTo`** : une clé admise pour le rôle, égale à l'`agentWallet` de son identité ERC-8004 (règle I16, P1) ;
- **les liens HashScan sont écrits sans `@`** : l'identifiant de transaction avec des tirets (`0.0.x-sss-nnn`) ou l'horodatage de consensus ; `https://hashscan.io/testnet/transaction/<repère>`, `/account/0.0.x`, `/topic/0.0.x`, `/contract/0.0.x`, `/token/0.0.x` (VERIFIED, VERIFS-2 § 6.3) ;
- **les comptes des 5 membres de l'équipe sont « nôtres »** : leurs paiements ne comptent jamais comme des revenus extérieurs. Le créateur extérieur et les testeurs extérieurs ne font pas partie des 5 (spec S4 § 2) ;
- **le droit** (ESTIMATED : ce n'est pas un avis juridique ; spec S6 § 7) : le réseau de test seulement ; l'agent exécute les règles que l'utilisateur a écrites, **il ne recommande rien** ; « *not investment advice* » ; une page `docs/guarantees.md` ;
- **chaque dossier a un propriétaire** (`../ARCHITECTURE.md` § 6 ; PLAN § 3.6) : on ne touche le dossier d'un autre qu'après le lui avoir dit ;
- aucun fichier d'un projet antérieur, pour aucun des 5 ;
- les textes à l'écran et le dépôt public sont en anglais ; les specs sont en français ;
- chaque invariant (`../ARCHITECTURE.md` § 4, **de I1 à I18**) a son test. I17 (le rôle `guardian`) et I18 (le feu vert) ne valent que si leur pièce est construite : I17 est proposé, à valider par JB ; I18 est en P2.

## Ce qui a changé le 2/12 au soir (l'équipe à 5, le panneau des agents, les modèles d'agents, les standards)

Les sources : PLAN § 9, CRITIQUE, VERIFS-2, R-UI, R-TYPES, R-ERC, et les décisions communes du 2/12 au soir.
- **spec S1 :**
  - le verdict ERC-8004 « *tee-attestation* », écrit par `EnclaveRegistry` dans le registre de validation (P1) ; les trois registres d'ERC-8004 et leurs implémentations (des proxys modifiables) ;
  - le piège : l'USDC de Hedera sans `permit` ni EIP-3009 ;
  - ce que le pont lit pour vérifier un `payTo` (I16) ;
  - dstack 0.6.6 forcée ; le `dev-box` arrêté par l'empreinte du compose ;
  - **§ 4.1, le coffre générique, proposé et à valider par JB** : une liste de jetons, les deux routeurs SaucerSwap (V2 et V1), un rôle `guardian` (I17), une demande d'accord (I18, P2), des lectures (`policyOf`, `isStopped`) ; pourquoi `lastRefusal` ne peut pas vivre dans le contrat ; les heures ;
  - les fils HCS : les raisons filtrées (200 caractères au plus), le JSON des règles en 1er message `set-rules` ;
  - le relais de secours : Validation Cloud.
- **spec S2 :** `--image dstack-0.6.6` (0.6.7 disponible depuis le 2/12) ; plus d'image « dev » en 0.6, et le test du `dev-box` ; `public_logs: false` et `public_sysinfo: false` ; Phala : la carte n'est pas obligatoire, mais les VM s'arrêtent à solde nul ; les quotas (8 VM, 16 vCPU) ; la règle I14 reformulée ; la réponse n° 13 du 2e tour ; l'identité ERC-8004 de chaque machine ; `@x402/hedera` 2.33.0.
- **spec S3 :** le format d'OpenCode selon sa version (`providers` et `mcp.servers` sont ceux d'OpenCode **2**, pas de 1.19.6) ; l'installation du module Claude Code par `claude plugin install <nom> --marketplace <org>/<nom>`, à la place de `claude mcp add` ; la vérification du `payTo` (I16) ; les outils `fleet_list`, `fleet_plan`, `fleet_resume`, `fleet_topup`, `fleet_test_sentinel` (P1), `fleet_approve` (P2) ; la règle I15 et le bogue d'OpenCode 2 ; `agents.json` ; le relais de secours (jamais une adresse avec clé dans le paquet npm) ; Node 24.23.0, le SDK MCP 1.32.2.
- **spec S4 :** `/api/fleet`, `/api/agents/:id` et `/api/templates`, avec les noms de champs proposés (le contrat de B vers D) ; la page de l'agent devient le panneau du juge sans Claude Code ; la page « *Agent templates* » ; `/.well-known/` (agent-skills, ucp, agent-registration.json) ; les comptes des 5 membres « nôtres » ; Validation Cloud ; **l'histoire du mot de passe root est retirée**, l'adresse du VPS renvoie au coffre de secrets.
- **spec S5 :** l'index `agent-skills` (et l'écart avec `packageHash`) ; les rushes de réserve (CC BY, liens officiels, crédits) et *Sintel* ; les liens HashScan sans `@` ; l'identité et la découverte de `video-cut` ; le créateur extérieur hors des 5.
- **spec S6 :** Smart DCA, puis **Smart DCA+** (deux oracles, Chainlink et Supra ; le choix entre V1 et V2 ; une taille selon le prix et la volatilité ; P0 de la tranche 5) ; **le piège du pool ≈ 47 fois au-dessus du prix** ; la Sentinelle, le vendeur de données, l'ordre à seuil, le feu vert ; la provenance des modèles ; `recipes/` ; les 7 états ; la confirmation I15 ; l'identité ERC-8004 et la découverte ; la position juridique (MiCA, l'AUP d'Anthropic) ; les phrases interdites.
- **spec S7 (nouvelle) :** le panneau des agents dans Claude Code, d'après R-UI § 5, en liste et sans dessin.
- **`../ARCHITECTURE.md` :** le schéma avec le module et son volet ; la chaîne de confiance (le panneau) ; F1, F2, F4, F7 mis à jour ; **F9, le panneau** ; **F10, la Sentinelle** ; **I14 reformulé, I15 à I18** ; les données (`agents.json`, `/api/fleet`, la fiche ERC-8004, le JSON des règles) ; le dépôt (le module, `recipes/`, `.well-known/`, `docs/ai/journal/`) et les propriétaires de dossiers ; les leçons (`dev-box`, `public_logs`, 0.6.7, la carte de Phala).

## Ce qui avait changé le 1/12 au soir (après les audits A1 à A5)

- **spec S1 :** le coffre à deux jetons (deux allocations, plafonds par jeton, associations, allocation au routeur) ; le statut `flagged` ; l'image admise est celle que le vérificateur a construite (I13) ; les images système « dev » refusées (I14) ; les codes d'erreur vérifiés ; le budget en HBAR revu (1 000 HBAR par compte du portail) ; qui déploie, et avec quelle clé.
- **spec S2 :** `attest()` du SDK dstack 0.6.0 ; dstack 0.6.6 de production ; la preuve de RedPill par `/v1/aci/attestation` et `@phala/aci-verifier` ; `/v1/messages` relayée ; 25 HBAR par machine ; le registre à trois sortes de coûts ; les prix avec une marge ; l'id de chaîne 296 confirmé.
- **spec S3 :** le parcours d'`init` (compte creux complété, robinet de Circle avec le `0.0.x`) ; les plafonds de 0,20 USDC par appel et 1 USDC par jour ; le nouveau format d'OpenCode ; les réglages de Claude Code ; le portefeuille propriétaire séparé ; `fleet_test_vault` ; la confirmation pour une compétence `flagged`.
- **spec S4 :** le classement des revenus (« financés par nous ») ; `attacker` n'accepte que les valeurs marquées ; `demo-runner` détaillé ; le relais de secours.
- **spec S5 :** `trapped-demo` sûre par construction ; `flagged` admise exprès ; l'image construite depuis la source ; `video-cut`, héros du prix « *Most Profitable Agent* » ; une question ouverte sur le solde de la machine.
- **spec S6 :** `topUp` à 0,40 USDC par 24 h ; les deux jetons ; le compte propriétaire ; le chemin exact du refus ; `exactInput` et les adresses EVM ; l'USDC de SaucerSwap obtenu par échange ; l'identité ERC-8004 ; l'ordre de création (le coffre avant la naissance de l'agent).
