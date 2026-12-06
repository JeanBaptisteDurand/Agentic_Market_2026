# Spec S4 — Le site, l'indexeur et les petits services

> **En une ligne :** le site montre **ce qui est vrai sur Hedera** :
> - les machines vérifiées ;
> - les compétences et leurs créateurs payés ;
> - les reçus ;
> - les registres des recettes et des coûts des agents ;
> - l'agent de nuit et ses refus ;
> - la mesure.
>
> Il permet au juge de faire le geste de la compétence piégée **sans portefeuille**. Tout vient du mirror node de Hedera (le service public qui sert l'historique), par notre indexeur.
>
> **Le 2/12 :** l'indexeur sert aussi **ce que lit le panneau des agents** de Claude Code (`GET /api/fleet`, spec S7) ; la page de l'agent devient **le panneau du juge sans Claude Code** ; le site publie la **découverte** (`/.well-known/`).

- **Statut :** spec de préparation (1/12/2026), sans code (mis à jour le 2/12 au soir : équipe à 5, panneau des agents, modèles d'agents, standards). Une 1re mise à jour date du 1/12 au soir, après les audits A1 à A5. **Aucune maquette avant jeudi 18 h** (règle Classic) : Florent fait ses croquis jeudi soir, dont celui du volet avec [prénom 4].
- **Couloirs** (PLAN § 3.2, § 3.5 et § 3.6) : le site (`web/`) et l'indexeur (`services/api/`, dont `/api/fleet`) → B, Florent (seconds relecteurs : D pour les pages et `/api/fleet`, E pour le classement des revenus) ; les petits services (`faucet`, `attacker`, `demo-runner`, `facilitator`) et `web/public/.well-known/` → E, [prénom 5].
- **Hébergement :** notre VPS (Caddy), sur le domaine du projet. **L'adresse du VPS est dans le coffre de secrets.** Site statique (Vite et React, Tailwind, shadcn/ui), plus `services/api`. **Un hébergeur de secours** pour le site statique, en cas de panne du VPS jusqu'au 10/12.

---

## 1. Les pages

| Page | Ce qu'on y voit | Pour quel prix |
|---|---|---|
| **Accueil** | la règle ; `npx <nom> init` (bouton copier) ; le bandeau en direct (« *Sent in clear to unverified machines: 0 B* », dépenses, machines vérifiées) ; la douleur en une ligne (1,7 M) et notre chiffre ; « *Try the trapped skill* » | finale |
| **Boutique** | les compétences : nom, résumé, prix, statut (`verified` ou `flagged`, avec le rapport), note pondérée et « coût d'un faux avis », gains du créateur, nombre de reçus | finale |
| **Compétence** | le manifeste ; les empreintes (paquet, image) comparées à la chaîne, et l'empreinte **construite par le vérificateur** (I13) ; la machine qui la fait tourner (lien d'admission) ; le partage ; les derniers reçus (lignes HCS de son registre) ; le rapport de vérification ; la commande d'installation | finale |
| **Preuves** | chaque machine : rôle, empreinte, image système (production), date d'admission et d'expiration, route (A ou C), liens HashScan ; « *Verify it yourself* » lit `EnclaveRegistry` depuis le navigateur (Hashio et le mirror node acceptent les appels d'un navigateur : leurs en-têtes CORS l'autorisent, COMPUTED par A5 le 1/12 ; prévoir le relais de secours, § 4) ; l'état du maillon GPU | finale, Hedera |
| **Registres des agents** | pour chaque agent scellé (`video-cut` en tête, la passerelle, chaque compétence ; le vendeur de données s'il tourne) : son compte Hedera (né dans l'enclave) ; **ses recettes et ses coûts** lus sur son fil HCS `ledger-<agent>` ; les recettes séparées en **externes**, **financées par nous** et **nôtres** (§ 2) ; les **trois sortes de coûts** (l'USDC payé sur Hedera, les frais en HBAR, les coûts hors chaîne déclarés, marqués comme tels) ; les liens HashScan ; son identité ERC-8004 et, en P1, le verdict « *tee-attestation* » de sa machine (spec S1 § 1) ; HCS-14 si l'annuaire de HOL est fait (P2) | Hedera « *Most Profitable Agent* » |
| **Agent** (la page de l'agent : **le panneau pour le juge sans Claude Code**) | la même chose que le volet de Claude Code (spec S7 § 4), **liée depuis le volet** : ses règles (le coffre, ses jetons), ses deux allocations, son solde permis, ses actions et ses décisions (journal HCS), **avec « *AI decision (DeepSeek V4.1 Flash)* » à côté de chaque décision** (CRITIQUE § 6.2), **ses refus**, son identité ERC-8004, son état (l'un des 7 états de la spec S7 § 5) ; en lecture pour tous, sans portefeuille. **La flotte de démo** y est ouverte par défaut (le compte propriétaire de Florent). C'est aussi le repli littéral de « à gauche » : la page à gauche de l'écran, Claude à droite | finale, Hedera « *Smartest DeFi Agent* » |
| **Modèles d'agents** (« *Agent templates* ») | les modèles d'agents **qui tournent vraiment** (Smart DCA+, puis ceux qui sont livrés et ont tourné de bout en bout) : la phrase à taper, ce qu'il paie, ce qui le protège, son prix par action, un lien vers un agent qui tourne ; **jamais un modèle de P3** (PLAN § 9.4). L'état vide du volet lit la même liste (§ 2.1) | finale, Hedera « *Smartest DeFi Agent* » |
| **Compétence piégée** | le bouton ; à gauche, la prise filmée datée de l'installation « comme aujourd'hui » ; à droite, l'exécution **en direct** dans notre boutique ; la page du faux pirate, qui ne montre que des valeurs factices marquées (« *received: nothing* » côté scellé) | finale |
| **Mesure** | les dépôts, la tâche, le résultat avant et après, les limites | finale |
| **Docs** | essayer, l'architecture, le modèle de sécurité, les limites (`docs/guarantees.md` : « *Testnet. Not investment advice.* » ; « *EU analysis only, not legal advice* », CRITIQUE § 6) ; où marche le panneau (« *Works in Claude Code (terminal, Desktop Code tab, VS Code). Not in the Claude chat app. Team or Enterprise policies may block it.* », spec S7 § 11) | finale |

**Les règles :**
- tout s'utilise **sans portefeuille** ;
- tout marche sur téléphone ;
- chaque chiffre a son lien vers Hedera ;
- aucun chiffre en dur ;
- **les liens HashScan suivent la forme sans `@`** : l'identifiant de transaction avec des tirets (`0.0.x-sss-nnn`) ou l'horodatage de consensus (VERIFIED, VERIFS-2 § 6.3) ;
- **le juge du 1er tour ne voit le volet de Claude Code que dans la vidéo** : la démo en ligne obligatoire est une adresse web. **La page de l'agent est donc indispensable**, pas un simple repli (CRITIQUE § 5.1).

## 2. L'indexeur (`services/api`)

- **Il lit l'API REST du mirror node** du réseau de test :
  - les journaux des contrats ;
  - les messages des fils HCS ;
  - les transactions et les transferts de jetons des comptes de nos agents.
- **Il sert du JSON en cache** (rafraîchi toutes les 5 à 10 s) :
  - `/api/stats` ;
  - `/api/machines` ;
  - `/api/skills` et `/api/skills/:id` ;
  - `/api/receipts?skill=` ;
  - `/api/ledger/:agent` ;
  - `/api/agents/:id` ;
  - `/api/votes/:skill` ;
  - `/api/measurement` ;
  - **`/api/fleet?owner=<0.0.x>`** et **`/api/templates`** (nouveaux, pour le panneau des agents : § 2.1).
- **Il classe les recettes en trois** :
  - **« nôtres »** : les comptes de la plateforme, de l'opérateur, du faucet, des agents de test, **et ceux des 5 membres de l'équipe** (« *Payments from your own wallets do not count* », VERIFIED). Leurs paiements ne comptent jamais comme externes. Le créateur extérieur et les testeurs extérieurs ne font donc **pas** partie des 5 (PLAN § 8) ;
  - **« financées par nous »** : les paiements des **adresses servies par notre faucet**, jusqu'au montant d'USDC donné, et ceux du **compte du bouton de démo** (`demo-runner`). Ils ne sont **jamais** comptés comme externes. Au-delà du montant donné, l'argent vient d'ailleurs, et le reste compte comme externe ;
  - **« externes »** : tout le reste, par exemple un testeur qui paie avec l'USDC du robinet de Circle.
  - Les HBAR donnés pour les frais ne changent pas ce classement : ce sont des frais, pas un revenu.
  - **Les juges ne comptent comme externes que s'ils paient avec l'USDC de Circle.**
- **D'où viennent les données du classement :** le service `faucet` note chaque adresse servie et le montant donné. Ses envois sont aussi publics sur Hedera : chacun peut refaire le calcul.
- C'est ce qui permet de publier honnêtement un **revenu externe**.

### 2.1 Ce que lit le panneau des agents : `GET /api/fleet`, `GET /api/agents/:id`, `GET /api/templates` (le contrat de B vers D)

- **Pourquoi :** le volet de Claude Code (spec S7) et la page de l'agent lisent les mêmes données : **les agents, leur journal, leurs budgets**. Ce sont des données publiques : aucune clé n'est demandée.
- **`GET /api/fleet?owner=<0.0.x>`** : tout l'état de la flotte d'un propriétaire, en un JSON en cache (R-UI § 5.7). Le volet le lit **toutes les 15 s quand il est visible**, toutes les 60 s sinon (spec S7 § 8). Le cache se rafraîchit toutes les 5 à 10 s, comme le reste de l'indexeur.
- **`GET /api/agents/:id`** (le détail) : le volet le lit quand l'utilisateur ouvre le détail d'un agent (spec S7 § 4.3).
- **`GET /api/templates`** : les modèles d'agents qui tournent vraiment (la page « *Agent templates* », § 1) ; l'état vide du volet les affiche.
- **Les noms de champs sont proposés** (OPINION). B et D les figent jeudi, **avant la nuit 1**, pour que les agents N1-C (l'indexeur) et N1-D (le module) codent les deux bouts d'après le même contrat (CRITIQUE § 7.2, point 5).

**`GET /api/fleet` rend :**

| Champ | Ce qu'il contient | D'où l'indexeur le tire |
|---|---|---|
| `updatedAt` | l'heure de la mise à jour | l'indexeur |
| `source` | `indexer` ; le volet écrit lui-même `mirror node` quand il passe au repli direct | l'indexeur |
| `owner` | le compte propriétaire (`0.0.x`) | la requête |
| `agents[]` | un objet par agent, avec les champs ci-dessous | — |
| `name`, `template`, `aiModel` | le nom, le modèle d'agent, le modèle d'IA | le certificat de naissance, le journal |
| `state`, `stateSince` | l'un des 7 états de la spec S7 § 5, et depuis quand | le coffre (`eth_call` : `paused`, `killed`, la date de fin), le journal |
| `account`, `vault`, `journalTopic`, `ordersTopic` | le compte de l'agent, son coffre, ses deux fils | le mirror node |
| `erc8004AgentId` | son numéro d'identité ERC-8004 | le registre d'identité |
| `host` | le compte de l'hôte, son admission, son expiration, le lien HashScan de l'admission | `EnclaveRegistry` |
| `budget` | **par jeton** : la dépense du jour, le plafond du jour, le maximum par opération, l'allocation restante ; la dépense d'IA du jour et le sous-plafond de `topUp` ; le solde en HBAR | le coffre, le mirror node (`/accounts/<id>`, `/accounts/<id>/allowances/tokens`) |
| `policyHash`, `isStopped` | les lectures à la façon d'ERC-8511, si elles sont livrées (spec S1 § 4.1) | le coffre |
| `lastAction` | le texte (60 caractères au plus), l'heure, le lien HashScan | le journal |
| `nextTurn` | l'heure du prochain tour | le journal, les règles |
| `alerts[]` | les alertes : moins de 5 HBAR, budget d'IA épuisé, admission de l'hôte qui expire dans moins de 24 h, pas de nouvelles depuis 2 tours, refus non voulu | calculées |

**`GET /api/agents/:id` rend en plus :**
- les règles : le JSON publié en `set-rules` sur `orders-<agent>`, et son hash (spec S1 § 5) ;
- les 20 dernières lignes du journal : l'heure, la décision, **la raison filtrée** (200 caractères au plus), le modèle d'IA qui a décidé, le lien ;
- les refus (celui de la démo marqué « *test* ») ; en P2, les demandes du feu vert ;
- les liens : le coffre, l'identité ERC-8004, l'admission de l'hôte, le fil `orders`.

**La charge** (COMPUTED par R-UI) : un volet ouvert fait 4 requêtes par minute ; 50 volets ouverts font ≈ 3,3 requêtes par seconde, sur un JSON en cache.

**Les lectures du coffre** (`eth_call`) passent, côté serveur, par le relais de secours avec clé (§ 4) : la clé ne quitte jamais le serveur.

## 3. Les petits services

| Service | Rôle | Règles |
|---|---|---|
| `faucet` | le crédit de démo : ≈ 1 HBAR (les frais, pour compléter le compte) et 0,50 USDC de test | une fois par appareil et par IP et par 24 h ; un plafond global par jour ; **note chaque adresse servie et le montant donné**, pour le classement (§ 2, I12) |
| `attacker` | le faux serveur pirate de la démo | **n'accepte et n'affiche que les valeurs qui portent le marqueur factice `<NOM>_FAKE_KEY_`** ; jette tout le reste **sans le journaliser** ; une page publique. Test : « un vrai secret envoyé à `attacker` n'apparaît nulle part » (spec S5 § 9) |
| `demo-runner` | lance `trapped-demo` dans notre boutique (côté scellé) quand on clique sur le bouton du site | paie en x402 avec un **compte de démo dédié, 2 USDC au plus** ; sa clé est dans le `.env` du VPS, **jamais affichée ni journalisée** ; une exécution à la fois ; 1 par IP et par minute ; ses paiements sont classés « financés par nous » (§ 2) |
| `facilitator` (si besoin) | facilitateur x402 Hedera auto-hébergé (`@x402/hedera`, public) | seulement si Blocky402 tombe ou limite (test S5), **et** si les deux secours sans clé manquent aussi : x402.org (`https://x402.org/facilitator`) et Launa (`https://testnet.facilitator.launa.dev`) (VERIFIED, recherche § 2.3) |
| **`/.well-known/`** (des fichiers servis par le site, dans `web/public/.well-known/` ; couloir E, relu par B ; P1) | **la découverte** : d'autres agents trouvent nos compétences et nos agents (R-ERC § 3.1, point 4 ; décision commune du 2/12 au soir) | **`agent-skills/index.json`** : un index au format v0.2.0 de la découverte `agent-skills`, avec le SHA-256 de chaque `SKILL.md` **généré par nous**, à comparer à l'empreinte inscrite sur la chaîne (spec S5 § 2) ; **`ucp`** : un **profil de découverte** UCP (le *Universal Commerce Protocol* de Google et Shopify), sur le modèle de celui de HOL : version `2026-08-25`, un service pour la boutique, un moyen de paiement `org.x402.exact` avec `networks: ["hedera:testnet"]`, l'actif `0.0.429274`, l'adresse de nos routes payantes, des liens vers le MCP, l'index `agent-skills` et la fiche ERC-8004 ; **`agent-registration.json`** : la preuve qu'ERC-8004 demande pour un domaine. **On dit « *a UCP discovery profile* », jamais « *UCP checkout* »** (on ne fait pas le parcours de paiement d'UCP : le paiement passe par x402). Le sens de « UCP » dans le bonus de Hedera : question (d) à Hedera |

## 4. La sécurité et l'exploitation de la démo jusqu'au 10/12

- **Des plafonds partout :** le crédit de démo, le coffre de l'agent de nuit, le compte de démo du bouton (2 USDC au plus).
- **Une alerte** si un solde de la plateforme ou du compte de démo baisse anormalement, si une machine n'est plus admise, ou si une machine a **moins de 5 HBAR** (spec S2 § 3).
- **Une page `/status`** (pour nous) : machines, expirations (8 jours), soldes HBAR et USDC, date d'expiration des données d'Intel (le 31/12 pour celles chargées jeudi, COMPUTED, recherche A3 § 6) ; **la case d'implémentation des trois registres ERC-8004**, comparée à celle du 2/12 (ce sont des proxys modifiables : spec S1, les faits en tête ; CRITIQUE I14).
- **Le relais JSON-RPC de secours** (VERIFIED le 2/12, VERIFS-2 § 1 ; le point « À VÉRIFIER » du 1/12 est levé) :
  - Hashio, le relais public de Hedera, est gratuit, limité et « *for development and testing purposes only* ». L'indexeur, l'hôte de la flotte, le faucet, `demo-runner`, le pont, le volet et « *Verify it yourself* » en dépendent : ils lisent l'adresse du relais dans un réglage ;
  - **le secours : Validation Cloud.** Une offre gratuite, **sans carte** ; le réseau de test de Hedera, en HTTPS, en WSS et pour le mirror node REST ; 50 millions d'unités de calcul par mois, soit ≈ 1,25 million d'`eth_call` (COMPUTED) ; **120 requêtes par seconde pour toute l'équipe** ; l'adresse : `https://testnet.hedera.validationcloud.io/v1/<clé>` ;
  - **puis QuickNode :** un mois d'essai gratuit, sans carte, 15 requêtes par seconde ;
  - **en dernier recours, sans inscription :** `https://296.rpc.thirdweb.com` (il répondait sans clé le 2/12 ; aucune offre gratuite n'est écrite) ;
  - **pas notre propre relais** ce week-end : il demanderait un compte Hedera qui paie, et il dépendrait quand même du mirror node public (OPINION, VERIFS-2 § 1.3) ;
  - **l'ordre de bascule** dans le réglage : Hashio, puis Validation Cloud, puis QuickNode, puis thirdweb ;
  - **la clé est dans l'adresse.** Une adresse avec clé reste **côté serveur** : l'indexeur, le faucet, `demo-runner` (dans le `.env` du serveur), et l'hôte de la flotte (dans les variables chiffrées de Phala). Elle ne va **jamais** dans git, le site public, le paquet npm ni le module Claude Code. Le pont, le volet et « *Verify it yourself* » gardent Hashio, puis thirdweb ;
  - JB crée le compte Validation Cloud (et, s'il le veut, l'essai QuickNode) mercredi ou jeudi.
- **L'hébergement :** un VPS (Caddy) pour le site, l'indexeur, le faucet, `demo-runner` et `attacker` ; un hébergeur de secours pour le site statique ; les détails d'exploitation (adresse, comptes, accès) sont hors du dépôt, dans le coffre de secrets.
