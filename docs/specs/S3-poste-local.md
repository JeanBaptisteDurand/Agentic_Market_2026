# Spec S3 — Le poste du développeur : `npx <nom> init`, le pont, le MCP, les portefeuilles, le compteur

> **En une ligne :** un seul paquet npm (`packages/cli`) fait tout côté utilisateur, avec le module Claude Code (`packages/claude-plugin/`, spec S7) :
> - **`init`** branche OpenCode (au format de sa version) et **installe le module Claude Code** (le panneau des agents, le serveur MCP, les compétences) ; il crée un portefeuille plafonné, **complété** et approvisionné ;
> - **`up`** lance le **pont** (une API d'IA locale qui ne parle qu'à des machines vérifiées sur Hedera, et ne paie qu'un `payTo` vérifié), le **MCP** (les outils boutique, compétences et agents ; une fenêtre de confirmation pour chaque dépense de la flotte) et le **compteur de fuites**.

- **Statut :** spec de préparation (1/12/2026), sans code (mis à jour le 2/12 au soir : équipe à 5, panneau des agents, modèles d'agents, standards). Une 1re mise à jour date du 1/12 au soir, après les audits A1 à A5.
- **Couloir :** D, [prénom 4] (PLAN § 3.4), sauf les outils `fleet_*`, qui sont au couloir C, dans `packages/cli/src/mcp/fleet*` (§ 3). **Relecture :** JB pour les paiements, les plafonds et la signature du MCP (règles I1, I11, I16) ; Florent pour le parcours d'`init`, qu'il filme (PLAN § 3.6 et § 5.2).
- **Faits utilisés :**
  - **OpenCode** (VERIFIED le 2/12, R-UI § 2.3, https://opencode.ai/docs/migrate-v1) :
    - les formes **`providers`** (`package: "@opencode/ai/providers/openai-compatible"`, `settings.baseURL`) et **`mcp.servers`** sont **celles d'OpenCode 2** : « *V2 groups servers under `mcp.servers`* » ; « *Rename the singular `provider` map to `providers`* ». **La recherche A3 du 1/12 les attribuait à tort à OpenCode 1.19.6** ;
    - **OpenCode 1.19.6** (`opencode-ai`, 17/11) est toujours la dernière version sur npm (VERIFIED, npm, 2/12). Son format est l'ancien : `provider` (au singulier) avec `options.baseURL`, qu'ArcHive utilisait le 20/11 ; et `mcp`, avec le nom du serveur directement dessous ;
    - **OpenCode 2** s'installe par son propre installateur, **qui remplace la v1** ; la v2.4.3 date du 29/11/2026 ;
    - « *V1 and V2 use the same configuration locations, so do not point V1 at files after converting them to native V2-only shapes* » ;
    - OpenCode affiche les fenêtres de confirmation des serveurs MCP (« *OpenCode shows the request as a form* », VERIFIED, R-UI § 2.1). **Mais OpenCode 2 accepte tout seul une fenêtre sans champ** (le bogue n° 63463, ouvert ; VERIFIED, CRITIQUE I4). D'où le champ obligatoire de la règle I15 (§ 3) ;
  - **Claude Code** :
    - il se règle sans fenêtre interactive (`claude plugin install`, `claude plugin marketplace add`, `claude mcp add`) et accepte une passerelle par `ANTHROPIC_BASE_URL`. RedPill publie un guide officiel, avec les variables (VERIFIED, recherche A3 § 5 et § 7) ;
    - **`claude plugin install <nom> --marketplace <org>/<nom>`** ajoute la place de marché et installe le module **en une commande**, depuis la 2.1.292 (VERIFIED, R-UI § 1.4) ;
    - un module peut porter à la fois le mod (le panneau), le serveur MCP et les compétences ; son serveur MCP s'appelle alors `plugin:<nom>:<nom>` (VERIFIED, R-UI § 1.4) ;
    - les mods se chargent dans une session lancée derrière une passerelle (`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`) depuis la 2.1.290 (VERIFIED, R-UI § 1.3) ;
    - Claude Code affiche les fenêtres de confirmation des serveurs MCP ; un crochet `Elicitation` de l'utilisateur peut y répondre seul (VERIFIED, https://code.claude.com/docs/en/mcp, CRITIQUE I4) ;
    - le 2/12, la voie « *stable* » est la 2.1.331, et la « *latest* » la 2.1.334 (VERIFIED, npm) ;
  - payer en x402 sur Hedera **ne demande aucun HBAR à un compte complet** : le facilitateur (le service qui soumet le paiement) paie les frais (VERIFIED, recherche § 2.1) ;
  - mais **un compte « creux »** (créé par un envoi vers une adresse EVM, sans clé encore enregistrée) **ne peut rien envoyer avant d'avoir payé lui-même une transaction**, qui le complète. Il ne peut donc pas payer en x402 tant qu'il n'est pas complété (VERIFIED, doc de Hedera, recherche A3 § 9) ;
  - un compte creux s'associe tout seul à l'USDC (HIP-904) : le compte `0.0.11654658` a reçu 6 USDC sans aucune association (VERIFIED et COMPUTED, recherche A3 § 9) ;
  - **le robinet de Circle** (20 USDC toutes les 2 h, par adresse et par réseau, avec un captcha) **refuse les adresses `0x…` pour Hedera** : il faut l'identifiant `0.0.x`, et **aucun script ne peut l'appeler** (VERIFIED, recherche A3 § 9) ;
  - le robinet web de Hedera (https://portal.hedera.com/faucet) donne 100 HBAR par destinataire et par 24 h, vers une adresse EVM ou un `0.0.x`, avec un captcha (VERIFIED, recherche A3 § 2.4) ;
  - **le relais JSON-RPC de secours** est Validation Cloud, puis QuickNode, puis thirdweb sans clé (VERIFIED, VERIFS-2 § 1). Chez les deux premiers, **la clé est dans l'adresse** : elle ne va jamais dans le paquet npm (§ 5).

---

## 1. `npx <nom> init` (moins de 2 minutes, du terminal vide au premier appel, par la voie rapide)

1. **Détecter** OpenCode (`opencode --version` : 1.x ou 2.x ?) et Claude Code (`claude --version` : 2.1.292 ou plus ?), puis afficher ce qui est trouvé.
2. **Créer le portefeuille :**
   - une clé secp256k1 dans `~/.config/<nom>/wallet.json`, lisible par le seul propriétaire (0600) ;
   - afficher l'adresse EVM ;
   - **jamais** la clé.
3. **Obtenir ≈ 1 HBAR pour les frais**, au choix :
   - le **robinet web de Hedera** (https://portal.hedera.com/faucet), avec l'adresse EVM copiée : `init` affiche le lien, et l'utilisateur passe le captcha ;
   - ou **notre faucet** (spec S4 § 3), sans captcha, limité.
   - **Ces HBAR sont des frais, pas un revenu** : ils ne changent pas le classement des paiements (spec S4 § 2).
4. **Le compte creux est créé** à la réception, avec son identifiant `0.0.x` : `init` le lit sur le mirror node (le service public qui sert l'historique de Hedera) et l'affiche.
5. **`init` complète le compte** par une 1re transaction payée par le portefeuille (1 tinybar vers lui-même). Sans elle, le premier paiement x402 échouerait. [À VÉRIFIER au test S1, étape 2 : si Hedera refuse un envoi de soi à soi, envoyer 1 tinybar au compte de la plateforme.]
6. **L'USDC, deux voies :**
   - **la voie normale** : l'utilisateur demande **20 USDC sur https://faucet.circle.com** (« Hedera Testnet »), **avec son `0.0.x`** (l'adresse `0x…` est refusée), et passe le captcha. `init` affiche le lien et l'identifiant, puis attend le solde.
     - Ces USDC sont **externes** : l'argent ne vient pas de nous. Les paiements comptent comme **revenus extérieurs** pour nos agents, ce qu'exige le prix Hedera « *Most Profitable Agent* » (« *Payments from your own wallets do not count* », VERIFIED).
   - **la voie rapide** : notre **crédit de démo** (≈ 1 HBAR et 0,50 USDC, spec S4 § 3), en une commande.
     - Il est **compté « nôtre »** : les paiements de cette adresse sont classés « financés par nous » jusqu'au montant donné, et **jamais** comptés comme externes (spec S4 § 2).
7. **Les plafonds**, réglables et affichés :
   - **par appel : 0,20 USDC** ; l'achat d'un paquet de crédit compte comme un appel, et la règle est « **plafond par appel ≥ prix du paquet** » ;
   - **par jour : 1 USDC** ;
   - pour GLM-5.3 (paquet à 0,50 USDC), l'utilisateur **relève le plafond par appel explicitement**.

   Le pont refuse de signer au-delà (I11).
8. **OpenCode :**
   - copie de sauvegarde de sa configuration ;
   - **`init` lit `opencode --version`, et écrit le format de cette version** (R-UI § 2.3 ; PLAN § 9.3) :
     - **en 2.x**, le format d'OpenCode 2 :
       - le fournisseur : `providers.<nom> = {name, env, package: "@opencode/ai/providers/openai-compatible", settings: {baseURL: <le pont local>}, models}`, avec les modèles listés par le pont ;
       - le serveur MCP : `mcp.servers.<nom> = {type: "local", command: ["npx", "<nom>", "mcp"], environment}` ;
     - **en 1.x**, l'ancien format : `provider.<nom>` avec `options.baseURL` ; et `mcp`, avec le nom du serveur directement dessous ;
     - **on ne pointe jamais OpenCode 1 vers un fichier au format 2** (VERIFIED, migrate-v1) ;
     - [À VÉRIFIER au test S4, sur 1.19.6 et sur 2.x] ;
   - **aucune autre modification** ;
   - (P2) en 2.x seulement, le greffon du panneau : `"plugins": ["<nom>-opencode"]` (spec S7 § 12).
9. **Claude Code**, **sans toucher** aux réglages globaux de l'utilisateur :
   - **`init` installe le module Claude Code `<nom>`** : le mod (le panneau), le serveur MCP et les compétences, en un seul module (spec S7 § 3.3 ; R-UI § 1.4). **Il remplace `claude mcp add`** : le module porte déjà le serveur MCP, et l'ajouter deux fois doublerait les outils.
     - Claude Code 2.1.292 ou plus : `claude plugin install <nom> --marketplace <org>/<nom>` ;
     - plus ancien : `claude plugin marketplace add <org>/<nom>`, puis `claude plugin install <nom>@<place>` ;
     - la ligne du README épingle une étiquette git, `<org>/<nom>#v0.x`, posée au gel de samedi 23 h (CRITIQUE I5 ; OPINION) [À VÉRIFIER au test S8 : `--marketplace` accepte-t-il `#ref` ?] ;
   - il conseille ensuite : « *in an open session, type /reload-plugins* » (ou relancer Claude Code), et, une fois, `/tui fullscreen` pour le volet sur le côté ;
   - pour l'IA privée (tranche 7), **une commande à part**, `<nom> claude`. Elle lance Claude Code avec les variables du guide de RedPill (VERIFIED, recherche A3 § 5), **avec l'adresse du pont à la place de celle de RedPill**. Le module et son panneau se chargent aussi dans cette session (Claude Code 2.1.290 ou plus, VERIFIED, R-UI § 1.3) :
     - `ANTHROPIC_BASE_URL=http://127.0.0.1:<port>` (le pont, sans `/v1`) ;
     - `ANTHROPIC_AUTH_TOKEN=<jeton local créé par init>`, et `ANTHROPIC_API_KEY` vide : la clé de RedPill reste dans la passerelle ;
     - `ANTHROPIC_MODEL=<le modèle choisi>` et `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1` ;
     - en cas d'erreur 400 : `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1`.
10. **Les preuves, avant de rendre la main :**
    - « *Gateway machine verified on Hedera ✓* », avec le lien HashScan de l'admission (en route C : « *…verified, proof public on Hedera ✓* », `../DEMO.md` § 1) ;
    - « *GPU link verified ✓* » (ou « ✗ », jamais caché) ;
    - le solde, et sa provenance (externe ou crédit de démo).
11. **Dire quoi faire ensuite :** `npx <nom> up`, puis utiliser OpenCode comme d'habitude ; dans Claude Code, `/<nom>` ouvre le panneau des agents.

**Les tests :**
- un conteneur Linux propre et un Mac propre ;
- `init` deux fois de suite ne casse rien ;
- `init --dry-run` affiche le plan sans rien écrire, **avec les deux formats d'OpenCode** ;
- **un compte creux jamais utilisé ne peut pas payer en x402 ; après la 1re transaction d'`init`, il paie** (test S1, étape 2) ;
- la voie normale de bout en bout (robinet de Circle avec le `0.0.x`), puis une tâche OpenCode ;
- **le format d'OpenCode** : `init` écrit le format 2 pour OpenCode 2.x, et l'ancien format pour 1.19.6 ; les deux démarrent ;
- **le module Claude Code** : il s'installe sans question ; après `/reload-plugins`, `/<nom>` ouvre le volet ; les outils `fleet_*` et `skill_*` n'apparaissent qu'une fois (spec S7 § 13).

## 2. Le pont (`<nom> up`, sur 127.0.0.1)

**Les points d'entrée :**
- `/v1/models` et `/v1/chat/completions` (format OpenAI, avec le flux continu) ;
- `/v1/messages` (format d'Anthropic, tranche 7) : relayé, chiffré, vers `/v1/messages` de la passerelle (spec S2 § 2), elle-même relayée vers la même route de RedPill. Repli : `claude-code-router` public devant le pont (test S6).

**Au début de chaque session (et toutes les 10 min) :**
1. Lire dans `EnclaveRegistry`, par le relais JSON-RPC réglable : `isAdmitted(passerelle, "inference")`. **Non → refus, aucun octet envoyé (I1).**
   - Le pont tourne **sur le poste de l'utilisateur** : il lit Hashio par défaut, puis `https://296.rpc.thirdweb.com` (sans clé) ; jamais une adresse qui porte notre clé (§ 5).
2. Lire la clé HPKE admise de la passerelle (sur la chaîne, pas celle que la passerelle annonce).
3. Lire `/model-attestation` de la passerelle (la vérification du GPU du fournisseur) et en vérifier la signature par la clé admise.

**Pour chaque requête :**
1. **Le crédit :**
   - le pont s'assure d'un **crédit** chez la passerelle. Le premier appel achète un paquet par x402 (`POST /v1/credits`) : **0,15 USDC les 10 requêtes avec DeepSeek V4.1 Flash**, le modèle par défaut ; 0,50 USDC avec GLM-5.3, en option. Ces prix ont une marge sur le coût du modèle (spec S2 § 2). L'achat reste dans les plafonds (§ 1, étape 7) ;
   - pourquoi un paquet :
     - sur Hedera, x402 n'a qu'un **prix fixe par appel** (pas de « jusqu'à », VERIFIED) ;
     - un règlement prend quelques secondes ;
     - Blocky402 testnet laisse passer **≈ 50 appels payés par minute** pour toute la passerelle (COMPUTED, recherche A3 § 8).
2. Chiffrer le corps de la requête (HPKE) pour la clé admise.
3. Envoyer.
4. Recevoir la réponse et son **reçu**.
5. Vérifier la signature du reçu (la clé admise) ; le garder dans `~/.config/<nom>/receipts.jsonl`.
6. Mettre à jour le compteur.

**Avant chaque paiement : vérifier le `payTo` (règle I16)** (P1 ; 1 à 2 h, ESTIMATED ; R-ERC § 3.1, point 2 ; l'idée d'ERC-8478, un brouillon de standard ; décision commune du 2/12 au soir) :
- le pont (et `skill_run` du MCP, § 3) lit le `payTo` de la réponse 402, c'est-à-dire le compte à qui l'on paie ;
- il vérifie que c'est une clé **admise maintenant** dans `EnclaveRegistry`, pour le rôle attendu : `inference` pour la passerelle, `skill:<id>` pour une compétence (spec S1 § 1) ;
- **et** que c'est l'**`agentWallet`** de l'identité ERC-8004 de cette machine, dans le registre d'identité `0x8004A818BFB912233c491871b3d84c89A494BD9e` (spec S2 § 1) ;
- sinon : **refus, rien de signé**, avec une erreur claire ;
- **le test :** un `payTo` changé d'un seul caractère est refusé avant toute signature ;
- **la phrase** (seulement si c'est fait) : « *Before paying, our bridge checks that the x402 payTo is the agent wallet of an admitted machine. A swapped address is refused before anything is signed.* » (R-ERC § 3.5) ; jamais « *ERC-8478 compliant* » (PLAN § 7.6).

**Les limites :**
- requête de 1 Mo au plus ;
- en cas d'échec de la passerelle, **pas de bascule silencieuse** vers un autre fournisseur : une erreur claire ;
- **pas de fenêtre de confirmation** pour les paiements du pont : il reste sous les plafonds I11 (la règle I15 ne vise que la flotte, § 3).

## 3. Le MCP local (`<nom> mcp`, en stdio)

| Outil | Ce qu'il fait | Tranche |
|---|---|---|
| `skill_search(texte)` | cherche dans `SkillRegistry` et l'annuaire HCS-2 ; rend le nom, le résumé (filtré), le prix, le statut, les notes | 3 |
| `skill_add(id)` | lit l'entrée sur la chaîne, télécharge le paquet, **vérifie l'empreinte (I5)**, **génère** le `SKILL.md` (I4), l'installe pour Claude Code et OpenCode. **Selon le statut :** `verified` → installe ; **`flagged` → n'installe qu'après une confirmation explicite, avec le rapport affiché** ; `pending`, `rejected` ou `revoked` → refus | 3 |
| `skill_run(id, fichiers, consigne)` | vérifie la machine de la compétence sur Hedera ; chiffre et envoie les fichiers ; **vérifie le `payTo` (I16, § 2)** ; paie en x402 (prix fixe, dans les plafonds I11, **sans fenêtre**) ; vérifie le reçu ; écrit le résultat | 3 |
| `skill_rate(id, note)` | envoie le vote avec le reçu (`ReceiptVotes`) | 6 |
| `store_publish(dossier)` | pour un créateur : envoie son dépôt au vérificateur, qui construit l'image depuis la source (spec S5 § 8), puis `publish` | 3–4 |
| `wallet_status()` | solde, plafonds, dépenses du jour, derniers reçus | 2 |
| `proofs()` | les machines utilisées, leurs liens d'admission, l'état du maillon GPU | 2 |
| `fleet_list()` (nouveau) | la liste des agents du propriétaire (lue dans `agents.json`), son compte **public**, les lancements en cours (le contrat des champs : spec S7 § 8.1) ; **ne signe rien** ; c'est l'outil que le panneau appelle d'abord | 5, 9 |
| `fleet_plan(consigne)` (nouveau) | **transcrit** la phrase en règles chiffrées et en budget total (USDC de SaucerSwap, USDC de Circle, HBAR), et rend un **brouillon** avec son id ; **ne signe rien** ; **ne recommande rien** : ni quoi acheter, ni combien. Si la personne le demande, il répond que nous ne recommandons rien (CRITIQUE I8 ; spec S6 § 7) | 5, 9 |
| `fleet_launch(idDuBrouillon)` | **ouvre la fenêtre de confirmation (I15)** : les règles, **le budget total**, et le champ obligatoire ; puis, **avec le portefeuille propriétaire** (ci-dessous) : crée le coffre et ses **deux allocations**, crée `orders-<agent>` et y publie le JSON des règles (`set-rules`), fait naître l'agent chez l'hôte, lui envoie ses HBAR, enregistre sa clé dans le coffre, et l'écrit dans `agents.json`. L'ordre exact est dans la spec S6 § 4 | 5 |
| `fleet_status`, `fleet_logs` | lit le coffre et le journal HCS de l'agent ; `fleet_logs` rend les raisons **filtrées** (200 caractères au plus, spec S1 § 5) | 5 |
| `fleet_pause`, `fleet_stop` | écrit l'ordre sur le fil `orders-<agent>` **et** appelle `pause` ou `kill` sur le coffre ; `fleet_stop` propose aussi de remettre les deux allocations à 0 (une case, décochée par défaut) ; ni l'un ni l'autre n'est une dépense : pas de fenêtre I15 | 5 |
| `fleet_resume(agent)` (nouveau) | l'ordre `resume` sur `orders-<agent>`, et `unpause()` du coffre ; sans fenêtre : le budget reste celui déjà accepté | 5, 9 |
| `fleet_topup(agent, montants)` (nouveau) | **ouvre la fenêtre I15** (les montants et les nouveaux totaux), puis relève une allocation (HIP-336) et/ou envoie des HBAR au compte de l'agent | 5, 9 |
| `fleet_test_vault(montant)` | **pour la démo du refus** : **ouvre la fenêtre I15** (« *This will try to spend 200 USDC; the vault should refuse* ») ; écrit l'ordre `test-vault` ; l'hôte fait signer par la **clé de l'agent** une dépense au-delà des règles (par défaut un `swap` de 200 USDC de SaucerSwap), **sans** son contrôle local ; le coffre refuse sur la chaîne ; l'outil rend le lien HashScan (spec S6 § 5) | 5 |
| `fleet_test_sentinel(agent)` (P1) | donne à la Sentinelle **une fausse lecture, marquée TEST** ; la pause qu'elle déclenche, elle, est vraie sur HashScan (spec S6 § 2 bis) ; ce n'est pas une dépense | 5 |
| `fleet_approve(id)` (P2) | le feu vert : **ouvre la fenêtre I15** (le montant de la demande), puis signe `approve(id)` sur le coffre (spec S1 § 4.1 ; spec S6 § 2 quinquies) | 5 |

**Les deux portefeuilles :**
- **le portefeuille d'`init`** (`~/.config/<nom>/wallet.json`) : de l'USDC de Circle, plafonné (0,20 par appel, 1 par jour). Il paie l'IA et les compétences ;
- **le portefeuille propriétaire** (`~/.config/<nom>/owner.json`), **séparé** : les outils `fleet_*` ne signent **jamais** avec le portefeuille d'`init`. Il détient :
  - des HBAR (la création du coffre, les allocations, le fil `orders-<agent>`, les HBAR de l'agent) ;
  - de l'USDC de SaucerSwap `0.0.5449` (les échanges) ;
  - de l'USDC de Circle (`topUp`, l'IA de l'agent).
  - Le budget total est montré pour accord avant chaque `fleet_launch`. Pour la démo, c'est le compte propriétaire de Florent.

**La règle I15 : la confirmation des dépenses de la flotte** (`../ARCHITECTURE.md` § 4 ; spec S7 § 10.2 ; CRITIQUE I4 ; décision commune du 2/12 au soir) :
- **elle ne vaut que pour les dépenses de la flotte** : `fleet_launch`, `fleet_topup`, `fleet_test_vault` et, en P2, `fleet_approve` ;
- le MCP ouvre une **fenêtre de confirmation** (une élicitation : un formulaire que le serveur MCP ouvre chez l'utilisateur pendant l'appel) avec **au moins un champ obligatoire** : taper le budget total, ou cocher « *I confirm* », non coché par défaut. Le choix entre les deux : D, par défaut, à confirmer par JB ;
- **sans le champ, avec une valeur fausse, refusée ou vide : rien n'est signé** ;
- **si l'hôte (Claude Code, OpenCode) ne sait pas afficher la fenêtre, le MCP refuse la dépense de la flotte**, et le dit ;
- **pourquoi le champ :** OpenCode 2 accepte tout seul une fenêtre sans champ, sans la montrer (bogue n° 63463, ouvert le 12/11/2026 ; correctif n° 63469 non fusionné ; VERIFIED, CRITIQUE I4). OpenCode 1.19.6 : [À VÉRIFIER au test S4] ;
- **`skill_run` et le pont n'ouvrent pas de fenêtre** : ils restent sous les plafonds I11 (0,20 USDC par appel, 1 USDC par jour). Sinon, la boutique serait bloquée dans tout hôte sans élicitation ;
- **un bouton du panneau et un appel du modèle passent par la même règle** : le MCP ne fait aucune différence entre eux. Si la fenêtre ne s'affiche pas pour un appel du mod : spec S7 § 10.2 [À VÉRIFIER au test S8] ;
- **au 2e tour,** on ne dit pas « *only a human can answer* » : un crochet `Elicitation` peut répondre seul. On dit : « *a human confirms in a dialog, and the vault and the network cap the spend anyway* ».

**Les outils pour le panneau** (spec S7 § 6 et § 9) : le mod appelle, par `$.mcp.call` et sans question de permission, `fleet_list`, `fleet_pause`, `fleet_resume`, `fleet_stop`, `fleet_topup`, `fleet_logs`, `fleet_test_vault` et, en P2, `fleet_approve`. Il ne reçoit que des données publiques : jamais une clé, jamais le contenu d'`owner.json`.

**Le registre local `~/.config/<nom>/agents.json`** (R-UI § 5.2) : la liste des agents du propriétaire (l'id, le compte de l'agent, le coffre, les fils `journal` et `orders`, le hash des règles, le modèle, la date de naissance). **Écrit par `fleet_launch`, lu par le MCP seul**, jamais par le mod.

**Qui écrit quoi** (PLAN § 3.6 ; CRITIQUE § 7.2) :
- le serveur MCP, son index (la liste des outils inscrits) et l'aide commune pour la fenêtre de confirmation : couloir D, dans `packages/cli/` ;
- les outils `fleet_*` : couloir C, dans `packages/cli/src/mcp/fleet*` ;
- C envoie à D la liste de ses outils, et D les inscrit dans l'index.

**La règle d'écriture :** les descriptions des outils sont **écrites par nous**. Aucun texte d'un créateur n'y entre, sauf le résumé filtré.

**La rupture assumée avec ArcHive :** ce MCP **signe** des paiements : avec le portefeuille plafonné, et, pour la flotte, avec le portefeuille propriétaire, après la fenêtre de confirmation (I15). On le dit dans le README, avec les plafonds.

## 4. Le compteur de fuites

- **Ce qu'il compte**, avant chiffrement, sur tout ce qui passe par le pont et le MCP :
  - les octets ;
  - les fichiers du dépôt reconnus (en local, ligne par ligne : voir les pièges ci-dessous) ;
  - les secrets reconnus (règles de `gitleaks`, en local).
- **Par destination**, deux colonnes : « chiffré vers une machine vérifiée » et « **en clair vers une machine non vérifiée** ». La seconde doit rester à 0.
- **L'affichage :**
  - une ligne fixe dans le terminal de `up` ;
  - `npx <nom> leaks` ouvre une page locale avec le détail ;
  - **un petit JSON local, en lecture seule**, servi par le pont sur `http://127.0.0.1:<port>` : le compteur, et la dépense du jour du portefeuille d'`init`. **La bande du module Claude Code le lit** (spec S7 § 4.7 et § 8). Il ne contient aucune clé, ni aucun contenu de requête.
- **Qui :** le compteur, mode mesure compris, est au couloir D (`packages/cli/`) ; E s'en sert pour la mesure (PLAN § 3.5).
- **Le mode mesure** (`npx <nom> leaks measure --upstream <url>`) :
  - un relais de journalisation devant le fournisseur habituel (Anthropic ou OpenAI) ;
  - il écrit chaque corps de requête dans un dossier local, puis passe `gitleaks` dessus ;
  - **il ne garde jamais les en-têtes** (la clé d'API y passe) ;
  - il sert à la mesure « avant » de `../SUBMISSION.md` § 5, **sur nos dépôts choisis seulement**.
- **Le protocole de la mesure, figé mercredi** (sans code) :
  - l'agent et sa version, le modèle, le fournisseur, les permissions ;
  - une clé d'API avec un plafond de dépense, ou l'abonnement (à essayer jeudi) ;
  - un utilisateur macOS ou un conteneur propre, sans `CLAUDE.md`, `AGENTS.md`, MCP ni lanceur `opencode-arc` d'ArcHive ;
  - le même couple agent et modèle pour le côté gauche de « *same skill, two outcomes* » ;
  - les propositions d'A2 (5 dépôts, la tâche, les rushes) sont dans `../research/PROPOSITIONS-mesure-et-rushes-2026-12-01.md` ; **Florent choisit**.
- **Les pièges du comptage** (propositions d'A2, § 1.7, OPINION) :
  - un agent envoie souvent des **extraits**, avec des numéros de ligne : l'empreinte du fichier entier ne les reconnaît pas. Comparer **ligne par ligne**, par exemple par suites de 3 lignes ;
  - l'historique repart à chaque tour : publier **deux chiffres**, les octets au total et le contenu **distinct** du dépôt qui est parti ;
  - les corps sont du JSON : les **décoder** avant `gitleaks` ;
  - classer à part : « vrai secret » (seulement dans le dépôt fabriqué), « clé de test », « valeur d'exemple ».
- **L'honnêteté :** le texte de la page dit que nos machines **reçoivent** aussi le contenu ; ce qui change, c'est qu'elles sont vérifiées, et que le second maillon l'est aussi.

## 5. Le paquet

- **Le nom npm** est vérifié libre avant jeudi (`../AVANT-JEUDI.md`). Repli : `npx github:<org>/<nom>`.
- **Qui publie sur npm** (CRITIQUE I5, OPINION) : la CI, en « *trusted publishing* » (publier sans jeton à garder) ; ou bien D devient membre de l'organisation npm. Décision de JB. La version finale est posée au gel de samedi 23 h, avec l'étiquette git du module.
- **Node 24 LTS** (24.23.0 le 2/12 ; la 26 est devenue la LTS active ; VERIFIED, https://nodejs.org/dist/index.json) ou 22. Node 25 n'est plus supporté.
- **Les dépendances**, **toutes publiques**, versions épinglées jeudi :
  - SDK Hedera (`@hiero-ledger/sdk`) ;
  - paquets x402 : `@x402/core`, `@x402/fetch`, `@x402/hedera` (**2.33.0**, sortie le 1/12 ; VERIFIED, R-ERC) ;
  - viem (lectures EVM), HPKE ;
  - SDK MCP : `@modelcontextprotocol/sdk` **1.32.2** (VERIFIED, npm, 2/12).
- **Le module Claude Code** est un dossier à part du dépôt, `packages/claude-plugin/`, listé par `.claude-plugin/marketplace.json` à la racine (spec S7 § 3.1). Il déclare le serveur MCP de ce paquet (`npx <nom> mcp`).
- **Le relais JSON-RPC** est un réglage :
  - le pont et le MCP tournent **sur le poste de l'utilisateur**, et le paquet npm est public. Ils ne portent donc **jamais** une adresse avec notre clé : chez Validation Cloud et QuickNode, la clé est dans l'adresse, et une adresse avec clé ne doit jamais aller dans le paquet npm (VERIFIED, VERIFS-2 § 1.4) ;
  - par défaut : Hashio, puis `https://296.rpc.thirdweb.com` (sans clé). L'utilisateur peut régler son propre relais ;
  - VERIFS-2 § 1.4 range « le pont » parmi les usages côté serveur. Or le pont tourne chez l'utilisateur, et la même note interdit toute adresse avec clé dans le paquet npm : on applique l'interdiction (OPINION).
- **La configuration** est dans `~/.config/<nom>/` : les deux portefeuilles, les plafonds, les reçus, le journal du compteur, et `agents.json` (le registre local des agents, § 3).
