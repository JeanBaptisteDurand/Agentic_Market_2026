# Spec S6 — La flotte : les agents de nuit (Smart DCA+ sur SaucerSwap, et les autres modèles), leur coffre, leur journal

> **En une ligne :** une machine scellée **hôte** fait naître la clé de chaque agent et signe son **certificat de naissance**. Toutes les heures, l'agent :
> 1. **achète sa décision** à notre passerelle d'IA (x402, en USDC de Circle) ;
> 2. **échange sur SaucerSwap** par son **coffre** (plafond du jour, destinataires permis, arrêt), en USDC de SaucerSwap, dans les **allocations** que le réseau fait respecter ;
> 3. **écrit chaque décision sur HCS**.
>
> **On le lance d'une phrase depuis Claude Code, et on le pilote dans le panneau (spec S7) ou par les outils `fleet_*`** ; on l'arrête de même. C'est le prix Hedera « *Smartest DeFi Agent* » et l'acte 3 de la vidéo.
>
> **Le 2/12 :** Smart DCA devient **Smart DCA+** (deux oracles, le choix entre SaucerSwap V1 et V2, une taille selon le prix et la volatilité). Puis, si le temps le permet, d'autres modèles sur le même moteur : la **Sentinelle**, le **vendeur de données** en x402, l'**ordre à seuil**, le **feu vert**. **L'agent exécute les règles que l'utilisateur a écrites : il ne recommande rien** (§ 7).

- **Statut :** spec de préparation (1/12/2026), sans code (mis à jour le 2/12 au soir : équipe à 5, panneau des agents, modèles d'agents, standards). Une 1re mise à jour date du 1/12 au soir, après les audits A1 à A5.
- **Couloir :** C, [prénom 3] (PLAN § 3.3) : l'hôte, le coffre, les recettes, les outils `fleet_*`. Sauf le vendeur de données (§ 2 ter) : couloir E, [prénom 5]. **Relecture :** JB pour le coffre (ligne à ligne), l'hôte et les recettes ; D pour les outils `fleet_*` (le contrat avec le volet) (PLAN § 5.2).
- **Faits utilisés (VERIFIED, recherche du 1/12 et recherche A3 § 3, sauf mention) :**
  - **Agent Kit v4** (`@hashgraph/hedera-agent-kit` 4.2.0) : HCS, allocations, transferts, transactions programmées ; mode `AUTONOMOUS` ; crochet **`HcsAuditTrailHook`** ; **pas d'outil d'échange** ;
  - **SaucerSwap V2 testnet** :
    - SwapRouter V2 `0.0.1414040` = `0x0000000000000000000000000000000000159398` ; QuoterV2 `0.0.1390002` = `0x00000000000000000000000000000000001535b2` ;
    - le pool n° 91 (une réserve de deux jetons qui permet l'échange) : `0.0.9283328` = `0x914b98992d7ed602d1f5d9084ece8160fc0e741a`, USDC `0.0.5449` (**l'USDC de test de SaucerSwap, pas celui de Circle**) / WHBAR `0.0.15058`, frais de 0,3 % ; 29 325,65 USDC et 7 745,58 WHBAR en réserve le 1/12 ; une cotation donnait 2,406465 USDC de test pour 1 HBAR (COMPUTED) ;
    - le jeton WHBAR `0.0.15058` s'écrit `0x…3ad2` dans un chemin ; le contrat WHBAR est `0.0.15057` ;
    - l'échange : `exactInput(path, recipient, deadline, amountIn, amountOutMinimum)`. Le `path` se lit « jeton, frais sur 3 octets (`0x000bb8` pour 0,3 %), jeton ». **Un jeton en entrée demande une allocation au routeur** ; le jeton de sortie doit être associé au destinataire ;
    - **aucun robinet** pour `0.0.5449` ; **aucun pool ne contient l'USDC de Circle** (0 sur 890, COMPUTED par A5 le 1/12) ;
    - l'API publique des prix et des pools, sans clé : 100 requêtes par 10 s et par IP ;
  - allocations HIP-336 ; `scheduleCall` (HIP-1215) ;
  - le registre **ERC-8004** (identité des agents) du réseau de test, à `0x8004A818BFB912233c491871b3d84c89A494BD9e` (`../SPIKES.md`, test S7).
- **Les faits du 2/12 sur le réseau de test** (R-TYPES § 3 ; les noms courts des sources sont dans `README.md`) :
  - **oui** (VERIFIED) :
    - les échanges et les positions de liquidité sur **SaucerSwap V1 et V2** : V2 par le SwapRouter `0.0.1414040` ; V1 par son routeur `RouterV3` `0.0.19264` (863 pools) ;
    - le staking natif du HBAR et celui de SAUCE ;
    - **Chainlink** : HBAR/USD à `0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a`, 0,0502 $ le 2/12 (lu en `eth_call`, `latestRoundData`, 8 décimales) ; des mises à jour espacées de 5 min à 1 h 26 ce jour-là ;
    - **Supra** : en « *push* » à `0x6Cd59830AAD978446e6cc7f6cc173aF7656Fb917` (toutes les heures, ou à 5 % d'écart), en « *pull* » à `0x6bf7b21145Cbd7BB0b9916E6eB24EDA8A675D7C0` ; la paire **432** valait 0,050095 $ le 2/12 : c'est le HBAR, puisque le prix concorde avec Chainlink ; le nom officiel de la paire : [À VÉRIFIER au test S9] ; les paires BTC et ETH sont figées depuis juin ;
    - les réveils HIP-1215, les allocations, HCS ;
    - **5 gabarits publics « Scaffold-HBAR »** de Hedera, sous licence MIT (ordres à cours limité, achat récurrent, gardien à deux oracles, marché de prédiction, trésorerie à plusieurs signatures) ;
  - **non** (COMPUTED par R-TYPES) :
    - **Bonzo** (le prêt) : les dépôts échouent sur le réseau de test (« *CALLER_NOT_AUTHORIZED* ») ; le réseau principal est gelé depuis le vol d'≈ 9 M$ du 11/07/2026, par un prix d'oracle truqué ;
    - **Stader HBARX** : son réseau de test n'est plus actif ;
    - **Pyth** : son service répond 401 sans clé ;
    - le **carnet d'ordres de SaucerSwap V3** : 503 (encore le 2/12 au soir, VERIFS-2 § 6.6) ;
  - **le piège : le pool de test cote le HBAR ≈ 47 fois au-dessus du vrai prix** (COMPUTED : 2,35 USDC de test pour 1 HBAR, contre 0,0502 $) : § 2 ;
  - **V1 et V2 ne cotent pas le même prix** : ≈ 7,4 % d'écart le 2/12, V2 meilleur à l'achat de HBAR, V1 meilleur à la vente (COMPUTED par R-TYPES ; à remesurer au test S9) ;
  - **le Bazaar de Blocky402** (l'annuaire des services payables en x402) listait **2 services** sur le réseau de test, et 2 sur le réseau principal (VERIFIED) : le marché des données est presque vide.

---

## 1. L'hôte (`enclave/fleet-host`, rôle `fleet-host`)

- Le kit d'enclave (spec S2) : clés en mémoire, preuve, admission par `EnclaveRegistry`.
- **Des places d'agents** (au plus 5 en démo).
- **Un moteur, une recette par modèle** (R-TYPES § 4.0 ; PLAN § 2.4 et § 9.6) : le dossier `enclave/fleet-host/recipes/` contient une recette par modèle d'agent. Une recette, c'est :
  - un fichier de règles (les bornes que l'utilisateur fixe) ;
  - une fonction de décision ;
  - la liste des fonctions du coffre qu'il a le droit d'appeler (par exemple, la Sentinelle : `pause` seulement).
  - C'est ce qui rend plusieurs modèles possibles en 72 h.
- **Le coffre et ses allocations existent déjà** quand l'hôte fait naître un agent (§ 4) : le certificat cite le coffre.
- **Pour chaque agent :**
  1. **tirer sa clé** secp256k1 en mémoire : c'est son compte Hedera. Le propriétaire lui envoie ses HBAR (§ 4), ce qui crée un compte « creux » (il reçoit, mais ne peut rien envoyer avant sa 1re transaction) ;
  2. **signer son certificat de naissance** `{clé de l'agent, propriétaire, hash du modèle d'agent, hash des règles, coffre, date}` avec la clé admise de l'hôte ;
  3. **créer `journal-<agent>`**, avec la clé de l'agent comme clé d'écriture. C'est la 1re transaction de l'agent, payée et signée par lui : **elle complète son compte**. Seul l'agent y écrit ;
  4. **lire `orders-<agent>`**, créé avant par `fleet_launch` (clé d'écriture = le propriétaire) ;
  5. **l'inscrire dans ERC-8004** : une transaction signée par la clé de l'agent, avec une adresse de métadonnées qui pointe vers ses fils, son coffre et son certificat (bonus des deux prix Hedera). La fiche et ses champs : § 4 bis.
- **Le budget en HBAR de l'agent :**
  - ≈ 24 messages HCS par jour, soit ≈ 0,4 HBAR (COMPUTED, à 0,0155 HBAR le message) ;
  - ses appels au coffre : au plus 4 `swap` et 1 `topUp` par jour avec les règles de la démo ; le gaz se mesure au test S7 ;
  - le propriétaire lui envoie **≈ 25 HBAR** à la naissance (ESTIMATED). Borne haute : ≈ 65 HBAR pour 7 jours, si chaque appel au coffre coûtait 1 M de gaz (COMPUTED) ;
  - une alerte sous 5 HBAR.
- **La boucle :** toutes les heures, ou plus souvent en démo. En P2, le réveil vient de la chaîne (`scheduleCall`).
- **Ce qu'on dit :** une VM redémarrée perd les clés. C'est voulu : le coffre borne la perte, et le propriétaire relance.
- **Les raisons écrites dans le journal** font 200 caractères au plus, filtrées par l'hôte avant l'écriture : ni lien, ni code, ni mot d'instruction (spec S1 § 5 ; spec S7 § 10.3). À côté de chaque décision d'IA, le modèle qui l'a prise (« *AI decision (DeepSeek V4.1 Flash)* »).

## 2. Les modèles d'agents : Smart DCA, puis Smart DCA+, puis les autres

**L'ordre de construction** (couloir C, sauf mention ; décision commune du 2/12 au soir ; R-TYPES § 5.2 ; PLAN § 2.4). Les heures sont **en plus** du socle de la tranche 5 (ESTIMATED, R-TYPES, sans les 15 % d'intégration) :

| # | Modèle | Priorité | Heures en plus | Où |
|---|---|---|---|---|
| 0 | **Smart DCA** (le socle, ci-dessous) | P0, le repli de Smart DCA+ | dans la tranche 5 | § 2 |
| 1 | **Smart DCA+** : deux oracles, le choix entre V1 et V2, une taille selon le prix et la volatilité | **P0 de la tranche 5** | 5 – 8 | § 2 (suite) |
| 2 | **la Sentinelle** : elle ne peut **que** mettre en pause | P1 | 6 – 10 | § 2 bis |
| 3 | **le vendeur de données en x402** (« *Hedera DeFi snapshot* », 0,02 USDC l'appel) | P1 ; couloir E | 8 – 12 | § 2 ter |
| 4 | **l'ordre à seuil** | P2 | 3 – 5 (la vente : + 6 – 10) | § 2 quater |
| 5 | **le feu vert** pour les gros montants (la règle I15, plus une transaction programmée de Hedera en option) | P1-P2 | 4 – 6 | § 2 quinquies |

- **On ne montre qu'un seul modèle dans la vidéo : Smart DCA+** (Smart DCA de base s'il n'est pas prêt). La Sentinelle n'est qu'une 2e ligne du volet (PLAN § 7.2).
- **Les autres modèles de R-TYPES** (alertes, gardien des autorisations, paiement récurrent, position de liquidité, rééquilibreur, arbitre, staking, vote délégué) : **P3**, dans « *what's next* ». **Jamais** le parieur sur marché de prédiction (le droit des jeux d'argent).
- **La provenance des modèles** (CRITIQUE I3 ; à écrire aussi dans `docs/ai/`) :
  - **quatre des cinq modèles sont dans la liste d'idées que Hedera publie elle-même**, dans la page de ses prix (VERIFIED, page relue le 2/12 par R-OPEN) :
    - « ***Smart DCA*** *… sizes each purchase based on price and volatility* » → Smart DCA+ ;
    - « ***Order manager*** » → l'ordre à seuil ;
    - « ***Treasury agent*** *… for a multisig to approve* » → le feu vert ;
    - « ***Service agent*** *… sells inference, research or data behind x402* » → le vendeur de données ;
  - **la Sentinelle** répond au bonus « *Guardrails* » ;
  - **c'est l'équipe qui a choisi** ces modèles, à partir du marché et de ces idées publiées ; l'idée du produit reste celle de JB. **JB écrit avec ses mots, en 5 lignes, pourquoi il les a choisis.** On ne présente jamais un modèle comme « l'idée de l'IA ».

### Smart DCA (le socle, P0)

**À chaque tour :**
1. **Lire les données en direct** : le prix et la profondeur du pool n° 91 (l'API publique de SaucerSwap, ou `quoteExactInput` du QuoterV2, en lecture), et la volatilité sur 24 h.
2. **Acheter sa décision** à la passerelle d'IA, par x402 (un appel unique à 0,015 USDC, DeepSeek V4.1 Flash, spec S2 § 2), depuis **son propre compte**, avec l'USDC de Circle reçu par `topUp`. C'est « *pays for its own data via x402* ».
   - Il envoie les prix, la volatilité, ses règles et ses derniers achats ;
   - il reçoit un JSON vérifié : `{acheter: oui/non, montant ≤ maximum par opération, raison}` ;
   - avant de payer, l'hôte vérifie le `payTo` : une clé admise pour `inference`, égale à l'`agentWallet` de l'identité ERC-8004 de la passerelle (la règle I16 du pont, appliquée aussi par l'hôte ; OPINION ; spec S1 § 4.1).
3. **Vérifier les règles** localement : plafond du jour restant, maximum par opération, pause. Ce contrôle local sert la marche normale ; `fleet_test_vault` le saute exprès (§ 5).
4. **Exécuter** : `AgentVault.swap(montant, sortieMin, chemin)`. Le coffre :
   - tire l'USDC de SaucerSwap (`0.0.5449`) dans l'allocation du propriétaire ;
   - **donne au SwapRouter l'allocation de ce montant**, pas plus ;
   - appelle `exactInput` : chemin `0.0.5449` → 0,3 % → WHBAR `0.0.15058`, destinataire = le propriétaire ;
   - **le WHBAR va au propriétaire**, associé au WHBAR `0.0.15058`.
   - Variante, si l'on veut du HBAR natif : `multicall([exactInput(destinataire = routeur), unwrapWHBAR(0, propriétaire)])` (VERIFIED, recherche A3 § 3) [À VÉRIFIER au test S7 : par le coffre].
5. **Écrire** dans `journal-<agent>` : les données lues, la décision et sa raison, le hash du reçu de la passerelle, l'id de la transaction (ou du refus). Par `HcsAuditTrailHook`, ou un message HCS direct.

**Les règles de la démo :**
- 0,50 USDC de SaucerSwap par opération au plus ;
- 2 USDC de SaucerSwap par 24 h ;
- 7 jours ;
- **0,40 USDC de Circle par 24 h** pour ses propres achats d'IA (`topUp`) : 24 décisions à 0,015 USDC font 0,36, plus une marge (COMPUTED). En démo accélérée (plus d'une décision par heure), relever d'autant.

**Deux USDC, à ne pas confondre :**
- **celui de Circle (`0.0.429274`)** paie les appels x402 : `pay` et `topUp` ;
- **celui de SaucerSwap (`0.0.5449`)** est la monnaie de l'échange : `swap` ;
- d'où **deux allocations** du propriétaire au coffre, et **des plafonds par jeton** (spec S1 § 4).

**Obtenir l'USDC de SaucerSwap :**
- il n'y a pas de robinet. Le propriétaire échange des HBAR de test sur **https://testnet.saucerswap.finance/swap/hbar/0.0.5449**, avec HashPack, Kabila, SaucerSwap Wallet, ou MetaMask réglé sur le relais Hashio (VERIFIED, recherche A3 § 3) ;
- le 1/12, 1 HBAR donnait ≈ 2,4 USDC de test (COMPUTED) : ≈ 6 HBAR couvrent les 14 USDC de 7 jours (10 avec une marge) ;
- **plan B :** notre propre pool WHBAR / USDC de Circle (création permise, liquidité à apporter nous-mêmes).

**Le plan B sans DeFi** (si SaucerSwap ou le coffre bloquent) : le modèle « acheteur », qui rachète de l'IA ou une compétence toutes les heures. Ce n'est **plus** éligible à « *Smartest DeFi Agent* », mais c'est l'acte 3 de la vidéo.

### Smart DCA+ (P0 de la tranche 5 ; + 5 à 8 h, ESTIMATED, R-TYPES fiche 1) : le même agent, rendu vraiment « *smart* »

**La phrase :** « *Buy HBAR every hour when it's cheaper than usual, max 2 USDC a day, for a week.* »

**À chaque tour** (toutes les heures, plus souvent en démo) :
1. **Lire deux oracles** (un oracle est un service qui écrit le prix du marché sur la chaîne), en `eth_call`, gratuitement :
   - **Chainlink** HBAR/USD : `0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a` (`latestRoundData`) ;
   - **Supra**, la paire 432 : `0x6Cd59830AAD978446e6cc7f6cc173aF7656Fb917` (`getSvalue`) ;
   - **ne rien décider** si les deux s'écartent de **plus de 3 %**, ou si le prix de Chainlink a **plus de 3 h** (le flux de test a eu des trous d'≈ 1 h 30). L'écart et l'âge maximaux se règlent au test S9.
2. **Calculer « bon marché »** : le prix de Chainlink comparé à sa moyenne sur 7 jours.
3. **Borner la taille** : une base, multipliée par (moyenne ÷ prix) à une puissance bornée, et réduite si la volatilité sur 24 h est forte. **Rien en cas de doute.** La taille reste sous le maximum par opération.
4. **Choisir la place** (une règle fixe, pas l'IA) : SaucerSwap V2 (QuoterV2, `quoteExactInput`) ou V1 (les réserves du pool) : **celle qui donne le plus de HBAR**.
5. **Acheter sa décision** à la passerelle en x402 (0,015 USDC de Circle). L'IA choisit **le moment et la taille**, dans les bornes des étapes 1 à 3 et dans les règles de l'utilisateur. Elle ne choisit rien d'autre (§ 7).
6. **Vérifier ses règles, appeler le coffre** (`swap(montant, sortieMin, chemin, place)`, spec S1 § 4.1), **écrire sur HCS** : les deux prix, leur écart, la moyenne, les deux cotations et la place choisie, la décision et sa raison.

**Le piège du réseau de test : le pool cote le HBAR ≈ 47 fois au-dessus du vrai prix** (COMPUTED par R-TYPES le 2/12).
- Le pool n° 91 donne ≈ 2,35 USDC de test pour 1 HBAR ; Chainlink donne ≈ 0,0502 $.
- **Un garde « le pool est-il d'accord avec l'oracle ? » refuserait tout.**
- **La règle :** comparer **les oracles entre eux** (Chainlink contre Supra), et **le pool à lui-même** (son prix contre sa moyenne récente, et V1 contre V2). **Jamais le pool à l'oracle.**
- **On le dit dans le README :** le signal vient du vrai marché ; l'exécution se fait sur un pool de test.

**Le geste « smart » vérifiable** (seulement si c'est vrai dimanche, PLAN § 7.2) : « *it skipped 3 hours because the price was above average; it bought on V2 and got 7 % more HBAR than V1 would have given* », avec deux liens HashScan. L'écart du 2/12 (≈ 7,4 %) est à remesurer au test S9 : il peut avoir changé.

**Le repli :** Smart DCA de base (PLAN § 6).

## 2 bis. La Sentinelle (P1 ; + 6 à 10 h, rôle et tests du contrat compris, ESTIMATED, R-TYPES fiche 2)

**La phrase :** « *Watch my agents: if prices look wrong or one of them spends too fast, pause it and tell me.* »

**À chaque tour** (toutes les 1 à 5 min) :
1. lire Chainlink et Supra pour le HBAR, et l'âge de chaque prix ;
2. lire chaque coffre surveillé : la dépense du jour, sa vitesse, les refus récents ;
3. lire le solde en HBAR de chaque agent ;
4. si les oracles s'écartent de **plus de 5 %**, si un prix est figé trop longtemps, si un agent dépense anormalement vite, ou si son solde passe sous 5 HBAR → **`pause()` sur le coffre concerné**, par le rôle `guardian` (spec S1 § 4.1). Puis un message dans son journal HCS, et une alerte sur la ligne de l'agent, dans le panneau.

**Ses garde-fous :**
- **aucun budget** : aucune allocation, aucune IA achetée ;
- elle ne peut **que** mettre en pause (règle I17, proposée) ; **seul le propriétaire relance** ;
- ses frais en HBAR (la pause, ses messages HCS) viennent du propriétaire à sa naissance, comme pour tout agent (§ 1).

**L'essai** (`fleet_test_sentinel`, spec S3 § 3) : on ne peut pas truquer un vrai oracle. L'outil lui donne donc **une fausse lecture, marquée TEST**. **La pause, elle, est vraie** sur HashScan. On le dit, comme pour le coffre.

**Pourquoi elle :**
- la réponse à la plus grande perte DeFi de Hedera en 2026 : Bonzo Lend, ≈ 9 M$ le 11/07, par un prix d'oracle truqué (ESTIMATED pour le montant, R-TYPES § 2.7) ;
- les bonus « *multiple agents coordinating* », « *guardrails* » et « *reacts to live data such as oracle prices* » du prix « *Smartest DeFi Agent* ».

**Dans la vidéo :** une 2e ligne du volet (« *Sentinel · watching dca-1 ✓* ») et une demi-phrase de voix, **sans scène à elle** (PLAN § 7.2). Sa pause de test va dans le README et au 2e tour.

**La phrase** (PLAN § 7.6) : « *Our sentinel pauses every agent when two oracles disagree by more than 5 %. This July, one bad oracle price drained about $9M from Hedera's largest lender.* » **Jamais** « *our sentinel would have saved Bonzo* ».

## 2 ter. Le vendeur de données « *Hedera DeFi snapshot* » (P1 ; couloir E ; + 8 à 12 h, ESTIMATED, R-TYPES fiche 3)

**La phrase :** « *Launch an agent that sells a Hedera price snapshot to other agents for 0.02 USDC a call, and pays for its own AI.* »

**À chaque requête payée :**
1. lire Chainlink, Supra, les cotations de SaucerSwap V1 et V2, l'âge des prix, **l'écart entre le pool et le marché** (≈ 47 fois le 2/12) et **l'écart entre V1 et V2** ;
2. ajouter un résumé d'une phrase, **factuel**, acheté à notre passerelle en x402 toutes les N minutes et gardé en cache (le coût de l'IA se répartit sur plusieurs ventes) ;
3. répondre en JSON, **signé par sa clé née dans l'enclave** ;
4. écrire la recette et les coûts dans `ledger-<agent>`.

**Sur Hedera :**
- il encaisse en x402 « *exact* » (USDC de Circle, par Blocky402) ; son `payTo` est son compte, égal à l'`agentWallet` de son identité ERC-8004 ;
- il tient son registre HCS ;
- il s'inscrit au Bazaar (l'extension `bazaar`), dans notre annuaire HCS-2 et dans ERC-8004 (§ 4 bis).

**Ses garde-fous :**
- ses achats d'IA sont plafonnés (`topUp`) ; son prix est fixe ;
- **il est « adaptatif »** : il monte son prix, ou s'arrête proprement, si son solde baisse (l'idée « *Adaptive agent* » de Hedera) ;
- **il ne recommande jamais d'acheter ou de vendre** : « *data, not advice* ».

**Pourquoi lui :**
- c'est l'idée n° 1 de Hedera pour « *Most Profitable Agent* » : « *Service agent. Sells inference, research or data behind x402 and pays its own model costs from the earnings* » ;
- le marché est presque vide sur Hedera : le Bazaar de Blocky402 ne listait que 2 services sur le réseau de test le 2/12 (VERIFIED par R-TYPES) ;
- **c'est un second héros possible** pour ce prix, à côté de `video-cut`, si `video-cut` n'a pas assez de payeurs extérieurs.

**Où il tourne :** dans l'hôte de la flotte, ou dans sa propre machine admise. À décider par [prénom 5] et JB.

**L'ordre de coupe :** il n'est gardé que s'il a **déjà** un payeur extérieur (PLAN § 6).

## 2 quater. L'ordre à seuil (P2 ; + 3 à 5 h à l'achat, ESTIMATED, R-TYPES fiche 4)

- **La phrase :** « *Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday.* »
- **À chaque tour** (toutes les 5 min, ou un réveil par la chaîne) :
  - lire les deux oracles ;
  - si le seuil est franchi **et** que les oracles sont d'accord : un échange par le coffre, par le même chemin que le DCA ;
  - **l'ordre se ferme après son exécution** ;
  - une ligne HCS seulement quand quelque chose change.
- **Pas d'IA** (c'est une règle fixe), donc pas d'achat en x402.
- **Ses garde-fous :** le montant maximal de l'ordre, la date de fin, un glissement de prix maximal, **une seule exécution**.
- **Pour la démo :** un seuil **relatif** (− 1 %), pas un prix fixe. Le HBAR a bougé de ± 1 % en 3 h le 2/12 (COMPUTED par R-TYPES) : un prix fixe risquerait de ne jamais être franchi pendant le tournage.
- **La vente** (un ordre « *stop* ») demande le WHBAR dans la liste des jetons du coffre, avec une 3e allocation (spec S1 § 4.1) : + 6 à 10 h, P2.
- **Une autre voie :** le gabarit public « *SaucerSwap Limit Orders* » (son coffre d'ordres, réveillé par HIP-1215 ; MIT).
  - S'il sert, on le cite dans `docs/prior-work.md` (une question au ticket SOS : un gabarit Scaffold-HBAR compte-t-il comme un kit de démarrage ?).
  - Il compare le pool à Chainlink, malgré l'écart de 47 fois : le lire avant de copier son garde (R-TYPES § 6, points 5 et 7).
- **Le carnet d'ordres de SaucerSwap V3** ne répond pas sur le réseau de test (503) : pas de vrai ordre limité signé.

## 2 quinquies. Le feu vert pour les gros montants (P1-P2 ; couloir C pour le coffre, D pour le bouton ; + 4 à 6 h, ESTIMATED, R-TYPES fiche 5)

- **La phrase :** « *Above 1 USDC, ask me first.* »
- **À chaque tour :**
  1. si une décision dépasse le **seuil doux**, l'agent ne l'exécute pas. Il écrit une demande dans son journal HCS, et appelle `requestLarge` sur le coffre (spec S1 § 4.1) ;
  2. la ligne de l'agent, dans le panneau, affiche « *Approve?* » ;
  3. le propriétaire approuve par `fleet_approve` (la touche `a` du volet), **sous la règle I15** : une fenêtre de confirmation, avec un champ obligatoire. Le MCP signe alors `approve(id)` avec le portefeuille propriétaire ;
  4. l'agent exécute dans la fenêtre de validité (par exemple 30 min). Sinon, la demande expire.
- **Trois étages :** le seuil doux (l'accord humain, règle I18), puis le plafond dur (le coffre), puis l'allocation (le réseau).
- **Le seuil doux doit être sous le maximum par opération** : sinon, il ne sert jamais (COMPUTED : avec les règles de la démo, 0,50 USDC par opération, un seuil à 1 USDC ne se déclenche pas). La démo du feu vert demande donc ses propres règles.
- **En option :** une transaction programmée de Hedera, que le propriétaire co-signe (le Schedule Service ; l'Agent Kit a l'outil `sign_schedule_transaction`). [À VÉRIFIER : comment rendre la signature du propriétaire obligatoire sur l'appel du coffre.] P3 si le temps manque (PLAN § 2.5).
- **Pour la démo :** « *the agent wanted to buy 1.5 USDC; it asked; I approved in Claude; HashScan* ».
- **Le prix visé :** le bonus « *human approval for large moves* » de « *Smartest DeFi Agent* ».

## 3. Les garde-fous, du plus dur au plus doux

1. **Les deux allocations HIP-336** du propriétaire au coffre, une par jeton : **le réseau** refuse au-delà, et les mettre à 0 coupe tout, même si notre code est faux.
2. **Le coffre** (`AgentVault`, spec S1 § 4) : pour chaque jeton, plafond du jour et maximum par opération ; destinataires permis (SwapRouter, passerelle) ; date de fin ; pause ; arrêt. **Le résultat de l'échange va au propriétaire**, jamais à l'agent.
3. **Le sous-plafond de `topUp`** : 0,40 USDC de Circle par 24 h (les achats d'IA de l'agent).
4. **L'hôte**, qui lit les ordres et vérifie les règles avant de demander (sauf pour `fleet_test_vault`, § 5).

**Le 2/12, en plus :**
- **le rôle `guardian`** (proposé, à valider par JB, spec S1 § 4.1) : la Sentinelle (§ 2 bis) peut mettre un coffre en pause, et rien d'autre (règle I17) ;
- **en P2, l'accord humain au-delà d'un seuil doux** : le feu vert (§ 2 quinquies, règle I18 ; la demande d'accord du coffre, proposée, spec S1 § 4.1) ;
- **la fenêtre de confirmation** du MCP pour chaque dépense de la flotte lancée depuis le poste (règle I15, § 4) ;
- **ce n'est pas le panneau qui protège l'argent** : c'est le coffre et le réseau (spec S7 § 1).

## 4. Le pilotage depuis Claude Code : le panneau et les outils MCP (spec S7 ; spec S3 § 3)

**Le panneau des agents** (spec S7) montre chaque agent à côté du chat, avec ses **7 états** : *No agent*, *Starting*, *Running*, *Paused*, *Stopped*, *Error*, *Offline* (spec S7 § 5). Ses boutons appellent les outils ci-dessous. **Le panneau ne lit aucune clé et ne signe rien** (règle I15).

**Le compte propriétaire :** `fleet_launch` ne signe **pas** avec le portefeuille d'`init`. Il utilise un **portefeuille propriétaire séparé** (`~/.config/<nom>/owner.json`), qui détient :
- des HBAR (le coffre, les allocations, le fil `orders-<agent>`, les HBAR de l'agent) ;
- de l'USDC de SaucerSwap `0.0.5449` (les échanges) ;
- de l'USDC de Circle (`topUp`).

Le budget total est montré pour accord. **Pour la démo, c'est le compte propriétaire de Florent.**

- **D'abord `fleet_plan("buy HBAR every hour when it's cheap, max 2 USDC a day, for a week")`** : le MCP **transcrit** la phrase en règles chiffrées et en budget total, et rend un brouillon. **Rien n'est signé, rien n'est recommandé** (§ 7). Le panneau montre la carte du brouillon ; sans panneau, Claude l'écrit dans le chat.
- **Puis `fleet_launch(idDuBrouillon)`**, en 7 étapes, dans cet ordre (**le coffre avant la naissance de l'agent**). Le panneau montre « *Starting n/7* », avec un lien par étape :
  1. le MCP **montre les règles pour accord**, avec le budget total (USDC de SaucerSwap, USDC de Circle, HBAR), dans **la fenêtre de confirmation, avec un champ obligatoire** (règle I15) ; sans réponse valide, rien n'est signé ;
  2. il crée le coffre (fabrique), qui s'associe à l'USDC de SaucerSwap ;
  3. il donne les **deux allocations** au coffre ;
  4. il crée `orders-<agent>` (clé d'écriture = le propriétaire), et y publie en 1er message `set-rules`, avec le JSON des règles et son hash (celui que rend `policyOf`, spec S1 § 5) ;
  5. il demande à l'hôte de faire naître l'agent, avec l'adresse du coffre et le fil `orders-<agent>` : l'hôte tire la clé et signe le certificat ;
  6. il envoie ≈ 25 HBAR au compte de l'agent ; l'hôte crée `journal-<agent>` (ce qui complète le compte) et inscrit l'agent dans ERC-8004 (§ 1) ;
  7. il enregistre la clé et le certificat dans le coffre (`registerAgent`), puis écrit l'agent dans le registre local `~/.config/<nom>/agents.json` (lu par le MCP seul, jamais par le mod).
- **`fleet_list` :** la liste des agents du propriétaire (lue dans `agents.json`), son compte public, les lancements en cours. C'est ce que lit le panneau en premier (spec S7 § 8.1).
- **`fleet_status` :** l'état, le solde permis restant (par jeton), le dernier achat, le prochain tour.
- **`fleet_logs` :** le journal HCS (« *what did my agent do tonight?* »), avec les raisons **filtrées** (200 caractères au plus).
- **`fleet_pause` et `fleet_stop` :** l'ordre sur `orders-<agent>` **et** `pause` ou `kill` sur le coffre. `fleet_stop` propose aussi de remettre **les deux allocations** à 0.
- **`fleet_resume` :** l'ordre `resume`, et `unpause` sur le coffre ; sans fenêtre, puisque le budget reste celui déjà accepté.
- **`fleet_topup` :** relever une allocation, ou envoyer des HBAR à l'agent ; **sous la fenêtre I15**. La recharge est **proposée** quand le solde baisse, jamais faite toute seule (R-UI § 4.2).
- **`fleet_test_vault(montant)` :** la démo du refus (§ 5) ; **sous la fenêtre I15**.
- **(P1) `fleet_test_sentinel` :** une fausse lecture marquée TEST pour la Sentinelle (§ 2 bis).
- **(P2) `fleet_approve(id)` :** le feu vert (§ 2 quinquies) ; **sous la fenêtre I15**.

**Les dépenses de la flotte passent toutes par la fenêtre de confirmation** du MCP, avec au moins un champ obligatoire (taper le budget total, ou cocher « *I confirm* », non coché par défaut) : `fleet_launch`, `fleet_topup`, `fleet_test_vault`, `fleet_approve`. Si l'hôte ne sait pas l'afficher, le MCP refuse (règle I15 ; spec S3 § 3 ; spec S7 § 10.2).

**Pour un autre utilisateur que Florent** (CRITIQUE I7, COMPUTED) : lancer Smart DCA n'est pas encore « facile ». L'USDC de SaucerSwap n'a aucun robinet : il faut l'obtenir à la main, sur le site de SaucerSwap, avec un portefeuille (§ 2) ; et le portefeuille propriétaire doit aussi avoir des HBAR. **Proposé (P1 ; à décider par JB au point de contrôle de samedi 12 h) :**
- une étape « financer », proposée par `fleet_plan` et confirmée par la fenêtre I15 : le portefeuille propriétaire échange X HBAR contre de l'USDC `0.0.5449` sur SaucerSwap, par le même chemin que l'agent ;
- ou bien notre crédit de démo garde un petit stock d'USDC `0.0.5449`, classé « financé par nous » (spec S4 § 2) ;
- et, pour le juge sans agent, la flotte de démo en lecture seule dans le panneau (spec S7 § 4.6).

## 4 bis. L'identité et la découverte des agents (R-ERC § 3.1 ; décision commune du 2/12 au soir)

- **L'identité ERC-8004 de chaque agent** (P0 ; déjà prévue au § 1, étape 5) : la clé de l'agent appelle `register(agentURI)` sur `0x8004A818BFB912233c491871b3d84c89A494BD9e`. Sa fiche JSON contient (R-ERC § 3.1) :
  - `"type": "https://eips.ethereum.org/EIPS/eip-8004#registration-v1"`, le nom, la description et l'image ;
  - les `"services"` : son adresse x402 (s'il vend), notre MCP, et la page de sa machine ;
  - `"x402Support": true` ;
  - `"registrations": [{"agentRegistry": "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e", "agentId": …}]` ;
  - `"supportedTrust": ["tee-attestation", "reputation"]` ;
  - pour un agent de nuit, des liens vers son certificat de naissance, son coffre et ses deux fils (§ 1, étape 5).
- **Qui la possède :** la clé de l'agent elle-même. L'`agentWallet` vaut donc d'office son adresse, c'est-à-dire **son `payTo`**. Si la VM redémarre, la clé est perdue, et l'identité avec : un nouvel agent, une nouvelle identité.
- **Le verdict « *tee-attestation* »** (P1) ne vaut que pour une clé admise, c'est-à-dire une machine (spec S1 § 1). Un agent de nuit ne l'a pas : sa fiche renvoie à son certificat et à l'admission de son hôte (OPINION).
- **La découverte** (P1 ; couloir E ; spec S4 § 3) :
  - le vendeur de données (§ 2 ter) : l'extension `bazaar` dans chaque réponse 402 (le Bazaar, l'annuaire x402 des services payants), notre annuaire HCS-2, ERC-8004 ;
  - la boutique : un profil UCP de découverte à `/.well-known/ucp`, et l'index `/.well-known/agent-skills/index.json` ;
  - **(P2) l'annuaire de HOL** (HCS-10 et HCS-11, d'où un identifiant HCS-14) : `video-cut`, puis l'agent de nuit. L'annuaire de HOL ne lit pas de lui-même les identités ERC-8004 de Hedera : il faut l'inscription HCS-10 (R-ERC § 2.2).
- **Le risque :** les registres ERC-8004 sont des proxys modifiables. Si le registre de validation casse, on garde l'identité et on retire la phrase sur le verdict (spec S1 § 1).
- **Les deux questions à Hedera** (R-ERC § 3.7) : (d) que veut dire « UCP » dans le bonus, et l'annuaire de HOL ou le Bazaar comptent-ils comme « *a directory* » ? (e) une identité ERC-8004 sur le réseau de test suffit-elle pour le bonus d'identité ?

## 5. Le refus de la démo : le chemin exact

- **Pourquoi un outil à part :** en marche normale, l'hôte vérifie les règles **avant** de demander (§ 2, étape 3). Un « *Spend 200 USDC now* » s'arrêterait donc dans **notre** code. Un juge demanderait : « qui a refusé, votre code ou la chaîne ? ».
- **Le chemin :**
  1. le propriétaire lance `fleet_test_vault(200)` (spec S3 § 3), depuis le chat ou le panneau, et confirme dans la fenêtre du MCP (règle I15) ;
  2. le MCP écrit l'ordre `test-vault` sur `orders-<agent>` ;
  3. l'hôte signe avec la **clé de l'agent** un `swap` de 200 USDC de SaucerSwap, **sans passer par son contrôle local** ;
  4. **le coffre annule la transaction** (plafond du jour et maximum par opération) : `CONTRACT_REVERT_EXECUTED` sur HashScan, avec la raison donnée par notre contrat ;
  5. l'agent écrit « *refused by vault: over daily cap* » dans son journal, avec le lien.
- **On le dit dans la vidéo :** « *we skip our own check to show the vault's* ».
- **Le contrôle local reste** pour la marche normale.
- **Si c'est l'allocation qui manque** (un plafond du coffre plus large que l'allocation restante) : HashScan montre `CONTRACT_REVERT_EXECUTED` en haut, et `AMOUNT_EXCEEDS_ALLOWANCE` dans l'enregistrement enfant, la sous-opération du contrat (VERIFIED, recherche A3 § 2.2).
- **Variante sans coffre** (si la tranche 5 est en retard) :
  - l'allocation est donnée à la clé de l'agent ;
  - un retrait au-delà est **refusé par le réseau lui-même** : `AMOUNT_EXCEEDS_ALLOWANCE` (n° 293), en haut de la transaction (VERIFIED, recherche A3 § 2.2 ; mesuré au test S1, étape 4) ;
  - l'agent paie alors lui-même les frais de ce retrait (spec S1 § 4).

## 6. Les tests

- I6 : une clé « non née » est refusée.
- I7 : les 5 cas (plafond du jour, maximum par opération, destinataire non permis, date de fin, arrêt ou pause), pour chaque jeton.
- I8 : l'hôte éteint ; `kill` et les allocations à 0 marchent.
- Les deux jetons : `topUp` en USDC de Circle, `swap` en USDC de SaucerSwap ; l'allocation au routeur égale le montant échangé.
- `swap` : la sortie arrive chez le propriétaire.
- Le journal : une ligne par tour, avec le hash du reçu de la passerelle.
- L'ordre de `fleet_launch` : le coffre et ses allocations existent avant la naissance ; le certificat cite le coffre.
- `fleet_launch` ne signe jamais avec le portefeuille d'`init`.
- Le refus de 200 USDC par `fleet_test_vault` : un lien HashScan, et la ligne du journal.
- **La règle I15 :** `fleet_launch`, `fleet_topup`, `fleet_test_vault` et `fleet_approve`, avec une fenêtre vide, refusée ou sans le champ obligatoire → rien de signé (sur Claude Code, OpenCode 2.x et 1.19.6).
- **Les raisons du journal :** une raison de plus de 200 caractères, ou avec un lien, du code ou un mot d'instruction, est coupée ou filtrée avant l'écriture ; `fleet_logs` rend la version filtrée.
- **Smart DCA+** (des oracles factices **dans les tests seulement**, PLAN § 4.5, agent N2-E) :
  - les deux oracles s'écartent de plus de 3 % → aucune décision ;
  - le prix de Chainlink a plus de 3 h → aucune décision ;
  - la place choisie est celle qui donne le plus de HBAR (V1 contre V2) ;
  - **aucun garde ne compare le pool à l'oracle** (le piège des 47 fois) ;
  - la taille reste sous le maximum par opération.
- **La Sentinelle :** une lecture marquée TEST → une vraie pause du coffre, sur HashScan ; elle ne peut pas relancer (I17) ; elle n'a aucune allocation.
- **Le vendeur de données :** un appel payé → une réponse signée par sa clé, et une ligne « recette » dans `ledger-<agent>` ; son résumé ne dit jamais « *buy* » ni « *sell* ».
- **L'ordre à seuil :** une seule exécution ; rien après la date de fin.
- **(P2) Le feu vert :** I18 (spec S1 § 4.1).
- **L'identité :** un `agentId` par agent ; son `agentWallet` égale le compte de l'agent.

## 7. Ce qu'on dit (et ne dit pas)

- **On dit :**
  - « *Testnet. Not investment advice. Your funds stay in your account: the vault can only pull what the rules allow, and the network refuses the rest.* » ;
  - « *we skip our own check to show the vault's* », pour le refus de la démo ;
  - pourquoi une enclave (DEMO § 4, question 5) : le code qui tourne est celui qu'on a approuvé, son empreinte est sur Hedera, et personne, même l'opérateur, ne lit la stratégie ni ne prend la clé.
- **On ne dit pas :** « rendement », « garanti », « autonome sans limites ».

**Notre position juridique** (ESTIMATED : ce n'est pas un avis juridique ; CRITIQUE § 6 ; R-TYPES § 2.8 ; décision commune du 2/12 au soir). À écrire partout :
- **le réseau de test seulement** ;
- **l'argent et les règles sont ceux de l'utilisateur** ; nous ne gardons rien : l'argent ne quitte son compte que dans les limites de ses allocations ;
- **l'agent exécute les règles que l'utilisateur a écrites ; il ne recommande rien** ;
- **l'IA de l'agent choisit seulement le moment et la taille**, dans les bornes fixées par l'utilisateur ;
- **un feu vert** pour les gros montants (§ 2 quinquies) ;
- **un prix par action**, payé en x402 ; **jamais un pourcentage de l'argent géré** (R-TYPES § 2.8) ;
- « *not investment advice* » ; une page `docs/guarantees.md` ; « *EU analysis only, not legal advice* » dans le README (CRITIQUE M9).

**Pourquoi** (VERIFIED, CRITIQUE § 6) :
- **MiCA** (le règlement européen sur les crypto-actifs) range « l'exécution d'ordres pour le compte de clients » (« *execution of orders for crypto-assets on behalf of clients* ») parmi les services réglementés (article 3, § 1, point 21). Sur le réseau principal, en Europe, un agent hébergé qui achète pour son propriétaire y ressemblerait (ESTIMATED). « *Your rule* » ne l'évite pas ;
- **l'AUP d'Anthropic** (sa politique d'usage, en vigueur depuis le 12/11/2026) classe en « haut risque » une recommandation personnalisée d'acheter ou de vendre des actifs numériques. Elle exclut « *Carrying out a decision a person has already made, or applying a fixed rule, formula, or algorithm where the model exercises no judgment about the individual* ».

**Donc** (OPINION, CRITIQUE I8 et § 6.2) :
- **Claude** (dans Claude Code, par notre MCP) ne fait que **transcrire** la phrase de la personne en règles (`fleet_plan`). La description de l'outil le dit ;
- **la décision de l'agent en ligne est prise par DeepSeek V4.1 Flash, dans l'enclave, pas par Claude.** Le panneau et la page de l'agent l'affichent : « ***AI decision*** *(DeepSeek V4.1 Flash)* ». Ne jamais écrire « *Claude decides your trades* » ;
- dans les textes publics, éviter « *service* », « *we manage* » et « *for you* » à propos de l'argent ; dire « ***rule-bound agents you launch and control*** » ;
- le vendeur de données ne donne que des faits, jamais « *buy* ».

**Au 2e tour : « *Is this investment advice? Is it legal in the EU?* »** La réponse de référence est `../DEMO.md` § 4, question 17 (texte corrigé du 2/12).

**Les phrases interdites en plus** (PLAN § 7.6) : « *on the left* » (dans le terminal) ; « *real-time* » ; « *it alerts you at night* » ; « *the panel protects your money* » ; « *first agent identity on Hedera* » ; « *ERC-8004 is a final standard* » ; « *UCP checkout* » ; « *account abstraction* », « *smart account* » ; « *ERC-7715 permissions* » (comme si on les implémentait) ; « *ERC-8478 compliant* » ; « *yield vault* », « *ERC-4626* » ; « *our sentinel would have saved Bonzo* ».
