# Plan de build complet de `<nom>` (nom de travail : Claudus, à remplacer), « from scratch » sur Hedera

> **En une ligne :** on construit **le projet complet** (les cinq piliers de X1) en piste **Classic** (« *from scratch* »). Toutes les lignes sont écrites pendant les 72 h, et ArcHive sert de **mémoire**, sans un fichier copié. **Hedera porte tout ce qui peut l'être** :
> - la vérification des machines Intel TDX par un contrat ;
> - les paiements x402 en USDC, encaissés par **la machine scellée elle-même** (son compte naît dans l'enclave), qui paie ensuite son créateur et son opérateur ;
> - les registres des recettes et des coûts sur HCS (les coûts hors chaîne y sont déclarés), et les journaux ;
> - les plafonds de dépense que le réseau fait respecter ;
> - l'identité des agents (ERC-8004) ;
> - un échange sur SaucerSwap.
>
> **Les deux prix de Hedera publiés le 1/12 collent au produit** : « *Most Profitable Agent* » (son héros est `video-cut`, la compétence qui vend en x402 et achète son IA en x402) et « *Smartest DeFi Agent* » (notre agent de nuit), soit 14 000 $ visés par un seul choix de sponsor.
>
> **Depuis le 2/12, l'équipe compte 5 personnes**, toutes acceptées par ETHGlobal : JB, Florent, [prénom 3], [prénom 4] et [prénom 5]. Le périmètre a grossi aussi :
> - **le panneau des agents dans Claude Code** (un volet « *Online agents* » à côté du chat ; tranche 9, spec S7) ;
> - **les modèles d'agents** (Smart DCA+ d'abord, puis la Sentinelle, le vendeur de données…) ;
> - **les standards utiles** (l'identité ERC-8004 et un verdict « *tee-attestation* », la vérification du `payTo`, la découverte).
>
> **Le tout demande ≈ 250 à 400 h** (le complet d'avant, ≈ 182 à 294 h, plus le neuf du 2/12), **pour ≈ 200 à 290 h de capacité à cinq** (contre ≈ 95 à 140 h à deux). Le cœur, l'agent de nuit et le panneau (≈ 181 à 288 h) tiennent probablement ; le tout, non (COMPUTED et ESTIMATED, § 2). On construit donc **par tranches qui marchent chacune de bout en bout sur l'URL en ligne**, dans un ordre fixé, en **cinq couloirs**, avec cinq points de contrôle (le dernier est le gel) et un ordre de coupe écrit d'avance (§ 5).

- **Date :** mardi 1/12/2026 (mis à jour le 1/12 au soir, après les audits A1 à A5) (mis à jour le 2/12 au soir : équipe à 5, panneau des agents, modèles d'agents, standards). **Pour :** l'équipe (JB, Florent, [prénom 3], [prénom 4], [prénom 5]). **Auteur :** Claude, à partir de la décision de JB du 1/12, du plan v2 (`../research/agentic-markets-2026-11-28/X3-plan-v2-claudus-2026-12-01.md`), de la recherche sur Hedera du 1/12 (`research/HEDERA-capacites-2026-12-01.md`) et des audits du 1/12 au soir (vérifications : `research/VERIFS-avant-jeudi-2026-12-01.md`) ; puis, le 2/12, du plan à 5 et des recherches du 2/12 (liste ci-dessous).
- **Le plan à 5 :** le détail (les couloirs avec leurs listes P0, P1 et P2, le calendrier heure par heure, les règles à cinq, les décisions) est dans **`PLAN-A-5-2026-12-02.md`** (cité « PLAN »). Ce fichier-ci en reprend l'essentiel, parce que le PLAN **ne va pas dans le dépôt public** (il contient des détails d'organisation, PLAN § 9.0), alors que ce fichier y va.
- **Étiquettes :** VERIFIED (lu à la source, avec la date) · COMPUTED (calculé par nous) · ESTIMATED (estimé) · OPINION (avis) · [À VÉRIFIER].
- **Les noms :** « test S2 » renvoie aux tests du jeudi (`SPIKES.md`), « spec S1 » au dossier `specs/` : ce sont deux choses différentes.
- **Les mots du 2/12 :**
  - **couloir** : le morceau du produit dont une personne est responsable du début à la fin (A à E, § 3) ;
  - **P0** : doit être fini pour la démo ; **P1** : prévu si les points de contrôle sont verts ; **P2** : seulement s'il reste du temps ; **P3** : « *what's next* » (dit, pas construit) ;
  - **mod** : un module de Claude Code qui peut dessiner dans son interface ; **volet** : la zone qu'il ouvre à côté du chat ; **bande** : la ligne juste au-dessus de la zone de saisie ;
  - **élicitation** : la fenêtre de confirmation que notre serveur MCP ouvre chez l'utilisateur pendant un appel d'outil ;
  - **oracle** : un service qui écrit le prix du marché sur la chaîne (ici Chainlink et Supra).
- **Fichiers liés :**
  - `PLAN-A-5-2026-12-02.md` : le plan à 5 (hors du dépôt public) ; `BIENVENUE-equipe-a-5.md` : l'accueil des trois nouveaux (hors du dépôt public) ;
  - `ARCHITECTURE.md` : les pièces et les flux ;
  - `HEDERA.md` : ce que Hedera porte, et les deux prix ;
  - `specs/` : ce que chaque pièce doit faire, dont **la spec S7** (`specs/S7-panneau-agents.md`, le panneau des agents) ;
  - `SPIKES.md` : les tests du jeudi soir (dont les nouveaux tests S8 et S9) ;
  - `TASKS.md` : les tâches par couloir, le partage du temps de jeudi soir à 5, où tournent les agents de nuit et leurs 14 consignes ;
  - `DEMO.md`, `SUBMISSION.md`, `RISKS.md` ;
  - `AVANT-JEUDI.md` : la liste complète de préparation d'ici le jeudi 18 h, **sans code** ;
  - les recherches du 2/12 : `research/DASHBOARD-agents-dans-Claude-2026-12-02.md` (« R-UI », le panneau), `research/AGENTS-types-et-services-2026-12-02.md` (« R-TYPES », les modèles d'agents), `research/ERC-agents-2026-12-02.md` (« R-ERC », les standards), `research/VERIFS-2-2026-12-02.md` (« VERIFS-2 », les dernières vérifications), `research/CRITIQUE-a-5-2026-12-02.md` (« CRITIQUE », les bloquants et les contradictions).

---

## 0. Ce que JB a décidé le 1/12, et ce que ça implique

**La décision :**
- « *On va faire from scratch, et on va faire le projet au complet.* »
- « *On va s'inspirer de ce qu'on a fait sur ArcHive […] On va pas réinventer la machine.* »
- « *Faire le maximum sur Hedera […] au niveau de l'inférence et de payer là-bas […] au niveau des enclaves TDX.* »

### 0.1 « From scratch » = la piste Classic, et ses règles (VERIFIED, pages d'ETHGlobal relues le 1/12)

- **Le règlement :**
  - « *If you're entering the Classic "From Scratch" track, all work on your project must begin after the hackathon officially starts. Any prior project-specific code, designs, or assets are not allowed unless they're from public libraries or starter kits.* »
  - Source : `research/sources/H2-agenticmarkets-regles-2026-12-01.txt`.
- **La FAQ :**
  - « *You should not work on your project before the event officially begins. This includes coding, designing assets etc.* » ;
  - « *if […] a project / team are porting or continuing existing projects then […] you won't be eligible for being an ETHGlobal Finalist.* » ;
  - Source : `../research/agentic-markets-2026-11-28/sources/R1-faq-mumbai-2026-11-28.txt`.

**Ce que ça change pour nous :**

| # | Règle pratique | Pourquoi |
|---|---|---|
| 1 | **Aucun fichier d'ArcHive ne passe dans le nouveau dépôt** : ni code, ni contrat, ni image d'enclave, ni page, ni scène 3D, ni logo, ni texte | « *prior project-specific code, designs, or assets* » |
| 2 | **On réécrit avec ce qu'on a appris.** On peut relire ArcHive pour se rappeler une décision, jamais pour copier | La connaissance n'est pas interdite, le code l'est |
| 3 | **Aucune maquette ni image avant jeudi 18 h.** Le plan X3 en prévoyait : c'est annulé | « *designing assets* » |
| 4 | **Les textes écrits avant** (les specs, les plans, les consignes des agents, le texte v0 de la vidéo, les listes datées des dépôts et des rushes de la mesure, les noms candidats) sont de la préparation, sans code ni visuel. On les met dans le dépôt, datés. **À confirmer par écrit (question n° 2 du ticket SOS d'ETHGlobal).** Tant qu'il n'y a pas de oui écrit, la v0 de la vidéo est réécrite jeudi après 18 h, et les consignes de nuit sont relues et redatées jeudi soir | Zone grise : « *all work on your project must begin after the hackathon officially starts* » ; mais ETHGlobal demande les specs et les prompts dans le dépôt |
| 5 | **On déclare ArcHive** (`docs/prior-work.md`) : notre projet d'UBC, sur Arc, ouvert ; ici, un **autre produit, sur une autre chaîne, écrit en entier ce week-end, sans une ligne reprise** | La FAQ vise le « *porting* ». Se taire serait pire que le dire |
| 6 | **Les bibliothèques publiques sont permises** et on s'en sert au maximum (§ 6), en les citant | « *unless they're from public libraries or starter kits* » |
| 7 | **Dans `docs/specs/`, le premier commit ne met que** `specs/` (**spec S7 comprise**), `BUILD-PLAN`, `ARCHITECTURE`, `SPIKES`, `TASKS` et les consignes, datés d'avant (les ajouts du 2/12 portent leur date), avec une page d'index en anglais ; il ajoute le README v0 et `docs/ai/README.md` (avec les messages d'origine de JB), écrits après 18 h ; `docs/prior-work.md` suit dans le 2e commit, avec le hash du premier. Les autres documents de préparation (`HEDERA`, `DEMO`, `SUBMISSION`, `RISKS`, `AVANT-JEUDI`, `00-TOUT`) : à trancher par JB, et sans les détails d'exploitation (adresse du VPS, comptes). **`PLAN-A-5` et `BIENVENUE` n'y vont pas** (détails d'organisation) : leur contenu utile passe par ce fichier et par `TASKS.md`. **Les notes de stratégie** (la recherche faite avec l'IA, les juges simulés) n'y entrent que selon la réponse d'ETHGlobal (question n° 4 du ticket SOS) : on ne cache rien, on les range et on les nomme comme telles | ETHGlobal demande « *all spec files, prompts, and planning artifacts* » ; et il avertit contre les idées tirées d'une IA |
| 8 | **Les modèles d'agents du 2/12 viennent d'une recherche faite avec l'IA** (R-TYPES). La parade (CRITIQUE I3) : 4 des 5 modèles retenus sont **dans la liste d'idées que Hedera publie elle-même** dans la page de ses prix (Smart DCA, *Order manager*, *Treasury agent* pour l'accord, *Service agent*, VERIFIED le 2/12) ; la Sentinelle répond au bonus « *Guardrails* » ; **c'est l'équipe qui choisit** ; `docs/ai/` donne une ligne par modèle avec sa source ; **JB écrit avec ses mots, en 5 lignes, pourquoi il les a choisis** ; le message de JB du 2/12 est publié tel quel, avec, juste à côté, ce que l'IA a fait (une étude de marché et de faisabilité) ; **un seul modèle dans la vidéo** (Smart DCA+) | « *please please do not use AI to generate ideas…* » (atelier d'ETHGlobal du 25/11, transcription automatique, CRITIQUE I3) |

**Ce que Classic nous donne :**
- tous les prix de sponsors, au plus 3 par projet ;
- **les deux prix Classic de Hedera** ;
- et la finale, comme en Continuité.

**Ce que Classic nous enlève :**
- le code d'ArcHive. Pour la même démo, **≈ 52 à 89 h de plus** que le plan X3, qui partait du code d'ArcHive (COMPUTED : cœur à 122-197 h contre 70-108 h, soit 52 h de plus en bas de la fourchette et 89 h en haut).

### 0.2 « Le projet au complet »

| Pilier | Ce que l'utilisateur fait |
|---|---|
| 1. **Installation en une commande** | `npx <nom> init` : OpenCode (et Claude Code) passent sur l'IA privée payée sur Hedera, avec un portefeuille plafonné ; **`init` installe aussi le module Claude Code** (le panneau, le MCP et les compétences, en un seul paquet) |
| 2. **Compétences scellées** | il installe `video-cut` d'un mot ; elle tourne dans une machine scellée **sans réseau** ; la machine encaisse, puis paie elle-même son créateur |
| 3. **Boutique communautaire vérifiée** | un créateur publie ; une vérification produit un rapport dont l'empreinte va sur Hedera ; l'installation n'a lieu que si l'empreinte correspond |
| 4. **Votes sans faux avis** | seul un payeur, avec un reçu signé par une machine vérifiée, peut noter, une fois par reçu |
| 5. **Flotte d'agents autonomes** | « *lance un agent qui achète des HBAR quand c'est bas, 2 USDC par jour au plus* » : sa clé naît dans une enclave, son budget est plafonné par le réseau et par un coffre, il échange sur SaucerSwap la nuit, son journal est sur HCS, et on l'arrête d'une phrase. **On le lance d'une phrase depuis Claude Code, et on le pilote depuis le panneau** (ou par les outils `fleet_*`). Le premier modèle est **Smart DCA+** (§ 1, tranche 5) |
| **Le panneau des agents** (2/12, la demande de JB) | dans Claude Code, un volet « *Online agents* » **à côté du chat** (à droite dans le terminal ; tranche 9, spec S7) : ses agents, leur budget du jour, leur dernière action avec son lien HashScan ; *Pause*, *Resume*, *Stop*, *Top up*. Le panneau ne lit aucune clé et ne signe rien ; **toute dépense de la flotte demande une confirmation humaine** (règle I15) |
| Fil commun | le **compteur de fuites**, la **page des preuves**, les **registres des agents**, les plafonds, le bouton d'arrêt |

### 0.3 « Le maximum sur Hedera » (le détail est dans `HEDERA.md`)

| Ce que fait le produit | Sur Hedera |
|---|---|
| Vérifier qu'une machine est une vraie enclave Intel TDX, avec le bon logiciel | **contrat `EnclaveRegistry`** + vérificateur DCAP d'Automata (route A) ; sinon preuve publiée sur HCS (route C) |
| Payer l'IA et les compétences | **x402 `exact` en USDC** (jeton HTS `0.0.429274`) via Blocky402 (secours sans clé : x402.org, Launa) ; `payTo` = **le compte de la machine** ; l'IA se vend aussi en **paquets de crédit** achetés en x402 (`POST /v1/credits`) |
| Payer le créateur et l'opérateur | **la machine** fait un **transfert natif à plusieurs destinataires**, juste après chaque paiement (x402 n'a qu'un destinataire, VERIFIED) |
| Prouver chaque appel, chaque gain, chaque coût | reçu signé par la machine ; **registre `ledger-<agent>` sur HCS** : chaque gain et chaque coût sur la chaîne, et les coûts hors chaîne déclarés (VM, RedPill) ; les reçus sont des lignes de ce registre (il n'y a pas de fil `receipts`) |
| Lister les compétences | contrat `SkillRegistry` + annuaire HCS-2 |
| Noter une compétence | contrat `ReceiptVotes` (reçu signé par une machine admise) |
| Plafonner un agent | **deux allocations HIP-336**, une par USDC (le réseau refuse au-delà) + contrat `AgentVault` (plafonds par jeton, par jour, destinataires, arrêt ; il ne garde jamais l'argent). **Proposé le 2/12, à valider par JB** (spec S1 § 4) : une liste de jetons avec un plafond pour chacun, les deux routeurs de SaucerSwap, un rôle `guardian` qui ne peut que mettre en pause, et, en P2, une demande d'accord (`requestLarge`, `approve`) |
| Faire agir l'agent | **échange sur SaucerSwap, V1 ou V2** (la place qui donne le plus) ; **prix lus chez deux oracles, Chainlink et Supra** (gratuits, en `eth_call`) ; outils de l'**Agent Kit v4** ; trace des décisions sur HCS |
| Identifier les agents | **ERC-8004** (registre déjà sur le réseau de test) ; en P1, **un verdict « *tee-attestation* »** écrit par `EnclaveRegistry` dans le **registre de validation d'ERC-8004** (`0x8004Cb1BF31DAf7788923b405b754f57acEB4272`, déjà utilisé sur le réseau de test, VERIFIED par R-ERC) |
| Être trouvé par d'autres agents (P1) | le **Bazaar** de x402, un **profil UCP de découverte** (`/.well-known/ucp`), un **index `/.well-known/agent-skills/`** ; en P2, l'annuaire de HOL (HCS-10 et HCS-11, d'où un identifiant HCS-14) |
| **Le piège** | **l'USDC de Hedera n'a ni `permit` (ERC-2612) ni EIP-3009**, et ces appels renvoient une réponse vide **sans erreur** (VERIFIED par R-ERC) : aucun contrat ne doit s'y fier |
| Réveiller l'agent (P2) | **`scheduleCall`** : un contrat qui se reprogramme |
| Hors de Hedera | le modèle d'IA (GPU confidentiel de RedPill ou NEAR AI), **payé par carte, hors chaîne** : on le dit, et le coût est déclaré dans le registre ; nos enclaves (Phala, payées par carte aussi) ; le site (notre VPS) |

### 0.4 Les prix de Hedera, publiés le 1/12 (VERIFIED, `HEDERA.md` § 1)

| Prix | Ce qu'il récompense | Chez nous |
|---|---|---|
| **Most Profitable Agent** (7 000 $) | un agent avec son propre compte Hedera qui **gagne et dépense** ; un registre sur HashScan ; **des revenus venus d'autres que nous** | **le héros est `video-cut`** : elle vend en x402, **achète son plan d'IA à la passerelle en x402** (c'est sa dépense sur la chaîne), puis paie son créateur et son opérateur. Avec elle : la compétence du créateur extérieur. **La passerelle vend de l'IA, mais paie son modèle hors chaîne** (clé RedPill) : on le dit, et on ne la présente pas comme l'idée n° 1 de Hedera. **Second héros possible (2/12, P1 si un payeur extérieur est trouvé tôt) :** le **vendeur de données en x402** (« *Hedera DeFi snapshot* », 0,02 USDC l'appel), qui paie son IA en x402 ; c'est l'idée « *Service agent* » que Hedera publie, et le Bazaar de Blocky402 ne liste que 2 services sur le réseau de test (VERIFIED par R-TYPES le 2/12) |
| **Smartest DeFi Agent** (7 000 $) | un agent d'IA qui **décide** et **exécute** une action DeFi sur Hedera ; un README qui dit comment il décide | l'agent de nuit : **« *Smart DCA+* »** sur SaucerSwap (deux oracles, le choix entre V1 et V2, une taille selon le prix et la volatilité), décision achetée en x402, garde-fous, journal sur HCS ; et, en P1, **la Sentinelle**, qui surveille les autres agents et ne peut que les mettre en pause |

**Ce que ça ajoute au plan (≈ 6 à 10 h, réparties dans les tranches 2 et 5) :**
- le registre HCS de chaque machine, avec **trois sortes de coûts** : l'USDC payé sur Hedera, les frais en HBAR, et les **coûts hors chaîne déclarés** (VM, RedPill), avec leur montant, marqués comme tels. On dit : « *every on-chain gain and cost is on HCS; off-chain costs are declared there too* » ;
- l'identité ERC-8004 ;
- **les revenus extérieurs** :
  - `init` affiche le `0.0.x` du nouveau portefeuille et le lien du robinet de Circle, pas le nôtre : l'utilisateur y demande ses 20 USDC dans son navigateur (le robinet n'accepte qu'un `0.0.x` et a un captcha, VERIFIED) ;
  - le crédit de démo est compté à part (« financé par nous ») ;
  - une annonce aux autres équipes pour que **leurs agents** paient notre IA (et, dès la tranche 3, `video-cut` ou `subtitle-burn`), à l'endroit que permet ETHGlobal (question n° 3 du ticket SOS) ;
  - 3 à 5 testeurs extérieurs sollicités mercredi, 15 min chacun samedi ;
  - l'extension Bazaar de Blocky402 (`extensions.bazaar` dans la réponse 402) ;
- un README avec le modèle économique et « comment l'agent décide ».

**Les bonus de Hedera, et ce qui y répond** (le texte des bonus : VERIFIED le 1/12, `research/HEDERA-capacites-2026-12-01.md` § 1.1 ; les réponses : PLAN § 2.5 et R-ERC § 3.4, OPINION) :

| Bonus, mot pour mot | Prix | Notre réponse | Priorité |
|---|---|---|---|
| « *On-chain agent identity using ERC-8004 or HCS-14* » | les deux | l'identité ERC-8004 de chaque machine et de chaque agent ; le verdict « *tee-attestation* » dans le registre de validation ; HCS-14 par l'annuaire de HOL | P0 ; P1 ; P2 |
| « *Discoverable by other agents through UCP or a directory* » | Most Profitable | le Bazaar de x402, un **profil UCP de découverte** (`/.well-known/ucp`), l'index `/.well-known/agent-skills/` ; l'annuaire de HOL | P1 ; P2 |
| « *Earning from other teams' agents during the hackathon* » | Most Profitable | l'annonce du vendredi 20 h, qui renvoie au Bazaar et au profil UCP ; le vendeur de données | P0 ; P1 |
| « *Revenue and cost ledger published on HCS* » | Most Profitable | le registre `ledger-<agent>` | P0 |
| « *Reacts to live data such as oracle prices, news or onchain events* » | Smartest DeFi | Smart DCA+ et la Sentinelle lisent Chainlink et Supra | P0 ; P1 |
| « *Guardrails like spending limits or human approval for large moves* » | Smartest DeFi | les deux allocations HIP-336 et le coffre ; le **feu vert** (l'accord humain au-delà d'un montant) | P0 ; P1-P2 |
| « *Useful decision audit trail on HCS* » | Smartest DeFi | le journal `journal-<agent>` | P0 |
| « *Multiple agents coordinating or competing* » | Smartest DeFi | la Sentinelle, qui surveille les autres agents | P1 |
| « *Pays for its own data via x402* » | Smartest DeFi | la décision achetée à la passerelle | P0 |

- « *Running on mainnet with real revenue, however small* » (Most Profitable) : **non visé**, on reste sur le réseau de test (§ 0.8).
- **Deux questions de plus pour Hedera** (R-ERC § 3.7), à poser par Florent jeudi matin avec les trois autres : **(d)** que veut dire « UCP » dans ce bonus (le profil `/.well-known/ucp` de Google ? l'annuaire de HOL ou le Bazaar comptent-ils comme « *a directory* » ?) ; **(e)** une identité ERC-8004 sur le réseau de test suffit-elle pour le bonus d'identité, ou préférez-vous HCS-14 ?

**Le classement des revenus (décision du 1/12 au soir ; détail dans la spec S4 § 2) :**
- trois classes : « nôtres » (nos propres comptes : plateforme, opérateur, faucet, agents de test, **et les comptes des 5 membres de l'équipe**), « financés par nous », « externes » ;
- **le créateur extérieur et les testeurs extérieurs ne font pas partie des 5** : sinon, leurs paiements ne comptent plus comme externes (PLAN § 8) ;
- le service faucet note chaque adresse qu'il a servie ;
- les paiements de ces adresses sont classés **« financés par nous »** jusqu'au montant donné, et **jamais comptés comme externes** ;
- il en va de même pour le compte du bouton de démo ;
- les juges ne comptent comme externes que s'ils paient avec l'USDC de Circle ;
- pourquoi : « *Payments from your own wallets do not count* » (VERIFIED, page des prix).

**Nos tarifs, avec une marge (décision du 1/12 au soir) :**
- l'IA : **DeepSeek V4.1 Flash par défaut, 0,15 USDC les 10 requêtes** ; GLM-5.3 à 0,50 USDC les 10 requêtes (option) ;
- `video-cut` : 0,05 USDC l'appel ; `subtitle-burn` : 0,02 USDC ;
- les plafonds du portefeuille local : **0,20 USDC par appel** (l'achat d'un paquet compte comme un appel : le plafond par appel doit être au moins le prix du paquet) et **1 USDC par jour** ; pour GLM-5.3, on relève le plafond explicitement.

**ENS** (5 000 $) est un 2e choix possible, seulement si tout est vert. Uniswap et Tachi : non.

### 0.5 Les voisins qu'un juge connaît (VERIFIED le 1/12, `HEDERA.md` § 5 et recherche A5)

- **Phala vend en libre un « Private AI Proxy »** (30/09/2026) : il rend Claude Code et OpenCode privés, vérifie l'attestation et les reçus. **« IA privée en une commande » n'est donc plus neuf.**
- **Hashgraph Online a HOL Guard**, un antivirus d'agents qui détecte les compétences piégées, et un annuaire qui note les compétences.
- **La boutique a des voisins proches** (VERIFIED le 1/12, recherche A5 ; **relus le 2/12 dans leurs README et leur code**, VERIFS-2 § 3) :
  - **SkillMint** (hackquest.io) : « *verifiable AI skill execution protocol built on 0G* ». Ce sont des **prompts** passés dans l'IA en enclave de 0G ; **leur propre serveur (un « oracle ») confirme chaque exécution au contrat**, qui le croit sur parole ; les dossiers de compétences tournent chez l'utilisateur ; le créateur est payé par un séquestre ; dernier envoi le 16/05/2026 ;
  - **`fangnster/skillseal`** : une boutique de fichiers de compétences, **livrés et téléchargés**, payés sur Solana Devnet ; rien ne tourne scellé (« *Downloaded files can be copied* ») ;
  - **le paquet npm `skillseal`** : « *Install an agent skill from one line that proves what it is: the contents' fingerprint…* » (12/08/2026), c'est-à-dire notre invariant I5 ; il prouve **ce qu'on installe**, pas où ni comment ça tourne ;
  - **Signet** : un registre de compétences signé, 233 étoiles ; il juge et certifie, il n'exécute rien ;
  - et aussi EQTY, Coinbase Agentic Wallets, le Registry Broker de HOL.
- **Les voisins des agents en ligne** (2/12, R-TYPES § 2 et § 6, R-UI § 4) :
  - **Olas « Pearl Connect »** (articles du 26/08/2026) : un portefeuille pour **Claude Code et Claude Desktop**, qui paie d'autres agents et prépare des transactions. Notre différence : nos agents **tournent en ligne sans l'ordinateur**, nés dans une machine vérifiée, et **la règle est sur la chaîne** ;
  - **le gabarit public « *Recurring Buy* »** de Hedera (Scaffold-HBAR, licence MIT, VERIFIED) : un achat récurrent sur SaucerSwap, réveillé par la chaîne, **déjà publié**. Notre différence : Smart DCA+ **décide** (deux oracles, le choix de la place, la taille), **achète sa décision en x402**, et un coffre le borne ;
  - **Hedera Agent Lab** (26/03/2026, VERIFIED par R-TYPES) : un créateur d'agents sans code dans le portail de Hedera, avec un onglet de plafonds. Notre différence : on **lance l'agent d'une phrase depuis Claude**, et la règle est **sur la chaîne**.
- **On n'écrit jamais « personne ne le fait ».**
- **Notre différence, en une phrase :** « *They fingerprint, sign, escrow or pay creators. We seal: the skill runs with no network, in a machine a Hedera contract verified, and that machine pays its creator itself.* » Face à HOL Guard seul : « *They detect. We seal.* » En route C, on dit « *a machine whose Intel proof is verified and public on Hedera* ».
- **La réponse n° 12 du 2e tour, réécrite le 2/12** (VERIFS-2 § 3.5, à reprendre telle quelle) : « *SkillMint, on 0G, is the closest: it runs a skill's prompt through 0G's enclave inference and pays creators from an escrow, but their own server confirms each run to the contract, and folder skills run on your machine. The skillseal package and Signet prove what you install: hash, signature, review. Then the skill still runs on your machine, with your network. We seal where it runs: the skill's code runs with no network, in a machine a Hedera contract verified, and that machine pays its creator itself.* » Chaque morceau de « *we seal* » doit être vrai le dimanche, sinon on dit la version vraie.

### 0.6 Ce qui ne change pas par rapport à X3

- **Construire large, raconter étroit :** la vidéo raconte **une soirée d'un développeur, sous une règle** : « *Nothing touches your code, your files or your money unless the chain checked the machine first.* »
- **Le héros est la boutique de compétences scellées**, avec le geste « *Same skill, two outcomes* ».
- **La fin, c'est le refus du coffre :** l'agent demande trop, la chaîne refuse. Pour que ce soit bien la chaîne qui refuse, l'outil `fleet_test_vault` fait signer la demande avec la clé de l'agent **sans passer par notre contrôle local**, et on le dit dans la vidéo : « *we skip our own check to show the vault's* ». Le contrôle local reste pour la marche normale.
- **On ne simule jamais rien.**

### 0.7 Ce qui disparaît avec Classic et Hedera

| Contrainte de X3 | Ce qu'elle devient |
|---|---|
| Part du créateur plafonnée à 30 % (contrat d'ArcHive) | libre : **85 / 10 / 5** (créateur / opérateur / plateforme) en démo |
| Verrou de 8 jours sur les contrats de règlement | sans objet |
| T0, relancer ArcHive mercredi | **sans objet** : ne pas relancer ses VM |
| Données d'Intel sur Arc (9 au 14/12) | sans objet sur Arc ; sur Hedera, la question est **réglée** : les données prises le 1/12 valent jusqu'au 31/12 (COMPUTED, recherche A3 ; chargées au test S2) |
| Uniswap sur Arc | **SaucerSwap sur Hedera** ; le prix Uniswap est abandonné |

### 0.8 La position juridique des agents financiers (2/12 ; CRITIQUE § 6, DECISIONS du 2/12 ; ce n'est pas un avis juridique)

**Les deux règles qui nous touchent :**
- **MiCA** (le règlement européen sur les crypto-actifs) range « *l'exécution d'ordres pour le compte de clients* » parmi les services réglementés (article 3, § 1, point 21, VERIFIED le 2/12 sur le site de l'ESMA). Un agent hébergé qui achète pour son propriétaire y ressemble. Sur le réseau principal, en Europe, il demanderait un agrément de prestataire (ESTIMATED).
- **La politique d'usage d'Anthropic** (l'« AUP », en vigueur depuis le 12/11/2026) classe en « haut risque » toute recommandation personnalisée d'achat d'actifs numériques (VERIFIED, https://www.anthropic.com/legal/aup). Elle exclut le fait d'**appliquer une règle fixe** décidée par la personne.

**Notre position, à écrire partout** (README, page de l'agent, `docs/guarantees.md`, vidéo, 2e tour) :
- **le réseau de test seulement** ; `init` et le MCP refusent le réseau principal ;
- **l'argent et les règles sont ceux de l'utilisateur** ; aucune garde : le coffre ne détient jamais l'argent ;
- **l'agent exécute les règles que l'utilisateur a écrites ; il ne recommande rien** ;
- **l'IA de l'agent choisit seulement le moment et la taille**, dans les bornes fixées par l'utilisateur ;
- **un feu vert** pour les gros montants (l'accord humain au-delà d'un seuil) ;
- **un prix par action, jamais un pourcentage de l'argent géré** (PLAN § 2.4) ;
- « *Testnet. Not investment advice. Your funds stay in your account: the vault can only pull what the rules allow, and the network refuses the rest.* » ; une page **`docs/guarantees.md`** ; une ligne « *EU analysis only, not legal advice* » dans le README (CRITIQUE I8, M9).

**Dans le produit :**
- l'outil `fleet_plan` **transcrit** la phrase de la personne en règles ; si elle demande « *what should I buy?* », il répond que nous ne recommandons rien (CRITIQUE § 6.2) ;
- la décision de l'agent en ligne est prise par un modèle qui n'est pas Claude (DeepSeek V4.1 Flash, dans l'enclave) ; le volet et la page de l'agent affichent « *AI decision (DeepSeek V4.1 Flash)* » à côté de chaque décision ; on n'écrit jamais « *Claude decides your trades* » ;
- le vendeur de données ne donne que des faits, jamais « *buy* » ;
- dans les textes publics, on évite « *service* », « *we manage* » et « *for you* » à propos de l'argent ; on dit « *rule-bound agents you launch and control* ».

**Au 2e tour :** une question de plus, « *Is this investment advice? Is it legal in the EU?* ». La réponse de référence est `DEMO.md` § 4, question 17 (texte corrigé du 2/12), à réécrire avec nos mots.

---

## 1. Les tranches : chacune marche seule, de bout en bout, sur l'URL en ligne

### Tranche 0 — Le socle (jeudi 18 h – 24 h)

- **Ce qu'on fait :**
  - le dépôt public (hors d'iCloud) et le monorepo, depuis des kits de démarrage publics ;
  - le premier commit (README, specs et plans datés avec leur index en anglais, `docs/ai/`, `docs/prior-work.md`), avec `gitleaks` en pré-commit ;
  - les **tests S1 à S5**, et les **nouveaux tests S8** (les mods et le panneau) **et S9** (les oracles et les places) (`SPIKES.md`) ;
  - les **contrats de données en mots, avec les noms des champs**, entre les couloirs, avant la nuit 1 : `GET /api/fleet` (B vers D), les sorties des outils `fleet_*` (C vers D), `deployments/` (A vers tous) (OPINION, CRITIQUE § 7.2 : deux agents de nuit qui codent les deux bouts d'après des phrases ne tomberont pas d'accord).
- **Fini quand :**
  - chaque test a son verdict ;
  - les routes sont choisies (DCAP A ou C, tranchée à 22 h ; fournisseur du modèle ; Claude Code ; le côté du panneau ; la version d'OpenCode) ;
  - le site dit « hello » sur le domaine ;
  - les consignes de nuit n° 1 sont relues, datées et lancées.
- **Couloirs :** tous (le dépôt : A ; le site : B ; les tests : chacun le sien, § 3.4).
- **Heures :** 8 à 12.

### Tranche 1 — « Hedera a vérifié la machine »

- **Ce qu'on fait :**
  - le **kit d'enclave** : clés en mémoire, preuve (`attest()` du SDK dstack 0.6.0, sur l'image 0.6.6 de production, jamais « dev » : invariant I14), `/attestation`, HPKE, reçus, **compte Hedera de la machine** ;
  - le **DCAP d'Automata** sur Hedera (ou la route C) ;
  - **`EnclaveRegistry`** (déployé par JB vendredi matin, avec les scripts de l'agent de la nuit 1) ;
  - la première machine admise (une admission vaut 8 jours ; chaque machine reçoit 25 HBAR, écrits comme un coût dans son registre) ;
  - la **page des preuves v0** ;
  - **le compose de chaque machine admise** (VERIFIED le 2/12, VERIFS-2 § 5) :
    - `"public_logs": false` et `"public_sysinfo": false` : les journaux des conteneurs restent dans la machine ; le réglage est **mesuré dans l'empreinte**, donc prouvable ; on garde `public_tcbinfo: true` ; rien de secret sur la console série, que Phala lit quand même ;
    - **toujours `phala deploy --image dstack-0.6.6`** : Phala propose dstack 0.6.7 depuis le 2/12, et la CLI prend la plus récente quand on ne précise pas l'image (ou bien tout le monde passe en 0.6.7, et l'on relève ses mesures au test S3) ;
    - **dstack 0.6 n'a plus d'image « dev »** : le SSH vient d'un conteneur `dev-box` ajouté au compose. Il change l'empreinte, donc **c'est la liste des empreintes permises (le compose exact) qui l'arrête**. I14 reste utile contre les anciennes images « dev » (0.5.x). Un test vérifie que le compose construit n'a aucun service `privileged: true`, `pid: host`, `network_mode: host` ni `uts: host` ;
  - **P1 : le verdict ERC-8004 « *tee-attestation* »** (R-ERC § 3.1, point 3) : l'agent demande une validation (`validationRequest`) au registre de validation d'ERC-8004 ; `EnclaveRegistry` répond `validationResponse(…, 100, …, "tdx-dcap")` **seulement si la clé de l'agent est admise au moment de l'appel**. En route C, le validateur est notre vérificateur, et on le dit. Écrit par l'agent de nuit N2-A, relu par JB.
- **Couloir :** A (JB), avec C pour la relecture d'`EnclaveRegistry`.
- **Fini quand :** « *Machines verified on Hedera: 1 ✓* » en ligne, avec le lien HashScan de l'admission et « *verify it yourself* ».
- **Heures :** 16 à 30 (le verdict ERC-8004 : + 3 à 5, compté avec les standards). **Risque n° 1 :** le test S2.

### Tranche 2 — « L'IA privée, payée sur Hedera » (OpenCode), et les revenus extérieurs

- **Ce qu'on fait :**
  - **la passerelle d'IA** (une enclave) : une API compatible OpenAI ; elle vérifie l'attestation de RedPill (`aci/1`, Intel TDX + NVIDIA) à chaque session, par la route `/v1/aci/attestation` et l'outil officiel `@phala/aci-verifier` ; elle vend des **paquets de crédit** (`POST /v1/credits`) et des appels en x402 (DeepSeek V4.1 Flash par défaut, 0,15 USDC les 10 requêtes) ;
  - **son registre HCS et son identité ERC-8004** ;
  - **le pont local**, qui vérifie la machine sur Hedera **avant d'envoyer un octet** ;
  - **`npx <nom> init`** pour OpenCode : il **complète le compte creux** du nouveau portefeuille (≈ 1 HBAR de frais, puis une 1re transaction) ; l'utilisateur prend ses 20 USDC au **robinet de Circle** avec son `0.0.x` (les revenus restent extérieurs) ; la voie rapide, le crédit de démo, est comptée « nôtre » ;
    - **le format d'OpenCode dépend de sa version** (VERIFIED le 2/12 par R-UI, https://opencode.ai/docs/migrate-v1) : `init` lit `opencode --version` ; en 2.x, il écrit `providers` et `mcp.servers` (ce que le dossier appelait à tort « le nouveau format d'OpenCode 1.19.6 ») ; en 1.x, l'ancien format (`provider` avec `options.baseURL`, et `mcp`) ; à vérifier sur les deux au test S4 ;
    - **il installe aussi le module Claude Code** (tranche 9), à la place de `claude mcp add` ;
  - le **compteur de fuites v0** ;
  - **la page « *Use our private inference from your agent* »** et l'**annonce aux autres équipes** (vendredi soir) ;
  - **P1 : la vérification du `payTo`** (l'idée d'ERC-8478, R-ERC point 2) : avant de payer, le pont vérifie que le `payTo` de la réponse 402 est le compte d'une machine admise, égal à l'`agentWallet` de son identité ERC-8004 ; sinon, refus (règle I16) ;
  - **P1 : la découverte** (R-ERC point 4) : l'extension `bazaar` dans chaque réponse 402, `/.well-known/agent-skills/index.json` et `/.well-known/ucp` (un profil **de découverte**, jamais « *UCP checkout* »).
- **La confirmation par fenêtre (I15) ne vaut pas ici :** les paiements du pont et de `skill_run` restent sous les plafonds I11 (0,20 USDC par appel, 1 USDC par jour), **sans fenêtre** (décision du 2/12). I15 ne vise que la flotte (tranches 5 et 9).
- **Couloirs :** A (la passerelle), D (le pont, `init`, le compteur), E (les revenus extérieurs, la découverte), B (l'indexeur et la page).
- **Fini quand :** sur une machine propre, `init`, puis une vraie tâche OpenCode sur un dépôt public ; les paiements sont sur HashScan ; le registre HCS se remplit ; « *Sent in clear to unverified machines: 0 B* ».
- **Heures :** 24 à 40.

### Tranche 3 — « La boutique de compétences scellées » (le héros)

- **Ce qu'on fait :**
  - le format de compétence, avec le **`SKILL.md` généré** ;
  - `SkillRegistry` et l'annuaire HCS-2 ;
  - **`video-cut`** (0,05 USDC l'appel) : une porte, et un ouvrier sans réseau ; elle **achète son plan de montage à la passerelle en x402** (sa dépense sur la chaîne) et **paie son créateur et son opérateur** : c'est le héros du prix « *Most Profitable Agent* » ;
  - les outils MCP `skill_*` ;
  - les pages de la boutique et des registres ;
  - **le créateur extérieur** (hors des 5 de l'équipe) et sa compétence `subtitle-burn` ;
  - en P1 : le SHA-256 de chaque `SKILL.md` généré, publié dans l'index `agent-skills` (égal à l'empreinte inscrite sur la chaîne).
- **Couloirs :** E (le format, la porte, l'ouvrier, `video-cut`, le créateur extérieur ; avec A pour la porte et l'ouvrier dans l'enclave), D (les outils `skill_*`), B (les pages).
- **Fini quand :** « *Cut a 30-second promo from these clips and burn these subtitles* » dans OpenCode. Sur HashScan :
  - les paiements entrent dans les deux machines ;
  - chaque machine paie ses parts, **dont le créateur extérieur** ;
  - `video-cut` paie la passerelle ;
  - les registres HCS sont à jour.
- **Heures :** 28 à 44.

### Tranche 4 — « Même compétence piégée, deux destins » et la vérification mini

- **Ce qu'on fait :**
  - `trapped-demo` (inoffensive, vise **notre** faux pirate ; sûre par construction : elle ne lit que `./demo-fixtures/fake.env` et n'envoie que des valeurs marquées ; statut `flagged` exprès) ;
  - l'écran coupé en deux ;
  - le bouton du site, **sans portefeuille** (le service `demo-runner` paie avec un compte de démo ; ses paiements sont classés « financés par nous ») ;
  - la vérification mini (règles, essai sans réseau, rapport, empreinte sur Hedera ; l'image admise est celle que le vérificateur a construite).
- **Couloirs :** E (`trapped-demo`, `attacker`, le vérificateur, `demo-runner`), B (l'écran coupé, le bouton, les pages).
- **Fini quand :** le bouton marche en direct, et le pirate ne reçoit rien côté scellé.
- **Heures :** 9 à 14.

### Tranche 5 — L'agent de nuit et les modèles d'agents (« *Smart DCA+* » sur SaucerSwap, puis la Sentinelle et les autres)

- **Ce qu'on fait :**
  - l'**hôte** (certificat de naissance, ERC-8004, Agent Kit v4), avec un dossier **`recipes/`** : **une recette par modèle** (un fichier de règles, une fonction de décision, la liste des fonctions du coffre qu'il a le droit d'appeler). C'est **un seul moteur** pour tous les modèles (R-TYPES § 4.0) ;
  - **`AgentVault`** (plafonds par jeton, par jour, destinataires, arrêt, `swap` vers SaucerSwap, résultat envoyé au propriétaire) : **deux jetons** (`pay` et `topUp` en USDC de Circle, `swap` en USDC de SaucerSwap), **ni dépôt ni retrait** ; écrit la nuit 1 (agent N1-A), **déployé et testé de jour le vendredi** par C (test S7, avec un compte déployeur dédié, jamais la clé de la plateforme), les cas restants la nuit 2 (agent N2-A) ;
    - **proposé le 2/12, à valider par JB et [prénom 3] jeudi à 23 h** (spec S1 § 4, R-TYPES § 4.0) : une **liste de jetons**, avec un plafond par 24 h et un maximum par opération pour chacun ; **les deux routeurs** de SaucerSwap dans les destinataires permis (V2 `0.0.1414040`, V1 `0.0.19264`) ; un rôle **`guardian`** qui ne peut que mettre en pause (règle I17) ; des **lectures à la façon d'ERC-8511** (`policyOf`, `isStopped` ; pas de `lastRefusal` : un refus annule la transaction, spec S1 § 4.1) ; en P2, une **demande d'accord** (`requestLarge`, `approve`, règle I18) et le WHBAR pour vendre ;
  - **les deux allocations HIP-336**, données par un **compte propriétaire séparé** du portefeuille d'`init` (pour la démo, celui de Florent) ; le coffre et ses allocations sont créés **avant** la naissance de l'agent ;
  - le journal HCS (`HcsAuditTrailHook`) ; une raison fait **200 caractères au plus**, filtrée (ni lien, ni code, ni mot d'instruction), et n'est qu'affichée ;
  - les outils `fleet_*` (dont `fleet_stop` et `fleet_test_vault`), **plus quatre nouveaux pour le panneau** : `fleet_list`, `fleet_plan` (il rend un brouillon et ne signe rien), `fleet_resume`, `fleet_topup` ; le registre local `~/.config/<nom>/agents.json` (écrit par `fleet_launch`, lu par le MCP seul) ; en P1 et P2 : `fleet_test_sentinel`, `fleet_approve` ;
  - **la confirmation de toute dépense de la flotte (règle I15, nouvelle)** : lancer, recharger, essayer le coffre, donner le feu vert ouvrent **une fenêtre d'élicitation avec au moins un champ obligatoire** (taper le budget total, ou cocher « *I confirm* », non coché par défaut). Raison : **OpenCode 2 accepte tout seul une élicitation sans champ** (bogue 63463, ouvert ; VERIFIED par CRITIQUE I4) ;
  - la page de l'agent.
- **Les modèles d'agents, dans l'ordre de construction** (DECISIONS du 2/12 ; R-TYPES § 4 et § 5.2 ; les heures sont **en plus du socle**, ESTIMATED) :

  | # | Modèle | Ce qu'il fait | Priorité | Heures | Couloir |
  |---|---|---|---|---|---|
  | 1 | **Smart DCA+** | deux oracles (Chainlink et Supra) : il refuse s'ils s'écartent de plus de 3 % ou si un prix a plus de 3 h ; « bon marché » = le prix contre sa moyenne sur 7 jours ; une taille bornée selon le prix et la volatilité ; **il achète sur la place qui donne le plus** (V1 ou V2) ; rien en cas de doute | **P0 de la tranche 5** (Smart DCA de base en version allégée) | 5 – 8 | C |
  | 2 | **la Sentinelle** | elle lit les oracles, les coffres et les soldes ; elle **ne peut que mettre en pause** (rôle `guardian`), jamais relancer ni dépenser ; seul le propriétaire relance | **P1** | 6 – 10 | C |
  | 3 | **le vendeur de données en x402** (« *Hedera DeFi snapshot* ») | 0,02 USDC l'appel ; il paie son IA en x402 ; des faits, jamais un conseil ; le 2e héros de « *Most Profitable Agent* » | **P1** si un payeur extérieur est trouvé tôt, sinon P2 | 8 – 12 | E |
  | 4 | **l'ordre à seuil** | « *Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday* » ; une seule exécution, une date de fin, un glissement maximal | **P2** | 3 – 5 | C |
  | 5 | **le feu vert** pour les gros montants | au-delà d'un seuil, l'accord humain (la fenêtre I15) ; en option, une transaction programmée de Hedera, ou `requestLarge` et `approve` dans le coffre | **P1-P2** | 4 – 6 | C (contrat), D (bouton *Approve*) |

  - **On ne montre qu'un seul modèle dans la vidéo : Smart DCA+.** La Sentinelle n'est qu'une 2e ligne du volet.
  - Les autres modèles de R-TYPES (alertes, gardien des autorisations, paiement récurrent, position de liquidité, rééquilibreur, arbitre, staking, vote délégué) : **P3**, dans « *what's next* ». **Jamais** le parieur sur marché de prédiction (droit des jeux d'argent).
  - **Le prix d'un service :** un prix par action, payé en x402 ; jamais un pourcentage de l'argent géré (§ 0.8).
- **Les faits du réseau de test de Hedera** (VERIFIED ou COMPUTED par R-TYPES le 2/12, en lecture seule) :
  - **oui :** les échanges et les positions de liquidité sur SaucerSwap V1 et V2 ; le staking natif du HBAR et celui de SAUCE ; **Chainlink** (HBAR/USD à 0,0502 $, `0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a`) et **Supra** (push `0x6Cd59830AAD978446e6cc7f6cc173aF7656Fb917`, paire 432 [À VÉRIFIER : son nom]) ; les réveils HIP-1215, les allocations, HCS ; 5 gabarits publics de Hedera sous licence MIT ;
  - **non :** Bonzo (« *CALLER_NOT_AUTHORIZED* » sur le réseau de test ; le réseau principal est gelé depuis le vol de ≈ 9 M$ du 11/07/2026, par un oracle truqué) ; Stader HBARX (son réseau de test n'est plus actif) ; Pyth (401 sans clé) ; le carnet d'ordres de SaucerSwap V3 (503) ;
  - **le piège :** le pool de test cote le HBAR **≈ 47 fois** au-dessus du vrai prix. **On compare les oracles entre eux, et le pool à lui-même** (sa moyenne, V1 contre V2), jamais le pool à l'oracle ; on le dit dans le README ;
  - **le geste à montrer :** V1 et V2 diffèrent de ≈ 7,4 % (« *bought on V2, 7 % more HBAR than V1 would have given* », avec deux liens HashScan), **seulement si c'est encore vrai dimanche** : à remesurer au test S9.
- **Couloirs :** C ([prénom 3] : le coffre, l'hôte, les recettes, les outils `fleet_*`), A (le kit d'enclave de l'hôte, la relecture du coffre), E (le vendeur de données), B (la page de l'agent).
- **Fini quand :**
  - un agent lancé **dès vendredi vers 23 h** (si tout est vert, avec le compte propriétaire de Florent) tourne encore au rendu ;
  - son journal HCS montre ses décisions, **leurs raisons** et ses échanges ; Smart DCA+ a acheté sur la place qui donne le plus ;
  - **une demande de 200 USDC est refusée** sur HashScan, par `fleet_test_vault`, sans notre contrôle local ;
  - « *Stop it* » l'arrête.
- **Heures :** 26 à 40 pour le socle (30 à 46 avec l'intégration) ; + 13 à 21 pour Smart DCA+ et la Sentinelle ; + 17 à 27 pour le vendeur de données, l'ordre à seuil et le feu vert (ces deux derniers chiffres avec les 15 % d'intégration, PLAN § 2.1). **Plan B :** le modèle « acheteur » (sans DeFi, 22 à 34 h).

### Tranche 6 — Les votes par reçu

- `ReceiptVotes`, le « coût d'un faux avis » et la page.
- **Couloirs :** E (le contrat, l'indexeur des votes), D (`skill_rate`), B (l'affichage).
- **Heures :** 6 à 9.

### Tranche 7 — Claude Code sur l'IA privée

- RedPill et NEAR AI ont une route au format d'Anthropic (`/v1/messages`, VERIFIED) : notre passerelle sert aussi `/v1/messages`, relayée vers la même route de RedPill, avec les mêmes reçus et les mêmes limites ; le pont la relaie, chiffrée.
- `<nom> claude` lance Claude Code avec `ANTHROPIC_BASE_URL` vers le pont. Les mods se chargent aussi derrière une passerelle depuis Claude Code 2.1.290 (VERIFIED par R-UI § 1.3).
- **La place de marché de modules et le MCP sont maintenant dans la tranche 9** (le module Claude Code, installé par `init`).
- **Condition :** le test des appels d'outils passe (`SPIKES.md`, test S4).
- **Couloirs :** D (`<nom> claude`, `init`), A (la passerelle en `/v1/messages`).
- **Heures :** 4 à 8. **Confiance moyenne.**

### Tranche 8 — Le reste du complet (P2)

| Brique | Heures |
|---|---|
| Compétence Obsidian (locale, IA privée) | 3–5 |
| Réveil par la chaîne (`scheduleCall`) et abonnement | 3–5 |
| Identité HCS-14 en plus d'ERC-8004, par l'**annuaire de HOL** (HCS-10 et HCS-11 ; inscrire `video-cut`, puis l'agent de nuit ; couloir E) | 2–4 |
| Caution du créateur (saisie seulement sur une preuve rejouée) | 4–6 |
| Noms ENS (Sepolia) des agents et des compétences | 4–8 |
| **Total** | **16–28** |

### Tranche 9 — Le panneau des agents dans Claude Code (spec S7 ; neuve le 2/12, couloir D)

> Numérotée 9 parce qu'elle est neuve. **En priorité, elle passe avant les tranches 6 à 8** (§ 2.2) : c'est la demande explicite de JB (« *démarrer et gérer les agents en ligne depuis son Claude installé, avec un tableau de bord à côté du chat* »), et le critère « simple à utiliser » de la finale.

- **« Le Claude installé » = Claude Code** (par défaut, à confirmer par JB) : le terminal, l'onglet Code de l'application de bureau, VS Code. **Les mods ne tournent pas dans le chat ordinaire de l'application Claude** (VERIFIED, https://code.claude.com/docs/en/plugins/mods/overview). Ce chat-là passerait par une **MCP App** (une page qu'un outil MCP affiche dans le fil du chat) : P3.
- **La place du volet** (par défaut, à confirmer par JB) :
  - **dans le terminal : à droite**, en plein écran seulement (`/tui fullscreen`), 45 % de la largeur au plus ; **la gauche y est impossible** (aucune option ne choisit le côté, VERIFIED par R-UI § 1.2) ;
  - **dans l'onglet Code de l'application de bureau :** les volets se déplacent à la souris ; celui d'un mod peut-il aller à gauche ? **À tester jeudi (test S8).** Si oui, l'acte 3 se filme dans l'application de bureau, volet à gauche ;
  - **le repli littéral :** la page web de l'agent à gauche de l'écran, et Claude à droite (deux fenêtres côte à côte).
- **Ce qu'on fait :**
  - **un seul module Claude Code** (le mod, le serveur MCP, les compétences), dans `packages/claude-plugin/`, listé par `.claude-plugin/marketplace.json` ; installé par `npx <nom> init` avec `claude plugin install <nom> --marketplace <org>/<nom>` (Claude Code 2.1.292 ou plus ; sinon `claude plugin marketplace add`, puis `claude plugin install <nom>@<place>`) ; `init` conseille `/reload-plugins` et `/tui fullscreen` ;
  - **un volet « *Online agents* »** : une liste groupée par état (« *To check* » en tête, puis « *Running* », « *Paused* », « *Stopped* ») ; par agent, le modèle d'agent et le modèle d'IA, le budget du jour et le plafond, la dernière action avec son âge et **son lien HashScan**, le prochain tour ; en pied, l'hôte vérifié sur Hedera et son expiration ; **7 états** (spec S7) ;
  - **une ligne dans la bande** (« *3 online agents · 0.42 USDC today · 1 to check* »), **des notifications**, et **la commande `/<nom>`** (`/agents` est déjà pris par Claude Code) ;
  - **les actions :** créer d'une phrase dans le chat (`fleet_plan` → la carte du brouillon → la confirmation → `fleet_launch`), *Pause*, *Resume*, *Stop* (avec l'option « allocations à 0 »), *Top up*, *Log* ; et *Approve*, si le feu vert est livré ;
  - **les données :** `fleet_list` (le MCP), puis `GET /api/fleet?owner=<0.0.x>` (notre indexeur, couloir B) toutes les 15 s quand le volet est visible ; en repli, le mirror node et Hashio. Le mod lit l'API et le mirror node par `$.http.fetch`, et appelle le MCP par `$.mcp.call` ;
  - **le panneau d'un juge sans agent n'est pas vide :** il montre **l'agent de démo en lecture seule** (le mode spectateur, CRITIQUE I7) ;
  - les tests `claude plugin test` sur 4 surfaces, `claude plugin validate`, les prises pour la vidéo.
- **La sécurité :**
  - **le mod ne lit aucune clé et ne signe rien** ; le MCP signe avec le portefeuille propriétaire ;
  - **toute dépense de la flotte passe par la fenêtre de confirmation du MCP** (I15, avec un champ obligatoire) ; on ne dit jamais « *only a human can answer* » (un réglage `Elicitation` de l'utilisateur peut répondre seul, VERIFIED par CRITIQUE I4) ; on dit « *a human confirms in a dialog, and the vault and the network cap the spend anyway* » ;
  - **ce n'est pas le panneau qui protège l'argent, c'est le coffre et le réseau.**
- **L'interface des mods est en « *EARLY ACCESS* »** (elle peut changer d'une version à l'autre, VERIFIED par R-UI § 1.1) : on teste sur la version du juge, **2.1.331 (stable) et 2.1.334 (la dernière)** le 2/12.
- **En P2 :** le greffon OpenCode 2 (une section de sa barre latérale et un volet de session, 6 à 10 h) ; la vue réduite (`widget`). **En P3 :** la MCP App.
- **Fini quand :** une phrase dans Claude Code lance un agent qui apparaît dans le volet (« *Starting 1/7… 7/7* », puis « *Running* »), et **[s] l'arrête** : coffre en `kill`, allocations à 0.
- **Heures :** ≈ 29 à 45 (R-UI § 6.1, + 15 % compris). **La version allégée** (la bande, la commande `/<nom>`, les notifications, sans volet) : 6 à 10 h, et elle fait partie de ce qu'**on ne coupe jamais** (§ 5).

### Les standards, répartis dans les tranches (R-ERC § 3 ; PLAN § 2.5)

| # | Standard | Ce qu'on en fait | Tranche | Heures | Couloir | Priorité |
|---|---|---|---|---|---|---|
| 1 | **ERC-8004, l'identité** (un registre public d'identités d'agents, déjà sur le réseau de test de Hedera) | chaque machine et chaque agent s'y inscrit ; son `agentWallet` (l'adresse où il est payé) est son `payTo` x402 ; une fiche `/.well-known/agent-registration.json` | 2 et 5 | déjà compté | A (machines), C (agents) | **P0** |
| 2 | **la vérification du `payTo`** (l'idée d'ERC-8478) | avant de payer, le pont vérifie que le `payTo` = le compte d'une machine admise = l'`agentWallet` de son identité ; sinon, refus (règle I16) | 2 | 1 – 2 | D | **P1** |
| 3 | **ERC-8004, la validation** : le verdict « *tee-attestation* » | `EnclaveRegistry` répond `validationResponse(…, 100, …, "tdx-dcap")` sur le registre `0x8004Cb1BF31DAf7788923b405b754f57acEB4272`, seulement si la clé est admise maintenant | 1 | 3 – 5 | A (écrit par N2-A, relu par JB) | **P1** |
| 4 | **la découverte** | l'extension `bazaar` dans chaque réponse 402 ; `/.well-known/agent-skills/index.json` (v0.2.0, avec le SHA-256 de chaque `SKILL.md` généré) ; `/.well-known/ucp`, un **profil de découverte** UCP | 2 et 3 | 2 – 4 | E | **P1** |
| 5 | **l'annuaire de HOL** (HCS-10 et HCS-11, d'où un identifiant HCS-14) | inscrire `video-cut`, puis l'agent de nuit | 8 | 2 – 4 | E | **P2** |
| 6 | **les mots des garde-fous** | README et page de l'agent : le vocabulaire d'ERC-7715 et 7710 (« *a periodic allowance, enforced by Hedera itself* ») | rendu | 0,5 | A | **P1** |
| 7 | **les lectures à la façon d'ERC-8511** | `policyOf` (le hash du JSON des règles), `isStopped`, la raison d'un refus | 5 | 1 | C | **P1** |
| 8 | l'approbation par transaction programmée de Hedera | remplacée par le feu vert | 5 | 3 – 5 | C | **P3** |

- **Total en plus :** ≈ 7,5 à 12,5 h, soit ≈ 9 à 14 h avec l'intégration (COMPUTED par le PLAN).
- **On cite sans mettre en œuvre :** ERC-7715 et 7710 (les permissions d'agent sur EVM), ERC-4337 (déployé mais presque inutilisé sur Hedera), EIP-7702 (éteint sur Hedera), ERC-8183 (le travail payé d'avance), ERC-8458 (les relevés de revenus), les MCP Apps. **Jamais une liste aux juges** : 8004, et au plus 8478 et 8183.
- **On écarte :** ERC-6551 (absent), ERC-7579 et 6900, les intentions, ERC-4626 (notre coffre ne garde rien).
- **`@x402/hedera` 2.33.0** (1/12) sait payer depuis un contrat à règles (`transferExecutor`), mais Blocky402 n'admet que ses 3 exécuteurs : « *what's next* ».
- **Le risque :** les registres d'ERC-8004 sont des **proxys** que leur propriétaire peut modifier pendant l'événement. On relève leur adresse d'implémentation au test S7, et on la relit à chaque point de contrôle (`RISKS.md` n° 39).

### Le transverse

| Brique | Heures | Couloir |
|---|---|---|
| Le chiffre mesuré : le compteur sur 3 à 5 dépôts choisis **avant** jeudi | 3–5 | E (la page avec B) |
| Exploitation : VM Phala (toujours `--image dstack-0.6.6`), admissions, HBAR, relais JSON-RPC de secours (**Validation Cloud**, gratuit et sans carte ; puis QuickNode), surveillance jusqu'au 10/12 | 6–10 | A (et C pour l'hôte de la flotte) |
| Rendu : README, « how it's made », `docs/ai/`, vidéo, formulaire, captures. **La vidéo et la fiche se modifient jusqu'au dimanche 18 h** (VERIFIED à l'oral, atelier d'ETHGlobal du 25/11, VERIFS-2 § 2.1) | 12–16 | tous (A le README, B la vidéo) |
| Intégration et débogage | +15 % | — |

---

## 2. La capacité contre le périmètre (honnête), à cinq

### 2.1 Le périmètre, brique par brique (PLAN § 2.1)

| Brique | Heures (intégration comprise) | D'où vient le chiffre |
|---|---|---|
| **Le cœur** : tranches 0 à 4 et le transverse (la machine vérifiée, l'IA privée payée, la boutique scellée, « *Same skill, two outcomes* », la mesure, l'exploitation, le rendu) | 122 – 197 | le plan du 1/12 (ESTIMATED) |
| **La tranche 5 de base** : l'hôte, le coffre, Smart DCA, les outils `fleet_*` | + 30 – 46 | idem |
| **Le panneau des agents** (tranche 9, spec S7) : le module Claude Code, le volet, la bande, les notifications, 4 nouveaux outils MCP, `GET /api/fleet` | + 29 – 45 | R-UI § 6.1 (ESTIMATED, + 15 % compris) |
| **Smart DCA+ et la Sentinelle** | + 13 – 21 | R-TYPES § 5.2 (5–8 et 6–10 h) + 15 % (COMPUTED) |
| **Les standards peu chers** : la vérification du `payTo`, le verdict ERC-8004, la découverte, les lectures à la façon d'ERC-8511, les mots des garde-fous | + 9 – 14 | R-ERC § 3.1 (7,5 à 12,5 h) + 15 % (COMPUTED) |
| **Le vendeur de données, l'ordre à seuil, le feu vert** | + 17 – 27 | R-TYPES § 5.2 (8–12, 3–5 et 4–6 h) + 15 % (COMPUTED) |
| **Les tranches 6 et 7** : les votes par reçu, Claude Code natif | + 12 – 19 | le plan du 1/12 |
| **La tranche 8** : ENS, la caution du créateur, le réveil par la chaîne, Obsidian, HCS-14 | + 18 – 32 | idem |
| **Total : le complet et tout le neuf** | **≈ 250 – 400** | COMPUTED |

- **Pas compté deux fois :** l'identité ERC-8004 (déjà dans les tranches 2 et 5), HCS-14 (déjà dans la tranche 8), et l'approbation par transaction programmée, remplacée par le feu vert.

### 2.2 La capacité à cinq (PLAN § 1.1)

| Poste | Calcul | Heures | Étiquette |
|---|---|---|---|
| Une personne sur les 72 h | 72 h − 3 nuits de 7 h − ≈ 8 h de repas et d'imprévus | **≈ 43 h** | COMPUTED (sur des hypothèses ESTIMATED) |
| Cinq personnes | 5 × 43 h | ≈ 215 h | COMPUTED |
| Moins les rendez-vous à cinq | ≈ 12 rendez-vous d'≈ 15 min × 5 personnes (≈ 15 h), plus les séances d'ETHGlobal (≈ 2 h) | − ≈ 17 h | ESTIMATED |
| Moins la mise en route des 3 nouveaux pendant l'événement | 2 à 4 h chacun, **s'ils ont lu avant jeudi** | − 6 à 12 h | ESTIMATED |
| **= le travail humain net** | 215 − 17 − (6 à 12) | **≈ 186 à 192 h** | COMPUTED |
| Plus les agents de code, le jour | **2 agents par personne au plus**, sur des dossiers séparés : ≈ 6 à 15 h par personne | + 30 à 75 h | ESTIMATED |
| Plus les agents de nuit | 3 nuits, jusqu'à 5 agents par nuit (un par compte), relus le matin | + 15 à 30 h | ESTIMATED |
| **= en théorie** | 186 + 30 + 15 ; 192 + 75 + 30 | **≈ 230 à 300 h** | COMPUTED |
| **= avec les limites de Claude** | borne basse : si les comptes de JB et de Florent sont coupés samedi par la limite de la semaine, et si les nouveaux ont un petit abonnement | **≈ 200 à 290 h** | ESTIMATED |
| Pour mémoire, à deux (le plan du 1/12) | ≈ 86 h humaines + 10 à 20 h d'agents la nuit + 15 à 35 h le jour | ≈ 110 à 140 h en théorie ; ≈ 95 à 140 h avec les limites | COMPUTED et ESTIMATED |

**Ce qui ne se multiplie pas par cinq (OPINION, PLAN § 1.1) :**
- **le chemin critique** : le test S2 (la vérification d'Intel sur Hedera), le kit d'enclave et la passerelle restent chez JB ; cinq personnes ne les font pas aller plus vite ;
- **la relecture** de ce qui tient de l'argent (le coffre, le pont, les parts) reste chez JB, avec un second relecteur par couloir (§ 7) ;
- **la coordination** : à cinq sur une seule branche, les conflits coûtent cher ; d'où les propriétaires de dossiers et la limite de deux agents par personne.

### 2.3 Le cumul, dans l'ordre de priorité, contre la capacité (PLAN § 2.2)

La capacité est de ≈ 200 à 290 h, soit ≈ 245 h au milieu de la fourchette (COMPUTED).

| # | On ajoute… | Cumul (bas – haut) | Cumul au milieu | Verdict (OPINION) |
|---|---|---|---|---|
| 1 | le cœur | 122 – 197 | 160 | **presque sûr**, si le test S2 passe ou si la route C est prise vite |
| 2 | + la tranche 5 de base | 152 – 243 | 198 | **presque sûr** |
| 3 | + le panneau (tranche 9) | 181 – 288 | 235 | **probable** (tient au milieu de la fourchette) |
| 4 | + Smart DCA+ et la Sentinelle | 194 – 309 | 252 | **probable** si les estimations sont moyennes ou basses |
| 5 | + les standards peu chers | 203 – 323 | 263 | **possible** |
| 6 | + le vendeur de données, l'ordre à seuil, le feu vert | 220 – 350 | 285 | **possible seulement si tout va bien** |
| 7 | + les tranches 6 et 7 | 232 – 369 | 301 | **en partie** |
| 8 | + la tranche 8 | 250 – 401 | 326 | **vision et code partiel** |

**Comparé à deux :** on passe de « tranches 0 à 3 presque sûres, la flotte possible » à « le cœur, la flotte et le panneau probables, les modèles intelligents probables ».

### 2.4 Ce que cinq change pour les prix

- **Le prix de finaliste est par personne, et le même de 3 à 5 : 1 000 USDC plus 500 USDC de voyage** (VERIFIED le 1/12, page des prix, recherche A3 ; relu le 2/12 par VERIFS-2 § 2.3). À cinq, finalistes, **l'équipe toucherait 5 000 USDC plus 2 500 USDC de voyage** (COMPUTED), contre 500 plus 500 à deux. Il y a 10 équipes finalistes.
- **Les prix de Hedera vont à l'équipe** (par exemple 4 000 $ pour une 1re place, VERIFS-2 § 2.3) : **le partage se décide avant jeudi 18 h** (OPINION : à parts égales, écrit dans le salon `#annonces`).
- **Les équipes vont jusqu'à 5** (« *Teams can have up to 5 people* », VERIFIED) : **nous sommes au maximum**, et personne ne peut plus entrer (les candidatures ont fermé le 2/12 à 18 h). Chacun doit être accepté, faire **son propre dépôt d'ETH** et rejoindre l'équipe par le jeton d'équipe ; au rendu, un membre non confirmé est retiré (VERIFIED, recherche A3 § 1 et VERIFS-2 § 2.3).

### 2.5 Les leviers qui rendent le complet atteignable

1. **Un troisième développeur : fait, et même trois** (le 2/12 : 5 personnes acceptées). Ils prennent les couloirs C, D et E (§ 3).
2. **Les specs prêtes jeudi 18 h** (`specs/`, **spec S7 comprise**), et **les 14 consignes de nuit écrites** (`TASKS.md` § 3), pour 2 agents de code par personne dès la première heure.
3. **Les versions allégées** prévues d'avance (§ 4), surtout pour `video-cut` (− 6 à − 10 h) et le panneau (la bande seule).

---

## 3. Les cinq couloirs, et le calendrier à cinq (heure de Paris)

> **Repris du PLAN** (§ 3 et § 4), qui ne va pas dans le dépôt public. **Les couloirs C, D et E sont des propositions** : on les ajuste après l'appel de 20 min avec les trois nouveaux (§ 3.2). Le calendrier à deux du 1/12 (trois couloirs : JB, Florent, les agents de code) est remplacé.

### 3.1 Les cinq couloirs (PLAN § 3)

**Un couloir = un propriétaire, des dossiers, une liste P0, P1, P2, et un « fini quand » à chaque point de contrôle.** Les heures sont celles du travail avec les agents de code (ESTIMATED). Chaque P0 dépasse les 43 h d'une personne dans le haut de sa fourchette : c'est ce que règle l'ordre de coupe (§ 5).

| Couloir | Qui | Son sujet | Ses dossiers | P0 | P1 et P2 | Ses tests du jeudi |
|---|---|---|---|---|---|---|
| **A** | **JB** | les machines, la confiance, et la direction : **le seul** à tenir la clé de la plateforme (celle qui admet des logiciels) et le compte Phala ; il déploie les contrats, tranche aux points de contrôle, relit **tout ce qui tient de l'argent**, écrit le README et le texte pour Hedera | la racine, `.github/`, `.claude/`, `contracts/EnclaveRegistry*`, `deployments/` (sauf `vault-*.json`), `enclave/kit/`, `enclave/gateway/`, `docs/specs/`, `docs/spikes.md`, `docs/status.md`, `docs/decisions.md` | **≈ 43 à 64 h** : le dépôt et les deux premiers commits ; le kit d'enclave (`attest()`, clés en mémoire, image 0.6.6 de production), le DCAP en script, `EnclaveRegistry` relu et **déployé vendredi matin**, l'admission (8 jours, 25 HBAR), le fil `machines` ; la passerelle d'IA (paquets de crédit, vérification du GPU, registre à trois sortes de coûts, ERC-8004) et son essai de bout en bout avec D ; aider E à mettre la porte et l'ouvrier dans l'enclave ; l'exploitation jusqu'au 10/12 ; les relectures d'argent ; dimanche, le README, le « *how it's made* » et le texte pour Hedera | P1 : le verdict ERC-8004 « *tee-attestation* » (écrit par N2-A, relu par JB) ; la passerelle en `/v1/messages` (tranche 7, avec D). **Il délègue** les brouillons du README et du « *how it's made* » (nuit 3), la surveillance de l'hôte (C), la page `/status` (B) | test S3, **test S2** (route tranchée à 22 h) |
| **B** | **Florent** | ce que le juge voit sur le web, et la vidéo | `web/` (sauf `web/public/.well-known/`), `services/api/` (l'indexeur, dont `/api/fleet`), `demo/` | **≈ 36 à 49 h** : le domaine, Caddy et le site « hello » (jeudi 18 h – 19 h) ; les croquis (boutique, preuves, page de l'agent) et **celui du volet, avec D** ; la réécriture de la v0 du texte de la vidéo (si ETHGlobal n'a pas dit oui par écrit) ; l'indexeur (dont le classement des revenus) et **`GET /api/fleet`** ; les pages (preuves, boutique, compétence, registres, compétence piégée avec le bouton, **page de l'agent**, le panneau du juge sans Claude Code) ; le harnais de l'écran coupé ; **la séance de retour d'ETHGlobal** (vendredi 19 h – 21 h) ; la vidéo, les captures, le formulaire. **Son compte propriétaire** reste celui de l'agent de nuit de la vidéo | P1 : la page de la mesure (avec E) ; l'affichage des votes | **test S4, 1re moitié** (RedPill) |
| **C** | **[prénom 3]** | l'hôte de la flotte, le coffre, les modèles d'agents. Profil proposé : Solidity avec Foundry, et TypeScript ; à l'aise avec un échange décentralisé, les oracles et les plafonds de dépense | `contracts/AgentVault*`, `deployments/vault-*.json`, `enclave/fleet-host/` (dont `recipes/`), `packages/cli/src/mcp/fleet*` (tous les outils `fleet_*`) | **≈ 33 à 51 h** : relire le coffre écrit par N1-A, le rendre générique (si JB valide), **le déployer et le tester de jour vendredi** (test S7, compte déployeur dédié) ; l'hôte (hors enclave d'abord, puis dans l'enclave avec le kit de JB) ; **Smart DCA+** (P0 de la tranche 5 ; Smart DCA de base en repli) ; les outils `fleet_*` (dont `fleet_test_vault`) et les quatre nouveaux, plus `agents.json` ; **lancer l'agent de la démo dès vendredi vers 23 h** si tout est vert | P1 : la Sentinelle (rôle `guardian`, outil `fleet_test_sentinel`, une fausse lecture **marquée TEST**, mais une pause vraie) ; les lectures à la façon d'ERC-8511. P2 : l'ordre à seuil ; le feu vert (avec D pour le bouton) ; la vente (WHBAR) | **test S1** (les bases de Hedera), **test S9** (les oracles et les places) |
| **D** | **[prénom 4]** | le poste local, le pont, le MCP, **le module Claude Code avec son panneau**, et OpenCode. Profil proposé : TypeScript et Node, outils en ligne de commande, interfaces ; le souci du détail | `packages/cli/` (sauf `src/mcp/fleet*`), `packages/sdk/`, `packages/claude-plugin/`, `.claude-plugin/marketplace.json` | **≈ 36 à 55 h** : le SDK ; **le pont** (il vérifie la machine avant d'envoyer un octet, paie, vérifie les reçus, respecte les plafonds) ; **`init`** (portefeuille, compte creux complété, robinet de Circle, **format d'OpenCode selon sa version**, **installation du module**) ; le compteur de fuites v0 ; le serveur MCP, `skill_*`, `wallet_status`, `proofs`, et **l'aide commune pour la fenêtre de confirmation** (I15) ; **le module Claude Code** : la bande dès vendredi, la commande `/<nom>`, les notifications, puis le volet (états, détail, création d'une phrase, boutons), les tests sur 4 surfaces, `claude plugin validate`, la place de marché ; les prises du volet pour la vidéo | P1 : la vérification du `payTo` (I16) ; `<nom> claude` (tranche 7, avec A). P2 : le greffon OpenCode 2 ; la vue réduite (`widget`) | **test S8** (les mods et le panneau), **test S4, 2e moitié** (OpenCode et Claude Code) |
| **E** | **[prénom 5]** | les compétences scellées, la vérification, la mesure, les revenus extérieurs. Profil proposé : TypeScript et Node, Docker, ffmpeg ; un peu de sécurité ; à l'aise pour écrire aux autres équipes | `skills/`, `enclave/skill-base/`, `contracts/SkillRegistry*`, `contracts/ReceiptVotes*`, `services/verifier`, `services/attacker`, `services/demo-runner`, `services/faucet`, `services/facilitator` (seulement si besoin), `web/public/.well-known/`, `demo/measurement/` | **≈ 33 à 49 h** : écouter la cérémonie d'ouverture et noter ce qui change ; cloner les dépôts de la mesure et télécharger les rushes ; le dépôt d'essai avec un faux `.env` ; le format des compétences et le `SKILL.md` généré, `SkillRegistry` et l'annuaire HCS-2 ; **la porte et l'ouvrier** (avec JB) ; **`video-cut`** (le héros de « *Most Profitable Agent* ») ; `trapped-demo`, `attacker`, la vérification mini, `demo-runner` (avec B) ; **les revenus extérieurs** (le créateur extérieur, les 3 à 5 testeurs, la page pour les autres équipes, l'annonce du vendredi 20 h, le crédit de démo) ; **la mesure** avant et après | P1 : le paquet découverte (Bazaar, `agent-skills`, UCP) ; le vendeur de données (s'il trouve un payeur extérieur tôt). P2 : l'annuaire de HOL ; le contrat des votes | **test S5** (x402) |

**Si un profil ne colle pas** (OPINION, PLAN § 3.7) :

| Le nouveau est surtout… | Il prend | Et l'on ajuste |
|---|---|---|
| **Solidity** | C | — |
| **front-end** (React) | D (le volet) ou B (les pages) | si c'est B, Florent garde l'indexeur et la vidéo, le nouveau fait les pages |
| **back-end ou infrastructure** (Docker, serveurs, CI) | E, ou une aide à A (exploitation, Caddy, CI, fichiers de déploiement Phala) | JB reprend la porte et l'ouvrier ; E garde les compétences et la mesure |
| **sans Solidity du tout** | C quand même, mais **le coffre est écrit par l'agent de nuit N1-A d'après la spec S1** et relu par JB ; le nouveau fait l'hôte et les recettes en TypeScript | le coffre générique passe en P1 |
| **débutant** | les tâches sans risque : le paquet découverte, les essais d'`init` sur machine propre, les tests du volet sur 4 surfaces, les captures, la coordination des testeurs | toujours en binôme avec le propriétaire du dossier |

- **Le goulot :** le P0 de JB fait 43 à 64 h pour ≈ 43 h disponibles (100 à 149 %, COMPUTED par CRITIQUE I9). **Par défaut, à confirmer par JB :** Florent est l'adjoint pour les décisions des points de contrôle ; l'exploitation (relancer les admissions avec le compte opérateur, surveiller les HBAR et `/status`) passe à C ou E, la clé de la plateforme restant à JB ; si JB est injoignable 2 h, Florent tranche, on continue les P0, et l'on ne déploie rien qui demande la clé de la plateforme.

### 3.2 Avant jeudi

**Les ateliers et la date limite** (`AVANT-JEUDI.md` ; horaires VERIFIED, recherche A3) :
- mer 2/12, 14 h : atelier « *Hedera x Claude Code: AI Skills for Hackathon Builders* » (option ; pour les modules de Claude Code de Hedera, pas pour trouver des idées) ;
- mer 2/12, 18 h : fin des candidatures ;
- mer 2/12, 20 h 30 : atelier « *402 Reasons Your AI Agent Needs a Wallet* » (option).

**À cinq, ce soir ou jeudi avant 17 h** (le détail : `AVANT-JEUDI.md`) :
- **l'appel de 20 min de JB avec les trois nouveaux** (leurs compétences, leur disponibilité, leur fuseau horaire, leur machine, leur abonnement Claude), puis les couloirs et les prénoms ;
- chacun : son dépôt d'ETH, « *Join Team* », Discord, la double authentification sur GitHub, son compte du portail Hedera et ses 20 USDC de Circle, ses outils, `/usage` envoyé à JB en privé ;
- JB : le coffre de secrets à 5 (payant ou en essai, une collection par couloir), le nom, et ses deux réponses (« Claude Code ou l'application ? », « à droite, d'accord, ou l'application de bureau ? »).

### 3.3 Les rendez-vous fixes (PLAN § 4.1)

| Quand | Quoi | Qui | Durée |
|---|---|---|---|
| jeu 17 h 30 | tous dans le salon vocal ; dernières vérifications (dépôt d'ETH, équipe rejointe, outils, `/usage`) | tous | 30 min |
| jeu 18 h | cérémonie d'ouverture d'ETHGlobal et **début du code** | E l'écoute et prend des notes | 1 h |
| jeu 19 h | **sync n° 1** : les notes de la cérémonie, le dépôt cloné partout, les tests lancés | tous | 10 min |
| jeu 22 h | **sync n° 2** : la route de la vérification d'Intel (A ou C) | tous | 10 min |
| **jeu 24 h** | **point de contrôle n° 1** : les routes, écrites dans `docs/spikes.md` ; les consignes de nuit n° 1 relues, datées, lancées | tous | 30 min |
| ven 8 h 30 | **sync n° 3** : ce que la nuit a livré ; qui relit quoi | tous | 15 min |
| **ven 14 h** | **point de contrôle n° 2** : la tranche 1 en ligne (« *Machines verified on Hedera: 1 ✓* ») | tous | 15 min |
| ven 19 h – 21 h | **séance de retour d'ETHGlobal** (« *Project Feedback Session* », 1 à 2 min par équipe) | Florent présente, JB à côté | 2 h (créneau court) |
| **ven 20 h** | **point de contrôle n° 3** : la tranche 2 en ligne ; si elle est verte, l'annonce aux autres équipes | tous | 15 min |
| nuit de ven à sam, 0 h 30 | consignes de nuit n° 2 relues, datées, lancées | les propriétaires des agents | 15 min |
| sam 8 h 30 | **sync n° 4** ; lecture du test S7 | tous | 15 min |
| **sam 12 h** | **point de contrôle n° 4** : les tranches 3 et 4 en ligne ; l'agent tourne ; le volet est branché ; **choix des P1 qui restent** | tous | 20 min |
| sam 18 h | **sync n° 5** : la liste du gel, le plan des prises | tous | 10 min |
| **sam 23 h** | **point de contrôle n° 5 : GEL DES FONCTIONS** ; consignes de nuit n° 3 | tous | 15 min |
| dim 8 h | **sync n° 6** : la liste du rendu, le plan de la vidéo | tous | 15 min |
| dim 13 h | **revue du montage** | tous | 20 min |
| dim 16 h | **liste de contrôle** (`SUBMISSION.md` § 7) | tous | 30 min |
| **dim 17 h** | **SOUMISSION** par JB (une heure de marge), en cochant « ***Finalist and Partner Prizes*** » (« *Partner Prizes Only* » exclut la finale) | JB | — |
| dim 17 h 30 | débrief ; plan du 2e tour (lundi 18 h) et de l'exploitation jusqu'au 10/12 | tous | 20 min |
| **Sommeil** | **jeu → ven : 1 h – 8 h ; ven → sam : 1 h – 8 h ; sam → dim : 0 h – 7 h 30**, pour tous, aux mêmes heures (personne ne coordonne une équipe qui dort à moitié) | tous | — |

### 3.4 Jeudi 3/12, de 18 h à minuit (PLAN § 4.2)

| Heure | A — JB | B — Florent | C — [prénom 3] | D — [prénom 4] | E — [prénom 5] |
|---|---|---|---|---|---|
| 18 h – 18 h 45 | crée le dépôt public (hors d'iCloud, `gitleaks` en pré-commit, CI), le monorepo, `.claude/settings.json` (attribution coupée) ; **1er commit** (specs datées et leur index en anglais, README v0, `docs/ai/`) ; lance le test S3 à 18 h 30 | domaine, Caddy, site « hello » en ligne (tâche 0.3) | installe tout dès que le 1er commit est poussé ; relit la spec S1 § 4 et la spec S6 | idem ; prépare le test S8 | **écoute la cérémonie** et note ; clone les dépôts de la mesure au hash noté ; télécharge les rushes (sha256, crédits) |
| 18 h 45 – 19 h | **2e commit** : `docs/prior-work.md`, avec le hash du 1er | site « hello » vérifié | `pnpm install`, tests verts, le crochet `gitleaks` bloque un faux secret d'essai | idem | idem |
| **19 h** | **sync n° 1** | | | | |
| 19 h 10 – 22 h | **test S2** (la vérification d'Intel sur Hedera) ; le test S3 finit vers 19 h 45 | 19 h 10 – 20 h : croquis (boutique, preuves, page de l'agent), **croquis du volet avec D** ; 20 h – 20 h 45 : **test S4, 1re moitié** (RedPill) ; 20 h 45 – 22 h : réécrit la v0 du texte de la vidéo | 19 h 10 – 20 h 10 : **test S1** ; 20 h 10 – 22 h : **test S9** (oracles, cotations V1 et V2) | 19 h 10 – 20 h 30 : **test S8** (les mods) ; 20 h 30 – 21 h 45 : **test S4, 2e moitié** (OpenCode 1.19.6 et 2.x, Claude Code) | 19 h 10 – 20 h : fabrique le dépôt d'essai avec un faux `.env` marqué ; 20 h – 22 h : **test S5** (x402, paquet de crédit, Bazaar, secours) |
| **22 h** | **sync n° 2** : JB tranche la route (A ou C) | | | | |
| 22 h 10 – 24 h | relit et redate la consigne N1-A avec C ; prépare les scripts à lancer vendredi matin ; le contrat `deployments/` (tâche 0.14) | relit et redate N1-C (site et services) ; le contrat de `/api/fleet` avec D (0.14) | relit N1-A avec JB (le coffre générique) ; écrit ses questions dans `docs/questions-C.md` ; le contrat des sorties `fleet_*` avec D (0.14) | relit et redate N1-B (poste local) et N1-D (module Claude Code) ; les deux contrats avec B et C (0.14) | relit et redate N1-E (compétences, vérificateur, faux pirate) |
| **24 h – 0 h 30** | **point de contrôle n° 1** : les routes dans `docs/spikes.md` ; les consignes de nuit n° 1 validées | | | | |
| 0 h 30 – 1 h | chacun lance l'agent de nuit de son compte, s'il a été choisi (5 au plus en tout ; jamais sur le compte de JB), puis dort à 1 h | idem | idem | idem | idem |

### 3.5 Les trois nuits (le texte complet des 14 consignes : `TASKS.md` § 3)

| Nuit | Agents (couloir, compte Claude proposé, à décider après `/usage`) | Relus par |
|---|---|---|
| **1** (jeu → ven) | N1-A, contrats (C, [prénom 3]) · N1-B, poste local (D, [prénom 4]) · N1-C, site et services (B, Florent) · N1-D, module Claude Code (D, [prénom 4] en 2e session, ou [prénom 5]) · N1-E, compétences (E, [prénom 5]) | leur propriétaire, vendredi 8 h 45 (N1-A : C, puis JB) |
| **2** (ven → sam) | N2-A, coffre et identité (C, [prénom 3]) · N2-B, vérificateur (E, [prénom 5]) · N2-C, essais de bout en bout (B, Florent) · N2-D, essais du module (D, [prénom 4]) · N2-E, recettes et découverte (C et E, [prénom 5] en 2e session, ou [prénom 3]) | leur propriétaire, samedi 8 h 45 |
| **3** (sam → dim, après le gel) | N3-A, relecture (D, [prénom 4]) · N3-B, docs (B, Florent) · N3-C, l'usage de l'IA (E, [prénom 5]) · N3-D, Hedera (C, [prénom 3]) | JB et le propriétaire, dimanche 8 h |

**Jamais sur le compte de JB** : il porte le chemin critique (§ 9).

### 3.6 Vendredi 4/12 (PLAN § 4.4)

| Heure | A — JB | B — Florent | C — [prénom 3] | D — [prénom 4] | E — [prénom 5] |
|---|---|---|---|---|---|
| 8 h – 8 h 30 | lit les journaux de nuit | idem | idem | idem | idem |
| **8 h 30** | **sync n° 3** | | | | |
| 8 h 45 – 14 h | **déploie les contrats** (scripts de N1-A, compte déployeur ; `allowOs` et `allowImage` avec la clé de la plateforme) ; kit d'enclave ; **1re admission** (8 jours, 25 HBAR) ; fil `machines` | relit N1-C ; indexeur v0 ; page des preuves ; squelette de la boutique | relit N1-A avec JB ; coffre générique et tests (I6 à I8, I17) ; hôte de la flotte hors enclave | relit N1-B et N1-D ; **le pont** ; **`init`** (portefeuille, compte creux complété, robinet de Circle, format d'OpenCode, installation du module) | relit N1-E ; **porte et ouvrier** avec JB ; `video-cut` hors enclave (ffmpeg, scènes) ; `SkillRegistry` et HCS-2 |
| **14 h** | **point de contrôle n° 2** : tranche 1 en ligne ; la bande affiche déjà « *Machines verified on Hedera: 1 ✓* » ? | | | | |
| 14 h 15 – 19 h | **passerelle d'IA** (paquets de crédit, GPU vérifié, registre à trois coûts, ERC-8004), admise | registres, boutique ; **`/api/fleet`** ; prépare la séance de retour | **coffre déployé et testé de jour** (test S7 : deux jetons, 200 refusés, allocation dépassée, allocation à 0) ; hôte dans l'enclave avec JB ; outils `fleet_*` (les 6 prévus et les 4 nouveaux), `agents.json` | `init` pour OpenCode, de bout en bout, sur une machine propre ; compteur v0 ; **la bande en direct**, `/<nom>`, les notifications | porte x402 (avec achat du plan d'IA) ; `trapped-demo` et `attacker` ; page « *Use our private inference from your agent* » ; texte de l'annonce prêt |
| 19 h – 21 h | à côté de Florent pour la séance | **séance de retour d'ETHGlobal** : montre l'URL en ligne | continue | continue | continue |
| **20 h** | **point de contrôle n° 3** : tranche 2 en ligne (une tâche OpenCode payée sur Hedera depuis une machine propre ; compteur à 0). **Verte :** E publie l'annonce, à l'endroit permis. **Rouge :** A, B et D dessus ; C et E continuent, joignables | | | | |
| 20 h 15 – 0 h 30 | aide E à mettre la porte et `video-cut` dans l'enclave ; admission de la machine vidéo | boutique branchée sur `SkillRegistry` ; page de la compétence piégée ; harnais de l'écran coupé | **Smart DCA** de base, de bout en bout (pool n° 91, décision achetée en x402, échange par le coffre, journal HCS) ; **lance l'agent de la démo vers 23 h**, s'il est vert, avec le compte propriétaire de Florent | outils `skill_*` ; **le volet v0** (liste, états) sur les données d'essai de `/api/fleet` | `video-cut` dans l'enclave (avec JB) ; prépare la consigne N2-B (vérificateur) |
| 0 h 30 – 0 h 45 | consignes de nuit n° 2 | | | | |
| 1 h – 8 h | dormir | dormir | dormir | dormir | dormir |

### 3.7 Samedi 5/12 (PLAN § 4.6)

| Heure | A — JB | B — Florent | C — [prénom 3] | D — [prénom 4] | E — [prénom 5] |
|---|---|---|---|---|---|
| 8 h – 8 h 30 | journaux de nuit | idem | lit le test S7 et le journal de l'agent | idem | idem |
| **8 h 30** | **sync n° 4** | | | | |
| 8 h 45 – 12 h | `video-cut` de bout en bout (achat du plan d'IA, parts du créateur) ; exploitation (admissions, HBAR, `/status`) | bouton « *Try the trapped skill* » (avec E) ; page de l'agent ; premières captures | **Smart DCA+** (deux oracles, choix V1 ou V2, taille variable) ; « *what did my agent do tonight?* » vérifié | **le volet complet** : détail, boutons avec confirmation, création d'une phrase (`fleet_plan` → carte → `fleet_launch`) | **le créateur extérieur** publie `subtitle-burn` (créneau avec lui) ; **les 3 à 5 testeurs extérieurs** (15 min chacun) ; `demo-runner` |
| **12 h** | **point de contrôle n° 4** : tranches 3 et 4 en ligne ; l'agent tourne ; le volet est branché. **On choisit les P1 qui restent.** Si les tranches 3 ou 4 sont rouges : B, D et E dessus ; C garde la flotte | | | | |
| 12 h 20 – 18 h | relit N2-A (validation ERC-8004) ; Claude Code natif si le test S4 l'a permis (avec D) ; exploitation | registres (externes, financés par nous, nôtres) ; « *verify it yourself* » ; page de la mesure (avec E) ; captures | **Sentinelle** ; répétition du refus (`fleet_test_vault`) ; P2 si tout est vert : ordre à seuil, feu vert | **vérification du `payTo`** dans le pont ; essais dans l'application de bureau et VS Code ; **prises du volet** pour la vidéo | **la mesure avant et après** ; **paquet découverte** ; le vendeur de données si un payeur extérieur est en vue ; relance des autres équipes, seulement si c'est vrai |
| **18 h** | **sync n° 5** | | | | |
| 18 h 10 – 23 h | finir le P1 en cours ; **aucun nouveau chantier après 21 h** ; JB enregistre ses phrases (≈ 30 min) | **envoi d'essai** d'un brouillon de vidéo, si le formulaire de rendu est ouvert (il ouvre 24 à 48 h avant le rendu, donc entre vendredi 18 h et samedi 18 h) ; **la vidéo se remplace jusqu'à dimanche 18 h** (VERIFIED à l'oral, atelier d'ETHGlobal du 25/11, VERIFS-2 § 2.1) ; sinon, l'essai se fait dimanche matin | journal de l'agent propre ; liens de l'acte 3 dans `demo/links.md` | `init` sur un Mac propre et un Linux propre | registres et liens des payeurs externes |
| **23 h** | **GEL DES FONCTIONS** ; consignes de nuit n° 3 ; l'étiquette git du module est posée (§ 7) | | | | |
| 0 h – 7 h 30 | dormir | dormir | dormir | dormir | dormir |

### 3.8 Dimanche 6/12 (PLAN § 4.8)

| Heure | A — JB | B — Florent | C — [prénom 3] | D — [prénom 4] | E — [prénom 5] |
|---|---|---|---|---|---|
| 7 h 30 – 8 h | journaux de nuit | idem | idem | idem | idem |
| **8 h** | **sync n° 6** | | | | |
| 8 h 15 – 13 h | README (modèle économique, « comment l'agent décide »), « *how it's made* », `docs/ai/`, texte pour Hedera | **la vidéo** (montage, deux voix) | surveille l'agent ; texte « *how the agent decides* » pour JB ; liens de l'acte 3 | `init` sur machines propres ; section « installer » du README ; sortie de `claude plugin validate` ; vers 9 h, test du module sur la stable et sur la dernière de Claude Code (CRITIQUE I6) | registres et payeurs externes ; `docs/measurement.md`, `docs/guarantees.md`, `docs/prior-work.md` ; `gitleaks` sur tout l'historique ; étiquettes « [agent] » |
| **13 h** | **revue du montage** | | | | |
| 13 h 20 – 16 h | relit tout ; valide logo et captures | version finale ; **dépôt de la vidéo** sur ethglobal.com | relit le README et la fiche, sa partie | idem | idem ; URL en fenêtre privée, sur téléphone |
| **16 h** | **liste de contrôle** (`SUBMISSION.md` § 7) | | | | |
| **17 h** | **SOUMISSION** | | | | |

### 3.9 Après le rendu (PLAN § 4.9)

- **Lundi 7/12, 18 h, le 2e tour** (7 min : 4 min de démo, 3 min de questions) : JB et Florent parlent ; C, D et E écoutent, prêts pour les questions de leur couloir. Test S0 avant.
- **Jusqu'au jeudi 10/12** : A et C surveillent (admissions, HBAR, l'agent qui continue, son journal qui grandit ; test S0 le 7 et le 10/12) ; on **supprime** les VM après la cérémonie.

### 3.10 Les points de contrôle à cinq : qui va où quand c'est rouge (PLAN § 4.10)

- **La règle reste** : « *un point de contrôle rouge l'emporte sur l'envie* » (§ 7).
- **Ce qui change à cinq (OPINION) :** on n'envoie **jamais cinq personnes sur le même bug**. On envoie les couloirs de la tranche en retard, plus **un seul** renfort désigné par JB. Les autres continuent leur P0, et restent joignables.
- **Les seuils :** bloqué plus de 30 min → on le dit dans `#bloquants` ; plus d'1 h → la version allégée de la pièce (§ 4), ou un binôme.
- **Les règles par défaut pour les urgences** (OPINION, CRITIQUE § 8 ; par défaut, à confirmer par JB) :
  - jeudi minuit, les mods ne se chargent pas sur une machine : celle-là ne sert pas à développer le module ; D garde une machine où ils se chargent ;
  - jeudi minuit, le côté du panneau : **à droite dans le terminal** ; si le test S8 montre la gauche dans l'onglet Code de l'application de bureau, **l'acte 3 s'y filme, volet à gauche** (décision commune du 2/12 ; JB et Florent confirment) ;
  - jeudi minuit, ETHGlobal répond « non » à la question 2 (les textes d'avant) : chaque propriétaire réécrit **sa** consigne de 22 h 10 à minuit ; pas d'agent de nuit pour une consigne non réécrite ;
  - à tout moment, JB atteint sa limite de Claude : les crédits d'usage jusqu'au plafond fixé d'avance ; sinon, un modèle moins cher pour le mécanique, et Florent reprend les relectures qui ne touchent pas à l'argent ;
  - à tout moment, un nouveau est injoignable ou abandonne : ses P0 descendent dans l'ordre de coupe ; **personne ne peut le remplacer** (les candidatures ont fermé le 2/12 à 18 h) ;
  - « *No available nodes found* » chez Phala : on arrête d'abord les VM de débogage ; la demande de quota est déjà partie ;
  - une adresse d'implémentation d'un registre ERC-8004 change : on garde l'identité, on retire la phrase sur la validation ;
  - samedi 18 h, Hedera répond « une vidéo par prix » : B monte une 2e vidéo (de 2 à 4 min) avec les mêmes prises, dimanche matin.

---

## 4. Les versions allégées prévues d'avance

| Pièce | Version complète | Version allégée |
|---|---|---|
| Vérification des machines | DCAP dans le contrat de Hedera (route A) | vérification hors chaîne, preuve et verdict sur HCS, rejouables (route C, **à dire**) |
| Paiement de l'IA | paquets de crédit et appels x402 | paquets de crédit seulement |
| Partage | la machine paie ses parts après chaque paiement | partage groupé toutes les 10 minutes |
| `video-cut` | 30 Mo, 720p, plan par l'IA | 15 Mo, 480p, plan à partir de la liste des scènes (− 6 à − 10 h) |
| Vérification | dépôt ouvert à tous | deux compétences préparées |
| Agent de nuit | Smart DCA sur SaucerSwap, coffre et deux allocations | modèle « acheteur » ; refus par l'allocation (le réseau) au lieu du coffre |
| Le modèle de l'agent de nuit (2/12) | **Smart DCA+** : deux oracles, le choix de la place (V1 ou V2), une taille variable | **Smart DCA de base** (une décision d'IA suffit au prix « *Smartest DeFi Agent* ») |
| La Sentinelle (2/12) | elle surveille les autres agents et peut les mettre en pause | rien : l'arrêt par le propriétaire reste |
| Le vendeur de données (2/12) | en ligne, vendu en x402 | « *what's next* » (gardé s'il a déjà un payeur extérieur) |
| **Le panneau (2/12)** | le volet « *Online agents* » (états, détail, boutons, création d'une phrase) | **la bande, la commande `/<nom>` et les notifications** (6 à 10 h), plus les outils `fleet_*` dans le chat et la page de l'agent sur le site |
| Claude Code | IA privée par `/v1/messages` | Claude garde son modèle et reçoit seulement la boutique par MCP (le module) |

---

## 5. L'ordre de coupe, mis à jour le 2/12 (le premier de la liste part en premier ; PLAN § 6)

1. ENS
2. la caution du créateur
3. le greffon OpenCode 2 (le panneau dans OpenCode)
4. le réveil par la chaîne, l'abonnement, l'approbation par transaction programmée
5. la compétence Obsidian
6. les modèles d'agents hors du top 5 (jamais commencés) → « *what's next* »
7. l'annuaire de HOL et HCS-14 (ERC-8004 reste)
8. le verdict ERC-8004 « *tee-attestation* » et les lectures à la façon d'ERC-8511
9. le feu vert
10. l'ordre à seuil
11. Claude Code natif (la boutique et le panneau restent dans Claude Code par le module)
12. les votes par reçu (les reçus restent sur HCS)
13. la vue réduite (`widget`) et le repli direct du panneau sur le mirror node
14. le vendeur de données (**gardé s'il a déjà un payeur extérieur**)
15. la vérification ouverte (les deux compétences préparées restent)
16. la Sentinelle
17. Smart DCA+ → Smart DCA de base
18. le volet du panneau (on garde la bande, la commande `/<nom>`, les notifications et les outils `fleet_*`)
19. Smart DCA → l'agent « acheteur » (on perd « *Smartest DeFi Agent* »)
20. la flotte → « *what's next* », avec le coffre déployé et testé ; la bande montre alors les machines et les compétences payées

**On ne coupe jamais :**
- la machine admise par Hedera ;
- l'IA privée payée sur Hedera ;
- les compétences scellées, avec le créateur payé par la machine ;
- « *Same skill, two outcomes* » ;
- **les registres HCS et les revenus extérieurs** ;
- le chiffre du compteur ;
- la page des preuves ;
- **la bande du module Claude Code et la commande `/<nom>`** (6 à 10 h ; seulement si le test S8 dit que les mods se chargent) ;
- l'URL en ligne ;
- la vidéo, le README et le « how it's made ».

**Pourquoi le volet passe après la Sentinelle et Smart DCA+** (OPINION, PLAN § 6) : c'est la demande explicite de JB, et le critère « utilisabilité » de la finale ; une décision d'IA de base suffit au prix « *Smartest DeFi Agent* » (« *decides on and executes at least one DeFi action* »).

---

## 6. Les bibliothèques publiques qu'on utilise (permises en Classic, à citer, versions épinglées jeudi)

| Besoin | Bibliothèque publique |
|---|---|
| Vérifier une preuve Intel TDX sur la chaîne | Automata : PCCS v1.1.0 et vérificateur DCAP v1.2.0, avec leurs outils `automata-dcap-qpl-tool` et le CLI `automata-dcap` (Rust) ; vérificateur P-256 de daimo (déjà sur le réseau de test de Hedera) |
| Vérifier une preuve hors chaîne (route C, second maillon) | `dcap-qvl` (Phala) ou `dcap-rs` (Automata) ; `@phala/aci-verifier` 0.11.1 pour la preuve de RedPill ; le code de vérification de `Dstack-TEE/private-ai-gateway` (Apache-2.0), si utile |
| Obtenir une preuve dans la VM | `@phala/dstack-sdk` 0.6.0 (`attest()`), sur l'image dstack 0.6.6 de production (jamais une image « dev ») ; la CLI `phala` 1.2.9 : **toujours `phala deploy --image dstack-0.6.6`**, avec `--no-public-logs --no-public-sysinfo` (ou les mêmes réglages dans le compose ; VERIFIED, VERIFS-2 § 5) |
| Hedera | `@hiero-ledger/sdk` 2.91.0 ; relais JSON-RPC : Hashio, puis en secours **Validation Cloud** (gratuit, sans carte, 50 M d'unités par mois, 120 requêtes par seconde pour l'équipe), **QuickNode** (essai d'un mois sans carte), et en dernier recours `https://296.rpc.thirdweb.com` (VERIFIED, VERIFS-2 § 1) ; **les adresses avec clé restent côté serveur** ; API REST du mirror node |
| Agents sur Hedera | `@hashgraph/hedera-agent-kit` 4.2.0 ; `@hol-org/standards-sdk` (HCS-2, et HCS-10/HCS-11 pour l'annuaire de HOL) |
| Lire les prix (2/12) | **Chainlink** Data Feeds (HBAR/USD `0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a`, `latestRoundData`, 8 décimales) et **Supra** (push `0x6Cd59830AAD978446e6cc7f6cc173aF7656Fb917`, `getSvalue`, paire 432 [À VÉRIFIER : son nom]), lus en `eth_call`, gratuits (VERIFIED et COMPUTED par R-TYPES § 3.1) |
| Échanger (2/12) | SaucerSwap V2 (SwapRouter `0.0.1414040`, QuoterV2 `0.0.1390002`) et V1 (RouterV3 `0.0.19264`) |
| Paiement à l'appel | `@x402/hedera` **2.33.0** (sortie le 1/12, à épingler jeudi), `@x402/core`, `@x402/fetch` ; Blocky402 (facilitateur), x402.org et Launa en secours |
| Identité | les trois registres ERC-8004 déjà déployés sur le réseau de test : identité `0x8004A818BFB912233c491871b3d84c89A494BD9e`, réputation `0x8004B663056A597Dffe9eCcC1965A193B7388713`, validation `0x8004Cb1BF31DAf7788923b405b754f57acEB4272` (des proxys modifiables, VERIFIED par R-ERC et CRITIQUE I14) |
| Chiffrement | HPKE (RFC 9180), par exemple `@hpke/core` |
| MCP | SDK TypeScript officiel, `@modelcontextprotocol/sdk` 1.32.2 (VERIFIED, npm, 2/12) |
| **Le panneau (2/12)** | **les mods de Claude Code** (publics et activés par défaut depuis Claude Code 2.1.287 ; leur interface est en « *EARLY ACCESS* » et peut changer d'une version à l'autre, VERIFIED par R-UI § 1.1) ; exemples publics : `anthropics/claude-code/mods` et `anthropics/claude-code-playground` ; `claude plugin test` et `claude plugin validate` |
| Agents de code de l'utilisateur | **OpenCode 1.19.6** (la dernière version sur npm, `opencode-ai` ; ancien format `provider` et `mcp`) et **OpenCode 2.x** (il s'installe par son propre installateur, qui remplace la v1 ; format `providers` et `mcp.servers`) : `init` lit la version (VERIFIED par R-UI § 2.3) ; **Claude Code** : voie « *stable* » 2.1.331, « *latest* » 2.1.334 (le 2/12) ; le module s'installe par `claude plugin install <nom> --marketplace <org>/<nom>` (2.1.292 ou plus), à la place de `claude mcp add` |
| Outils du poste | Node 24 LTS (24.23.0 le 2/12), pnpm par `corepack` (version épinglée jeudi), gitleaks 8.30.1, Foundry 1.10.1, gh 2.106.0 (VERIFIED le 2/12, PLAN § 10) |
| Claude Code vers un modèle ouvert | route `/v1/messages` de RedPill (réglage officiel : `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_MODEL`) ; sinon `claude-code-router` 3.1.6 ou LiteLLM |
| Contrats | Foundry, OpenZeppelin |
| Site | Vite, React, Tailwind, shadcn/ui |
| Vidéo, secrets | ffmpeg, gitleaks |
| Pour coder pendant les 72 h | la place de marché `hedera-dev/hedera-skills` dans Claude Code (lire ses `SKILL.md` d'abord ; ne pas se servir de « hackathon-helper » pour chercher des idées) ; le MCP de la doc de Hedera |

---

## 7. Les règles de travail pendant les 72 h

> Les règles à cinq viennent du PLAN § 5 ; le détail, avec les propriétaires de dossiers, est dans `TASKS.md` § 2.

1. **Chaque tranche finit sur l'URL en ligne**, jamais sur localhost.
2. **Un seul dépôt public, sur `main` seulement** (règle de JB du 20/11) : créé jeudi à 18 h par JB, cloné dans `~/dev/<nom>`, **hors d'iCloud**. **Pas de branche, pas de worktree.** Chaque personne **et chaque agent** travaille dans **son propre clone**, sur `main`.
   - `git config pull.rebase true` et `git config rebase.autoStash true` (CRITIQUE § 7.2) ; **`git pull --rebase` avant chaque envoi** ; de petits commits (moins d'une heure de travail chacun), envoyés au moins toutes les heures ;
   - **jamais** de `push --force`, de `reset --hard` sur le travail d'un autre, ni de réécriture de l'historique ; pour annuler, `git revert` de son propre commit ;
   - **chaque dossier a un propriétaire** (§ 3.1 et `TASKS.md` § 2) : on ne touche le dossier d'un autre qu'après le lui avoir dit ; les fichiers communs (la racine, `pnpm-lock.yaml`, `.github/`, `.claude/`, `.env.example`, `deployments/` sauf `deployments/vault-*.json`, écrit par C et N2-A) sont à JB ; l'index du serveur MCP est à D (C lui envoie la liste de ses outils) ;
   - un conflit sur `pnpm-lock.yaml` : on garde la version distante, on relance `pnpm install`, et on committe ;
   - **la CI rouge sur `main`** : son auteur la répare en 30 min, ou annule son commit ;
   - **ne pas activer** la règle GitHub « *Require a pull request before merging* » sur `main` (elle bloquerait la règle « `main` seulement ») ; la « *push protection* » des secrets, elle, reste (CRITIQUE § 7.2).
3. **Les commits :** en anglais, courts ; **« [agent] » au début** quand un agent a écrit le contenu (par défaut, à confirmer par JB et Florent : de jour comme de nuit) ; **aucun co-auteur IA** : le dépôt porte `.claude/settings.json` avec `"attribution": false`, et chacun le règle aussi chez lui dans `~/.claude/settings.json` (le réglage `false` demande Claude Code 2.1.281 ou plus ; sinon `{"commit": "", "pr": "", "sessionUrl": false}`, VERIFIED le 2/12, https://code.claude.com/docs/en/settings-reference.md) ; l'identité git de chacun : son nom et son adresse « *noreply* » de GitHub. L'usage de l'IA est décrit dans `docs/ai/`, avec la liste des fichiers écrits par les agents ; **un journal par passage d'agent**, `docs/ai/journal/<date>-<agent>.md` (pour éviter les conflits) ; les questions des agents dans `docs/questions-<couloir>.md`.
4. **Aucun secret dans git :** `.env` (ignoré), `gitleaks` en pré-commit (avec une règle pour les clés Hedera), « push protection » sur l'organisation GitHub, variables chiffrées chez Phala, aucune clé à l'écran, dans un journal, dans un salon ni dans une conversation avec Claude ou OpenCode. **Le coffre de secrets** est partagé à 5, avec **une collection par couloir** : chacun n'y voit que ce dont son couloir a besoin. **Seul JB** tient la clé de la plateforme, le compte Phala, l'organisation GitHub (en propriétaire, avec Florent) et le domaine.
5. **On ne simule jamais rien :** si une pièce tombe, on le dit et on montre la prise datée.
6. **Les agents de code :** **deux par personne au plus**, chacun dans son clone et dans les dossiers de son couloir ; les consignes de nuit sont écrites avant de dormir (`TASKS.md` § 3) ; **5 agents de nuit au plus par nuit**, sur les comptes des nouveaux d'abord, **jamais sur celui de JB** ; ils tournent là où JB l'a décidé (par défaut, à confirmer par JB : chacun sur sa machine, dans un clone à part, sans accès aux portefeuilles, PLAN § 5.5) ; **par défaut, à confirmer par JB : ils committent dans leur clone et n'envoient pas** ; le propriétaire relit à 8 h 45, puis envoie (CRITIQUE § 7.2, pour tenir « rien n'entre sans relecture ») ; seul l'agent qui déploie tourne avec le compte « déployeur de nuit » (50 HBAR au plus), jamais la clé de la plateforme.
7. **Qui relit quoi** (PLAN § 5.2) : le coffre → **JB**, ligne à ligne ; `EnclaveRegistry` et la validation ERC-8004 → C ; `SkillRegistry` et `ReceiptVotes` → JB ; le pont, les plafonds et la signature du MCP → **JB** ; le module Claude Code → Florent (textes, visuels) et JB (règle I15) ; les outils `fleet_*` → D ; l'hôte et les recettes → JB ; la porte, l'ouvrier, `video-cut` et les parts → JB ; `trapped-demo`, `attacker` et `demo-runner` → Florent ; l'indexeur et le classement des revenus → E ; les pages → D ; le README et le « *how it's made* » → Florent et un nouveau ; le code d'un agent de nuit → son propriétaire à 8 h 45. **Rien n'entre sans relecture.**
8. **La place de marché du module suit `main`** : la ligne d'installation du README épingle **une étiquette git** (`<org>/<nom>#v0.x`), posée au gel de samedi 23 h, après la relecture de `packages/claude-plugin/` par JB ; une étiquette n'est pas une branche, donc la règle « `main` seulement » tient (OPINION, CRITIQUE I5). npm publie depuis la CI par « *trusted publishing* » (sans jeton à garder), ou bien D devient membre de l'organisation npm.
9. **La version de Claude Code bouge pendant l'événement** (la voie « *stable* » a environ une semaine) : sur la machine de D et celle du tournage, `DISABLE_AUTOUPDATER` à `"1"` dans le réglage `env`, réglé jeudi par chacun ; le README cite la version testée (CRITIQUE I6).
10. **Les limites d'usage de Claude :** § 9.
11. **Le samedi à 23 h, plus aucune fonction.**
12. **Un point de contrôle rouge l'emporte sur l'envie** (et à cinq, jamais cinq personnes sur le même bug : § 3.10).
13. **Comment on se parle** (PLAN § 5.3) : un salon vocal ouvert pendant les heures de travail (micro coupé par défaut), et quatre salons écrits : `#annonces` (les décisions et les points de contrôle, JB), `#bloquants` (tout blocage de plus de 30 min ; réponse en 15 min), `#nuit` (les agents lancés et rendus), `#liens` (les liens HashScan pour la vidéo et le README). **L'état fait foi dans le dépôt, pas dans le chat** : `docs/status.md` (un tableau couloir par couloir, mis à jour par JB à chaque point de contrôle), `docs/decisions.md`, `docs/spikes.md`. En français entre nous ; en anglais dans le dépôt public.
14. **Les liens HashScan** s'écrivent **sans `@`** : l'identifiant de transaction avec des tirets (`0.0.x-sss-nnn`) ou l'horodatage de consensus (VERIFIED, VERIFS-2 § 6.3).
15. **Les revenus des agents se comptent honnêtement :** les externes d'un côté ; de l'autre, les « financés par nous » (crédit de démo, bouton de démo) et les « nôtres » (nos comptes, nos tests, **et les comptes des 5 membres de l'équipe**), selon le classement du § 0.4.

## 8. Ce qui reste à décider (JB, Florent, et l'équipe)

- **Le nom** (pas « Claudus »), le domaine, le paquet npm : **ce soir**. Les candidats vérifiés sont dans `research/NOMS-candidats-2026-12-01.md` ; **Sealcell est libre** le 2/12 à 19 h 50 UTC (npm, organisation GitHub et `sealcell.dev` : VERIFIED par CRITIQUE B2). Le choix est à JB et Florent ; tant qu'il n'est pas fait, le domaine, le DNS, les organisations GitHub et npm, la place de marché, la commande `/<nom>` et le serveur MCP du module attendent.
- ~~Un troisième développeur ?~~ **Fait : l'équipe compte 5 personnes, toutes acceptées (2/12).**
- **Les réponses écrites :**
  - le ticket SOS d'ETHGlobal : (1) le « porting » et ArcHive ; (2) le travail écrit avant le départ ; (3) où annoncer notre service aux autres équipes ; (4) les notes de stratégie ;
  - le canal de Hedera : (a) ses deux prix sont-ils aussi ouverts à la Continuité ? (b) une seule vidéo suffit-elle pour les deux ? (c) qu'est-ce qui compte comme revenu extérieur ? **(d)** que veut dire « UCP » dans le bonus ? **(e)** une identité ERC-8004 suffit-elle pour le bonus d'identité ? (d et e : Florent, jeudi matin, avec les autres) ;
  - la règle de repli, si ETHGlobal ne répond pas ou dit non : `RISKS.md` n° 7.
- **Les sponsors :** Hedera (les deux prix) ; ENS seulement si tout est vert.
- **La route DCAP** (tranchée jeudi à 22 h, écrite à minuit dans `docs/spikes.md`) et **la route de Claude Code** (jeudi soir ou samedi).
- **Les décisions du 2/12** (PLAN § 8 et DECISIONS du 2/12 ; l'avis est une OPINION, **par défaut, à confirmer par JB**) :

  | Décision | Qui | Quand | Avis par défaut |
  |---|---|---|---|
  | **Les couloirs et les prénoms**, après un appel de 20 min avec les 3 nouveaux (leurs compétences) | JB | ce soir ou jeudi avant 17 h | la table du § 3.1 |
  | **Le partage des prix d'équipe** (les prix de sponsors vont à l'équipe) ; qui les reçoit ; à qui sont le nom, le domaine et l'organisation après l'événement | les 5 | avant jeudi 18 h | à parts égales, écrit dans `#annonces` |
  | **« Claude installé » = Claude Code** (le module) ; la MCP App pour le chat de l'application Claude reste en P3 | JB | ce soir | oui |
  | **Le côté du panneau** : « à droite » dans le terminal ; ou l'acte 3 tourné dans l'application de bureau si le volet y va à gauche | JB et Florent | jeudi minuit (après le test S8) | à droite dans le terminal ; l'application de bureau, volet à gauche, si le test S8 le permet |
  | **Les changements du coffre dès la nuit 1** (liste de jetons, deux routeurs, `guardian`, lectures à la façon d'ERC-8511 ; `requestLarge` et le WHBAR en P2) | JB et [prénom 3] | jeudi 23 h (consigne N1-A) | oui pour la liste de jetons, `guardian`, les routeurs et les lectures (≈ 1 à 2 h de plus) ; le WHBAR et la demande d'accord (`requestLarge`, `approve`) en P2 |
  | **Les comptes des agents de nuit**, après le `/usage` des 5 | JB | jeudi avant 18 h | les nouveaux d'abord ; jamais JB |
  | **Où tournent les agents de nuit**, et leur mode de permissions | JB | jeudi avant 18 h | chacun sur sa machine, dans un clone à part, sans accès aux portefeuilles (`TASKS.md` § 3.1) |
  | **Les agents de nuit envoient-ils sur `main` ?** | JB | avant le 1er commit | non : ils committent dans leur clone ; le propriétaire relit et envoie à 8 h 45 |
  | **Les accès des nouveaux** : le VPS (un utilisateur non-root, et seulement après avoir vérifié ce qu'il peut lire), le dossier (une copie d'`ethglobal/`), le coffre | JB | ce soir | une copie d'`ethglobal/` ; le VPS pour E seulement si ses services y tournent, sinon par JB ou la CI |
  | **Le coffre de secrets à 5** : une offre payante ou un essai (l'organisation gratuite de Bitwarden ne partage qu'avec **un seul** autre utilisateur, VERIFIED par CRITIQUE B6), avec une collection par couloir | JB (décision et achat) | ce soir ; accès ouverts jeudi 17 h | Bitwarden *Families* (6 personnes) ou *Teams*, ou l'essai d'un concurrent |
  | **L'adjoint de JB** pour les décisions des points de contrôle | JB | jeudi 17 h 30 | Florent |
  | **L'étiquette « [agent] » aussi pour le code tapé le jour par un agent** | JB et Florent | avant le 1er commit | oui : plus simple et plus honnête |
  | **Le créateur extérieur et les testeurs** : aucun ne doit faire partie des 5 | Florent | ce soir | sinon, le 2e ami prévu prend la place |
  | **Pourquoi ces modèles d'agents** : 5 lignes, avec ses mots, pour `docs/ai/` | JB | avant le 1er commit | — |
  | **Les P1 qui restent** (Smart DCA+ est P0 ; la Sentinelle, le vendeur de données, les standards) | JB et le couloir concerné | samedi 12 h | l'ordre du § 5 |
  | **La Sentinelle dans la vidéo** | Florent et JB | samedi 18 h | non : une ligne du volet seulement |
  | **Les voix de la vidéo** | Florent | samedi | JB et Florent ; les nouveaux relisent |
  | **Les crédits d'usage de Claude** (payants) : chacun pour soi, ou remboursés par l'équipe ; leur plafond | JB | jeudi 12 h | à décider selon les `/usage` |
  | **Une hausse du quota de Phala** (8 VM et 16 vCPU pour un espace neuf) | JB | ce soir (cloud@phala.network) | la demander, et garder la carte |

- **Les décisions qui restent à JB seul** (`AVANT-JEUDI.md` § 7) : l'espace Phala (supprimer les VM d'ArcHive est irréversible), où tournent les agents de nuit, réparer son poste, régler `attribution`, lire `/usage`, la base du partage de `video-cut` (spec S5 § 5), les autres documents de préparation dans le premier commit ou non ; et, avec Florent, si l'étiquette « [agent] » vaut aussi pour le code tapé par Claude Code le jour.

## 9. Les limites de Claude, à cinq comptes

- **Les deux fenêtres** (VERIFIED, doc de Claude Code, relevé par A2 ; relu le 2/12, https://code.claude.com/docs/en/costs.md) : la session (5 h glissantes) et la semaine. Elles sont **communes à tous les modèles** : **changer de modèle avec `/model` ne rend pas l'accès** une fois la limite atteinte. `/usage` montre les limites du plan et ce qui les consomme ; `/usage-credits` ajoute des crédits payants au-delà de la limite (plafond mensuel réglable) ; `/rate-limit-options` permet d'attendre la remise à zéro et de reprendre tout seul (Claude Code 2.1.234 ou plus, VERIFIED, https://code.claude.com/docs/en/commands.md).
- **Ce qui s'est déjà passé :** la limite hebdomadaire a coupé JB le 13/11 et le 20/11, le jour du rendu d'UBC.
- **La semaine en cours :** si le cycle n'a pas bougé, elle va du lundi 30/11 à 23 h au lundi 7/12 à 23 h [À VÉRIFIER sur la page Usage]. **Tout ce que les agents consomment d'ici jeudi est alors pris sur le quota du week-end.** La préparation du 1/12 a déjà consommé ≈ 5 M de jetons d'agents (H2, puis A1 à A5, puis les corrections du soir), **plus les recherches du 2/12**, sur le compte de JB.
- **À cinq, il y a cinq quotas** (VERIFS-2 § 6.7). Les quotas de la semaine des trois nouveaux n'ont **pas** été entamés par notre préparation (OPINION, [À VÉRIFIER] par leur `/usage`) : ce sont **les meilleurs comptes pour les agents de nuit**.
- **Ce qu'on fait :**
  1. **ce soir (mercredi) ou jeudi avant 17 h**, chacun des 5 lit `/usage` et envoie à JB, **en privé** (pas dans le dépôt public) : son plan, le pourcentage de la semaine déjà utilisé, et l'heure de remise à zéro de sa semaine ;
  2. **si JB a utilisé plus de 50 % de sa semaine** : plus aucun travail à plusieurs agents sur son compte avant jeudi (DECISIONS du 2/12) ; ce qui reste à faire passe sur le compte de Florent, ou se fait à la main ;
  3. **les agents de nuit tournent d'abord sur les comptes des trois nouveaux**, puis sur celui de Florent ; **jamais sur celui de JB**, qui porte le chemin critique ; au plus 5 par nuit, un par compte (deux si le plan le permet) ; le choix s'écrit après les `/usage` (§ 8) ;
  4. **le seuil : à 70 % de la semaine utilisés** sur un compte, ce compte arrête ses agents de nuit et passe à un modèle moins cher pour le mécanique, ou à la main pour la tranche critique. Ça **ralentit** la consommation, mais ça ne rend pas l'accès une fois la limite atteinte ;
  5. **le filet :** les crédits d'usage payants (`/usage-credits`), à décider par chacun (c'est son argent) ou remboursés par l'équipe (décision de JB, § 8), avec un plafond fixé d'avance ;
  6. **la lecture des nouveaux avant jeudi se fait sans Claude** (pas de résumé demandé à un agent), pour garder leur quota pour les agents de nuit (CRITIQUE § 10) ;
  7. **un compte d'entreprise peut bloquer les modules de Claude Code** (CRITIQUE § 5.1) : pour le module, chacun préfère un compte personnel.
- **L'effet sur la capacité :** ≈ 230 à 300 h en théorie, **≈ 200 à 290 h avec ces limites** (§ 2.2).
