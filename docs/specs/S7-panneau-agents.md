# Spec S7 — Le panneau des agents en ligne, dans Claude Code

> **En une ligne :** un seul module Claude Code, installé par `npx <nom> init`, montre les agents en ligne de l'utilisateur **à côté du chat** :
> - un volet « *Online agents* », une ligne dans la bande, la ligne d'état pour les alertes, des notifications et la commande `/<nom>` ;
> - il lit des données publiques (notre API et le mirror node) ; **il ne lit aucune clé et ne signe rien** ;
> - ses boutons passent par notre MCP local. Avant toute dépense de la flotte, le MCP demande une **confirmation humaine, avec un champ obligatoire** (règle I15), puis signe avec le portefeuille propriétaire.
>
> **La place :** à côté du chat. **À droite dans le terminal** : la gauche y est impossible. Dans l'onglet Code de l'application de bureau, la gauche est peut-être possible : **à vérifier au test S8**.

- **Statut :** spec de préparation, nouvelle dans le dossier (mis à jour le 2/12 au soir : équipe à 5, panneau des agents, modèles d'agents, standards). **Sans code et sans maquette.**
  - La règle Classic interdit tout dessin d'écran avant jeudi 18 h. Cette spec donne donc **la liste** de ce que le volet affiche, pas son dessin (CRITIQUE I17).
  - Le croquis du volet se fait jeudi après 18 h (couloirs B et D, à 19 h 10).
- **Couloir :** D, [prénom 4]. Avec B, Florent, pour `GET /api/fleet` (spec S4 § 2.1), et C, [prénom 3], pour les outils `fleet_*` (spec S3 § 3, spec S6 § 4).
- **Relecture :** Florent (les textes et les visuels : il filme) ; JB (la règle I15) (PLAN § 3.6 et § 5.2).
- **Tranches :** 5 (la flotte) et 9 (le panneau, `../BUILD-PLAN.md` § 1).
- **Sources :** R-UI § 5 (le brouillon de cette spec, repris en texte), avec R-UI § 1, § 2, § 3 et § 6 ; CRITIQUE I1, I2, I4 à I8, I17, M6, M7 et § 5 ; VERIFS-2 § 1.4 et § 6.3 ; PLAN § 2.3, § 6, § 7 et § 9.1. Les noms courts des sources sont expliqués dans `README.md`.
- **Étiquettes :** VERIFIED (lu à la source, avec l'adresse et la date) · COMPUTED (calculé) · ESTIMATED (estimé) · OPINION (avis) · [À VÉRIFIER].

**Les mots de cette spec :**
- **module** (*plugin*) : un paquet que Claude Code installe en une commande ; le nôtre porte le mod, le serveur MCP et les compétences ;
- **mod** : la partie du module qui tourne *dans* Claude Code et dessine dans son interface (le volet `/diff` de Claude Code est lui-même un mod) ;
- **volet** (*pane*) : la zone que le mod ouvre à côté de la conversation ;
- **bande** : la rangée juste au-dessus de la zone de saisie, où chaque mod a sa ligne ;
- **ligne d'état** : la ligne sous la saisie ; celle d'un mod commence toujours par « ⚠ » et son nom ;
- **toast** : un petit message qui s'affiche quelques secondes ;
- **élicitation** : une fenêtre de formulaire que notre serveur MCP ouvre chez l'utilisateur pendant un appel d'outil ;
- **place de marché** (*marketplace*) : un dépôt GitHub qui liste des modules qu'on installe en une commande ;
- **mirror node** : le service public de Hedera qui sert tout l'historique en lecture.

**Les choix par défaut, à confirmer par JB** (OPINION, décidés le 2/12 au soir) :
1. **« Le Claude installé »** de la demande de JB = **Claude Code** : le terminal, l'onglet Code de l'application de bureau, VS Code.
   - Les mods ne tournent **pas** dans le chat ordinaire de l'application Claude (VERIFIED, https://code.claude.com/docs/en/plugins/mods/overview, « *Where mods run* »).
   - Ce chat-là passerait par une MCP App (une page renvoyée par un outil MCP, affichée dans le fil du chat) : **P3**, 8 à 12 h (R-UI § 3.1).
2. **La place :** à droite dans le terminal, en plein écran.
   - **Si le test S8 montre que l'onglet Code de l'application de bureau accepte le volet à gauche, l'acte 3 de la vidéo se filme dans l'application, volet à gauche** (décision commune du 2/12 au soir). Sinon, à droite dans le terminal.
   - JB et Florent le confirment jeudi à minuit, après le test S8 (PLAN § 8).
3. **Le repli littéral** de « à gauche » : la page web de l'agent à gauche de l'écran, et Claude à droite. Deux fenêtres côte à côte.
- **Avant jeudi, en 2 minutes, sans code** (CRITIQUE I1) : dans l'onglet Code de l'application de bureau, JB essaie de glisser un volet **intégré** (Terminal ou Changes) à gauche du chat. Si ça marche, un volet de mod a de bonnes chances d'y aller aussi.

---

## 1. Le but et les règles

- **Le but :** voir et piloter ses agents en ligne **sans quitter Claude Code**.
  - On les voit à côté du chat.
  - On les crée d'une phrase.
  - On les arrête d'un geste.
- **Les règles** (R-UI § 5.1, avec la règle I15 du 2/12) :
  1. le volet n'affiche **que des données publiques** : des identifiants `0.0.x`, des montants, des liens. **Jamais une clé**, ni rien de `~/.config/<nom>/` ;
  2. le mod **ne signe rien**. Tout ordre passe par le MCP local, qui signe avec le **portefeuille propriétaire** (spec S3 § 3) ;
  3. **toute dépense de la flotte** (lancer, recharger, essayer le coffre, donner le feu vert) demande une **confirmation humaine dans une fenêtre du MCP, avec au moins un champ obligatoire** (règle I15, § 10.2) ;
  4. **chaque chiffre** a son lien HashScan et sa fraîcheur (« *updated 8 s ago* ») ; **rien en dur** (la règle de la spec S4) ;
  5. le volet **dit d'où viennent ses données** (« *source: indexer* » ou « *source: mirror node* ») ;
  6. les textes à l'écran sont **en anglais**, pour le juge ; la spec est en français.
- **Ce n'est pas le panneau qui protège l'argent : c'est le coffre et le réseau.** Le panneau montre et commande (R-UI § 5.13).

## 2. Où il s'affiche (VERIFIED le 2/12 ; R-UI § 1.2, CRITIQUE § 5.1)

| Où l'on lance Claude Code | Le volet | Ce qu'il faut savoir |
|---|---|---|
| terminal, en plein écran, assez large | un panneau fixe **à droite** du chat, 45 % de la largeur au plus | la largeur se règle par Ctrl+X, puis une flèche ; le plein écran est le défaut pour qui a commencé Claude Code à partir du 6/05/2026 ; sinon, `/tui fullscreen` une fois |
| terminal en mode classique, ou étroit | une zone encadrée **au-dessus de la saisie** | on conseille `/tui fullscreen` |
| application de bureau, onglet Code, session locale | dessiné ; il peut se réduire en petit « *widget* » | les volets de l'onglet Code se déplacent à la souris ; **le volet d'un mod à gauche : [À VÉRIFIER au test S8]** |
| VS Code, extension 2.1.299 ou plus | à côté du chat si le panneau fait 800 pixels ou plus ; sinon au-dessus de la saisie (12 lignes) | pas de raccourcis : on clique ; le dessin porte l'étiquette « *From the <mod> plugin* » |
| application de bureau, **chat ordinaire** | **non** | les mods n'y tournent pas ; une MCP App en P3 |
| application de bureau, session WSL ou SSH | non | — |
| `claude -p`, Agent SDK, téléphone | rien n'est dessiné | les outils `fleet_*` dans le chat |
| compte Team ou Enterprise, ou machine gérée | **peut-être non** | une garde d'Anthropic se charge en premier ; `strictKnownMarketplaces` peut interdire notre place de marché, et `allowManagedModsOnly` tous les mods d'utilisateur ; une politique qui interdit WebFetch refuse aussi `$.http.fetch` |
| juge du 1er tour (sur dossier) | il ne voit le volet **que dans la vidéo** | la démo en ligne obligatoire est une adresse web : **la page de l'agent sur le site est indispensable** (spec S4 § 1) |
| juge du 2e tour (en direct) | oui, sur notre écran | le volet déjà ouvert ; `/<nom>` répété |
| juge qui essaie lui-même, sans agent | le volet s'ouvre | il montre la flotte de démo **en lecture seule** (§ 4.6) |

- **Qui ouvre le volet décide s'il s'affiche** (VERIFIED, R-UI § 1.2) :
  - ouvert par l'utilisateur (sa commande, un bouton) : il s'affiche à toute largeur ;
  - ouvert par le mod tout seul (au démarrage, par une minuterie) : seulement dans un terminal d'au moins **144 colonnes** (110 après une 1re ouverture par l'utilisateur). Sinon, `$.ui.open` répond `{ isPlaced: false, reason }`.
- **Aucune option de `$.ui.open` ne choisit le côté** (VERIFIED, types et journal des versions). D'où « à droite » dans le terminal.
  - On dit « *beside the chat* ». On ne dit jamais « *on the left* » pour le terminal.

## 3. Les pièces, les noms et l'installation

### 3.1 Les pièces (R-UI § 5.2)

| Pièce | Où | Son rôle | Couloir |
|---|---|---|---|
| **le module Claude Code `<nom>`** | `packages/claude-plugin/`, listé par `.claude-plugin/marketplace.json` à la racine du dépôt | **un seul module**, qui porte : le **mod** (le volet, la ligne de la bande, les notifications, la commande `/<nom>`) ; la déclaration du **serveur MCP** (`npx <nom> mcp`) ; les **compétences** (`SKILL.md`) | D |
| **le MCP local** | `packages/cli` (spec S3 § 3) ; les outils `fleet_*` dans `packages/cli/src/mcp/fleet*` | il lit et il signe ; il ouvre la fenêtre de confirmation (I15) | D (le serveur, son index, l'aide commune pour la fenêtre) ; C (les outils `fleet_*`) |
| **le registre local** | `~/.config/<nom>/agents.json` | la liste des agents du propriétaire ; **écrit par `fleet_launch`, lu par le MCP seul**, jamais par le mod | C |
| **l'indexeur** | `services/api` (spec S4 § 2) | `GET /api/fleet?owner=<0.0.x>` et `GET /api/agents/:id` : l'état de la flotte, en JSON en cache | B |
| **la page de l'agent** | `web/` (spec S4 § 1) | la même chose, sans portefeuille, pour le juge sans Claude Code ; le volet y renvoie | B |

- **Un seul module, pas deux installations :** le serveur MCP du module **remplace** le `claude mcp add` de la spec S3 du 1/12. Sinon, Claude Code aurait deux fois les mêmes outils (OPINION, R-UI § 1.4).

### 3.2 Les noms (VERIFIED, R-UI § 1.3 et § 1.4)

- **La commande s'appelle `/<nom>`.** `/agents` est déjà une commande de Claude Code, et `$.command.register` refuse un nom pris.
- **On écrit « *Online agents* » partout.** Dans Claude Code, « agents » désigne aussi la « vue des agents » (`claude agents`), qui montre des sessions de Claude en arrière-plan.
- **Le volet** a l'id `online-agents` et le titre « *Online agents* ».
- **Le serveur MCP du module** s'appelle `plugin:<nom>:<nom>`, et ses outils `mcp__plugin_<nom>_<nom>__<outil>`. Le nom exact vu par `$.mcp.call` : [À VÉRIFIER au test S8].

### 3.3 L'installation par `npx <nom> init` (VERIFIED, R-UI § 1.4 ; spec S3 § 1, étape 9)

1. `init` lit `claude --version`.
2. **Claude Code 2.1.292 ou plus :** `claude plugin install <nom> --marketplace <org>/<nom>`.
   - Cette commande ajoute la place de marché et installe le module. La portée est `user` par défaut.
   - « *Most plugins install without a prompt* » : la question n'apparaît que pour un module qui lance une commande d'installation.
3. **Plus ancien :** `claude plugin marketplace add <org>/<nom>`, puis `claude plugin install <nom>@<place>`.
4. `init` dit ensuite : « *In an open session, type /reload-plugins; otherwise the panel arrives at the next start. For the side panel, type /tui fullscreen once.* »
5. **Dans l'application de bureau**, où `/plugin` ne marche pas : « + » à côté de la saisie, **Plugins**, **Add marketplace** avec `<org>/<nom>`, puis **Add plugin**.
   - Un module installé depuis le terminal, en portée `user`, se charge aussi dans les sessions locales de l'application.
6. **La confiance du dossier :** aucun mod ne se charge dans un dossier ouvert pour la 1re fois, tant que l'utilisateur n'a pas accepté la question de confiance de ce dossier (VERIFIED, R-UI § 1.3).

- **Épingler ce que le juge installe** (CRITIQUE I5, OPINION) :
  - la ligne d'installation du README vise une **étiquette git** (un nom fixe posé sur une version), `<org>/<nom>#v0.x`, et non la branche `main`, que cinq personnes et leurs agents modifient ;
  - une étiquette n'est pas une branche : la règle « `main` seulement » tient ;
  - l'étiquette finale est posée au **gel de samedi 23 h**, après la relecture de `packages/claude-plugin/` par JB ;
  - [À VÉRIFIER au test S8] : `--marketplace` accepte-t-il `#ref` ? La doc le dit pour une place de marché sur GitHub (« *Add `#ref` to pin a branch or tag* », VERIFIED, https://code.claude.com/docs/en/plugins/install).
- **La publication npm** (CRITIQUE I5, OPINION) : par la CI, en « *trusted publishing* » (publier sans jeton à garder, VERIFIED, https://docs.npmjs.com/trusted-publishers) ; ou bien D devient membre de l'organisation npm. Décision de JB.
- **Les contrôles avant de publier :**
  - `claude plugin validate <dossier>` liste ce que le mod écoute et appelle. Sa sortie va dans le README, pour que le juge voie que le mod n'appelle que nos domaines, notre MCP et l'interface (§ 10.1) ;
  - `plugin.json` déclare nos domaines : `{"network": {"hosts": [...]}}` (notre domaine, le mirror node, Hashio, thirdweb). C'est une déclaration, pas un verrou (VERIFIED, types : « *It is unchecked and not a limit* »), mais `validate` l'affiche.

## 4. Le volet « *Online agents* » : ce qu'il affiche

> **La liste des éléments, pas leur dessin** (CRITIQUE I17). Les mots entre guillemets sont des exemples de textes à l'écran, en anglais.

### 4.1 L'en-tête

- le titre « *Online agents* » ;
- la fraîcheur : « *updated 8 s ago* » ;
- le compteur : le nombre d'agents, la dépense du jour, le nombre « à voir » (« *3 agents · 0.42 USDC today · 1 to check* »).

### 4.2 La liste

- **Les groupes, dans cet ordre :** « *To check* » (en tête), « *Running* », « *Paused* », « *Stopped* » (replié, avec son nombre).
- **Une ligne d'agent** tient en **4 lignes de 46 colonnes au plus** (COMPUTED par R-UI : 45 % de 110 colonnes, moins le cadre) :
  1. l'icône de l'état, le nom, le **modèle d'agent** et le **modèle d'IA** (« *Smart DCA+ · DeepSeek V4.1 Flash* ») ;
  2. le **budget du jour et ses plafonds**, par jour et par opération (« *0.50 / 2.00 USDC today · max 0.50 per trade* ») ;
  3. la **dernière action** : une phrase de 60 caractères au plus, son âge et **son lien HashScan** ;
  4. le **prochain tour** et la dépense d'IA du jour (« *AI spend 0.09 / 0.40 USDC* »).
- **Les boutons** ne s'affichent que **sous la ligne choisie**, pour gagner de la place.
- **La Sentinelle**, si elle tourne, a sa ligne comme les autres (« *Sentinel · watching dca-1* ») (PLAN § 7.2 ; spec S6 § 2 bis).

### 4.3 Le détail (Entrée sur une ligne, ou la touche `l`)

- **les règles** : les plafonds par jeton, la date de fin, les destinataires permis. Le panneau les lit dans le JSON des règles publié sur le fil `orders-<agent>`, et vérifie son hash avec `policyOf` (spec S1 § 4.1 et § 5) ;
- **ce qui reste des deux allocations** (le plafond de dépense natif de Hedera, HIP-336), que le réseau fait respecter ;
- **les 20 dernières lignes du journal HCS** : l'heure, la décision, **la raison** (200 caractères au plus, filtrée, § 10.3), le lien ;
- à côté de chaque décision d'IA : « ***AI decision*** *(DeepSeek V4.1 Flash)* ». C'est la règle de transparence (CRITIQUE § 6.2 ; spec S6 § 7) ;
- **les refus en rouge** ; celui de la démo est marqué « *test* » ;
- **en P2, la demande du feu vert** : « *Approve?* », avec le montant et l'heure d'expiration (spec S6 § 2 quinquies) ;
- **les liens** : le coffre, l'identité ERC-8004 (le registre public des identités d'agents), l'admission de l'hôte sur Hedera, le fil `orders`.

### 4.4 Le pied

- l'hôte vérifié sur Hedera, son expiration et le lien de son admission (« *Host verified on Hedera ✓ · expires in 6 d* »).

### 4.5 Selon la place que donne Claude Code (VERIFIED, types de la 2.1.330)

- `dock` (à côté du chat) : la vue complète ;
- `inline` (au-dessus de la saisie) : une ligne par agent, et les boutons de la ligne choisie ;
- `widget` (réduit, dans l'application de bureau) : un coup d'œil (« *3 agents · 0.42 USDC · 1 to check* »), **sans boutons**, car les clics peuvent ne pas y arriver.

### 4.6 L'état vide, et la flotte de démo en lecture seule

- **Pour un propriétaire sans agent :**
  - « *No online agent yet.* » ;
  - un exemple : « *Try: "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day"* » ;
  - un bouton « *Use this example* », qui remplit la saisie (`$.prompt.fill`, VERIFIED, référence locale de la compétence « plugin-authoring ») ;
  - **la liste des modèles d'agents qui tournent vraiment**, lue dans notre catalogue (`GET /api/templates`, spec S4 § 2.1). **Jamais un modèle de P3** (PLAN § 9.1).
- **Le mode spectateur** (P1 ; CRITIQUE I7 ; par défaut, à confirmer par JB) :
  - sous l'état vide, le volet montre **la flotte de démo, en lecture seule** : `GET /api/fleet?owner=<compte propriétaire de la démo>`, des données publiques ;
  - son titre : « *Demo fleet (read-only)* » ; **aucun bouton** ;
  - le panneau d'un juge sans agent n'est donc pas vide ;
  - le compte de la démo est un réglage du module : c'est le compte propriétaire de Florent (spec S6 § 4).

### 4.7 La bande, la ligne d'état, les notifications, la commande

- **La ligne de la bande**, sur toutes les surfaces : le compteur de l'en-tête, en une ligne (« *3 online agents · 0.42 USDC today · 1 to check* »). L'utilisateur peut la replier (Ctrl+X, puis Ctrl+A).
  - **Dès vendredi, avant la flotte,** elle montre ce que donnent les tranches 1 à 3 : les machines vérifiées, la dépense du jour, le compteur de fuites du pont local (lu en `http://127.0.0.1:<port>`, spec S3 § 4).
  - Elle peut porter **le bandeau fixe de la vidéo** (« *Sent in clear to unverified machines: 0 B · Spent… · Machines verified…* »). Ce serait un vrai morceau du logiciel, lu en direct, et pas un ajout au montage (R-UI § 3.2 ; décision de Florent).
  - **Pourquoi la bande, et pas la ligne d'état :** la ligne d'état d'un mod commence toujours par « ⚠ », ce qui ressemble à une alerte (VERIFIED, doc `api`).
- **La ligne d'état** : seulement pour une vraie alerte, tant qu'un agent est « à voir » (« *⚠ <nom>: 1 agent offline* »).
  - Le 2/12, on a demandé « une entrée dans la ligne d'état ». **Par défaut** (OPINION, R-UI § 3.2 ; à confirmer par JB) : le compteur va dans la bande, et la ligne d'état ne porte que les alertes. Les deux existent sur toutes les surfaces.
- **Les notifications :**
  - **un toast** quand un échange est fait (« *dca-1 bought 4.12 HBAR for 0.50 USDC ↗* ») et quand le coffre refuse (« *Refused by vault: 200 > daily cap ↗* ») ;
  - **une notification du système** (`$.ui.notify`), seulement quand un agent passe « à voir ». Dans l'application de bureau et VS Code, elle répond `no-surface` : on se rabat alors sur le toast (VERIFIED, doc `api`) ;
  - **une limite honnête :** le mod ne prévient que **pendant qu'une session de Claude Code est ouverte**. Hors session, c'est la page web qui fait foi.
- **La commande `/<nom>`** ouvre le volet. Ouvert par l'utilisateur, il s'affiche à toute largeur.
  - Si elle écrit du texte dans le chat, ce texte est marqué « à afficher seulement » (`isTextDisplayOnly`, VERIFIED, doc `api`) : Claude ne le lit pas comme une consigne.

## 5. Les états (R-UI § 5.4)

| État à l'écran | Ce que ça veut dire | Comment on le calcule | Couleur | Les actions possibles |
|---|---|---|---|---|
| **No agent** (aucun agent) | aucun agent pour ce propriétaire | `fleet_list` rend une liste vide | — | créer (depuis le chat) ; la flotte de démo en lecture seule (§ 4.6) |
| **Starting** (en naissance) | `fleet_launch` fait ses 7 étapes (spec S6 § 4) | l'étape n sur 7, lue dans le MCP | animée | aucune avant l'étape 2 ; ensuite, l'arrêt |
| **Running** (en marche) | l'agent tourne et écrit son journal | le coffre n'est **ni en pause ni arrêté**, la date de fin n'est pas passée, **et** le dernier message du journal a moins de 2 tours | vert | pause, arrêt, recharge, journal |
| **Paused** (en pause) | l'agent ne dépense plus | `paused` est vrai dans le coffre (et l'ordre `pause` a été lu par l'hôte) ; la ligne dit qui l'a mis en pause : le propriétaire, ou la Sentinelle, avec son alerte | gris | reprise, arrêt, journal |
| **Stopped** (arrêté) | c'est fini | `killed` est vrai dans le coffre, ou la date de fin est passée ; les allocations à 0 sont affichées | gris foncé, replié | journal, archiver |
| **Error** (en erreur) | l'agent tourne mal | le dernier tour a échoué, ou il reste **moins de 5 HBAR** (l'alerte de la spec S6), ou le budget d'IA du jour est épuisé, ou l'admission de l'hôte expire dans moins de 24 h | rouge | selon la cause : recharge, pause, arrêt, journal |
| **Offline** (hors ligne) | plus aucune nouvelle | aucun message du journal depuis plus de 2 tours, **alors que** le coffre est actif ; **l'argent reste plafonné par le coffre et les allocations** | rouge pâle | **l'arrêt** (il marche même si l'enclave est morte), journal |
| groupe **To check** | regroupe *Error*, *Offline* et les refus non voulus | — | — | — |

- **Un refus n'est pas un état, c'est un événement.** C'est une bonne nouvelle : la règle a tenu. Il apparaît comme une ligne rouge du journal et un toast.
- **« 2 tours »** suppose un tour par heure. En démo accélérée, le seuil suit la période réelle : à régler jeudi (R-UI § 5.4).

## 6. Les actions (R-UI § 5.5, avec la règle I15)

| Action (touche, dans le terminal) | Outil MCP | Ce que le portefeuille propriétaire signe, en local | Confirmation | Ce que montre le volet |
|---|---|---|---|---|
| **Pause** (`p`) | `fleet_pause` | l'ordre `pause` sur `orders-<agent>`, **et** `pause()` du coffre | non : ça protège | « *Pausing… HCS ✓ · vault ✓* », puis *Paused* |
| **Reprise** (`u`) | `fleet_resume` (nouveau) | l'ordre `resume`, et `unpause()` du coffre (la fonction existe déjà dans la spec S1) | non : le budget reste celui déjà accepté | *Running* |
| **Arrêt** (`s`) | `fleet_stop` | l'ordre `stop`, **et** `kill()` du coffre ; puis, si l'utilisateur coche la case, **les deux allocations remises à 0** | oui, une question : « *Stop for good? Also set its allowances to 0?* » (la case est décochée par défaut, OPINION) ; l'arrêt n'est pas une dépense : il n'entre pas dans la règle I15 | *Stopped*, avec les deux liens |
| **Recharge** (`t`) | `fleet_topup` (nouveau) | relever une allocation (HIP-336), et/ou envoyer des HBAR au compte de l'agent | **oui, règle I15** : les montants et les nouveaux totaux, avec le champ obligatoire | les nouveaux totaux |
| **Journal** (`l`) | `fleet_logs` | rien | non | le détail (§ 4.3) |
| **Créer** (depuis le chat) | `fleet_plan` (nouveau, ne signe rien), puis `fleet_launch` | le coffre, les deux allocations, le fil `orders`, les HBAR de l'agent, `registerAgent` (spec S6 § 4) | **oui, règle I15** : la carte des règles et le budget total | *Starting* 1/7 … 7/7, puis *Running* |
| **Essayer le coffre** (la démo) | `fleet_test_vault` | rien côté propriétaire : l'hôte signe avec la clé de l'agent | **oui, règle I15** : « *This will try to spend 200 USDC; the vault should refuse* » | la ligne rouge « *Refused by vault ↗* » |
| **Approve** (`a`), **seulement si le feu vert est livré** (spec S6 § 2 quinquies) | `fleet_approve` | `approve(id)` sur le coffre | **oui, règle I15** : le montant de la demande, avec le champ obligatoire | la demande passe d'« *Approve?* » à exécutée, ou expirée |
| **La liste** | `fleet_list` (nouveau) | rien | non | tout le volet |

- **Les touches :** un chiffre ou une lettre minuscule, comme le veut Claude Code. `u` pour la reprise, pour ne pas prendre `r`.
  - Dans VS Code, il n'y a pas de raccourcis : on clique (VERIFIED, doc `interface`).
- **En lecture seule** (la flotte de démo, § 4.6) : aucun bouton n'est dessiné.
- **Les nouveaux outils** (`fleet_list`, `fleet_plan`, `fleet_resume`, `fleet_topup`, et en P2 `fleet_approve`) sont décrits dans la spec S3 § 3 et la spec S6 § 4. Le fil `orders` connaît déjà `resume` (spec S1 § 5).

## 7. La création, pas à pas (R-UI § 5.6)

1. L'utilisateur écrit dans le chat : « *Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day* ».
2. Claude appelle `fleet_plan(consigne)`.
   - Le MCP **transcrit** la phrase en **règles chiffrées** : les plafonds par jeton, la durée, le modèle d'agent et le modèle d'IA, le budget total (en USDC de SaucerSwap, en USDC de Circle et en HBAR).
   - Il rend un **brouillon**, avec son id. **Rien n'est signé.**
   - **`fleet_plan` ne recommande rien** : ni quoi acheter, ni combien. Si la personne demande « *what should I buy?* », l'outil répond que nous ne recommandons rien, et qu'il transcrit sa règle (CRITIQUE I8 et § 6.2 ; spec S6 § 7).
3. **Le volet affiche la carte du brouillon** : le modèle, le maximum par opération, le plafond par jour, la durée et le budget total (« *Draft: Smart DCA+ · 0.50/trade · 2.00/day · 7 days · total budget 14 USDC + 2.80 USDC AI + 25 HBAR* »).
   - Trois boutons : « *Launch* », « *Edit in chat* », « *Discard* ».
   - Sans volet, Claude écrit la même carte dans le chat.
4. « *Launch* », ou Claude qui appelle `fleet_launch(idDuBrouillon)`, ouvre **la fenêtre de confirmation du MCP** (règle I15) :
   - les montants et le budget total ;
   - la phrase « *Funds stay in your account; the vault can only pull what these rules allow* » ;
   - **le champ obligatoire**.
5. Sur « oui », le MCP fait les 7 étapes de la spec S6 § 4, **dans cet ordre, le coffre avant la naissance**. La ligne de l'agent montre « *Starting 3/7: allowances set ↗* », avec un lien par étape.
6. Au 1er message du journal, l'agent passe à *Running*, et un toast le dit.

## 8. Les données : d'où elles viennent, et à quelle fréquence (R-UI § 5.7)

| Source | Comment le mod la lit | Ce qu'elle donne | Fréquence (OPINION) | Repli |
|---|---|---|---|---|
| **le MCP local** | `$.mcp.call("plugin:<nom>:<nom>", "fleet_list", {})` | la liste des agents du propriétaire (lue dans `agents.json` par le MCP) ; le compte propriétaire **public** (`0.0.x`) ; l'état des lancements en cours (§ 8.1) | à l'ouverture, puis après chaque ordre | `$.process.run(["npx","<nom>","fleet","status","--json"])` (terminal seulement ; 30 s par défaut, 10 min au plus) |
| **notre indexeur, la flotte** | `$.http.fetch` vers `https://<domaine>/api/fleet?owner=<0.0.x>` | tout l'état de la flotte, en un JSON en cache (le contrat des champs : spec S4 § 2.1) | **toutes les 15 s quand le volet est visible** ; toutes les 60 s sinon (pour la bande et les toasts) | le mirror node et Hashio, directement |
| **notre indexeur, le détail** | `$.http.fetch` vers `https://<domaine>/api/agents/<id>` | les règles, les allocations restantes, les 20 dernières lignes du journal, les refus, les liens | à l'ouverture du détail, puis toutes les 15 s tant qu'il est ouvert | le mirror node |
| **notre indexeur, le catalogue** | `$.http.fetch` vers `https://<domaine>/api/templates` | les modèles d'agents qui tournent vraiment (§ 4.6) | à l'ouverture de l'état vide | rien : l'exemple seul |
| **le mirror node** (sans clé) | `$.http.fetch` | le journal : `GET /api/v1/topics/<journal>/messages?timestamp=gt:<dernier>&order=asc&limit=25` ; le solde : `GET /api/v1/accounts/<0.0.x>` ; les allocations : `GET /api/v1/accounts/<0.0.x>/allowances/tokens` | toutes les 30 s, en repli | — |
| **Hashio** (le relais JSON-RPC public de Hedera, réservé au développement) | `$.http.fetch`, en POST (`eth_call`) | l'état du coffre : `paused`, `killed`, le reste du jour, `policyOf`, `isStopped` | toutes les 30 s, en repli | `https://296.rpc.thirdweb.com` (sans clé) |
| **le pont local** | `$.http.fetch` vers `http://127.0.0.1:<port>` (le JSON local en lecture du pont, spec S3 § 4) | le compteur de fuites ; la dépense du jour du portefeuille d'`init` (pour la bande) | toutes les 15 s | rien : la bande omet ces chiffres |

- **Vérifié le 2/12** (VERIFIED, R-UI § 5.7, requêtes GET sur le mirror node du réseau de test) :
  - les messages d'un fil arrivent en base64, avec `sequence_number`, `consensus_timestamp`, `payer_account_id` et un lien `next` vers la page suivante ;
  - `accounts/<id>` rend le solde en tinybars et les jetons ;
  - `accounts/<id>/allowances/tokens` répond 200 ;
  - les en-têtes : `access-control-allow-origin: *`, et un cache de 1 à 2 s.
- **Les limites de `$.http.fetch`** (VERIFIED, R-UI § 1.3) :
  - un corps de 4 Mo au plus, 30 s par appel, 5 redirections ;
  - l'en-tête `Authorization` saute sur une redirection vers un autre domaine ;
  - l'appel est refusé si la politique de l'organisation interdit WebFetch.
- **Jamais une adresse avec clé dans le mod.** Le module est public. Les relais avec clé (Validation Cloud, QuickNode : la clé est dans l'adresse) restent côté serveur (VERIFIED, VERIFS-2 § 1.4 ; spec S4 § 4). Le mod ne lit que notre API, le mirror node public, Hashio et thirdweb.
- **La charge** (COMPUTED par R-UI) :
  - un volet ouvert fait 4 requêtes par minute à l'indexeur, soit 240 par heure ;
  - 50 volets ouverts en même temps font ≈ 3,3 requêtes par seconde, sur un JSON en cache : sans souci ;
  - en repli direct, 3 agents font ≈ 12 requêtes par minute au mirror node.
- **Les minuteries et la mémoire du mod** (VERIFIED, R-UI § 1.3) :
  - `$.clock.every(ms, fn)` est une minuterie lancée au démarrage de la session : c'est elle qui rafraîchit le panneau ;
  - `$.state` garde l'état du dessin pendant la session ;
  - `$.store` garde de petites valeurs d'une session à l'autre (4 Mo de JSON au total) : jamais une clé, jamais une copie d'`agents.json`.

### 8.1 Ce que rend `fleet_list` (le contrat de C vers D)

Les noms de champs sont **proposés** (OPINION). C et D les figent jeudi, avant la nuit 1, pour que deux agents de nuit qui codent les deux bouts tombent d'accord (CRITIQUE § 7.2, point 5).
- `owner` : le compte propriétaire public (`0.0.x`), **jamais sa clé** ;
- `agents` : pour chaque agent, les champs d'`agents.json` (R-UI § 5.2) :
  - `id` (le nom court, par exemple `dca-1`), `template` (le modèle d'agent), `aiModel` ;
  - `account` (le compte de l'agent), `vault`, `journalTopic`, `ordersTopic` ;
  - `rulesHash`, `bornAt` ;
- `launches` : les lancements en cours, avec `draftId`, `step` (de 1 à 7), `stepLabel`, et le lien HashScan de chaque étape faite.

## 9. Comment passent les ordres (R-UI § 5.8)

1. Un bouton du volet appelle `$.mcp.call("plugin:<nom>:<nom>", "fleet_pause", { agent })`.
   - **Le mod n'a ni clé ni signature.**
   - L'appel passe **sans question de permission** : « *the plugin's call, seen by the hooks above it, is the grant* » (VERIFIED, R-UI § 1.3).
2. Le MCP charge `owner.json`, le **portefeuille propriétaire**, séparé de celui d'`init` (règle I11 : les outils `fleet_*` ne signent jamais avec le portefeuille d'`init`).
   - Pour une dépense de la flotte, il ouvre d'abord la fenêtre de confirmation (règle I15).
   - Puis il **écrit l'ordre sur le fil HCS `orders-<agent>`**, où seul le propriétaire peut écrire.
   - Et il **appelle le coffre** (`pause`, `kill`…) sur la chaîne.
3. L'hôte de l'agent lit `orders-<agent>` en quelques secondes, et obéit.
4. **Le coffre est la vraie barrière.** Si l'hôte ou l'enclave est mort, `kill` sur le coffre et les allocations à 0 suffisent : c'est la règle I8 (« le propriétaire peut toujours arrêter et couper le budget, sans l'enclave »).
5. Le volet montre les deux preuves, « *HCS ✓ ↗ · vault ✓ ↗* », puis le nouvel état lu sur la chaîne.

## 10. La sécurité

### 10.1 Aucune clé, rien de signé par le mod

- **Le mod ne lit aucun fichier** de `~/.config/<nom>/` : ni `wallet.json`, ni `owner.json`, ni `agents.json`. Il ne voit que ce que rendent `fleet_list` et l'indexeur : des données publiques.
- **Il ne signe rien.** Il délègue tout au MCP local.
- **Aucune clé affichée, copiée ni journalisée.**
- **Un mod n'est pas dans un bac à sable :** il tourne avec les droits de l'utilisateur (fichiers, programmes, réseau), et la doc le dit en gros (VERIFIED, R-UI § 1.3). D'où :
  - un module court, relu par JB avant l'étiquette finale ;
  - la sortie de `claude plugin validate` publiée dans le README.
- **Ce que `validate` doit lister** (R-UI § 5.11) : seulement `http.fetch`, `mcp.call`, `ui.*`, `clock.*`, `state.*`, `store.*` et `prompt.fill`, plus `process.run` si l'on garde le repli par la CLI. **Jamais `fs.read`.**

### 10.2 La règle I15 : la confirmation des dépenses de la flotte

- **Ce qu'elle couvre :** seulement **les dépenses de la flotte** :
  - lancer (`fleet_launch`) ;
  - recharger (`fleet_topup`) ;
  - essayer le coffre (`fleet_test_vault`) ;
  - donner le feu vert (`fleet_approve`, P2).
- **Ce qu'elle ne couvre pas :** `skill_run` et le pont. Ils restent sous les plafonds I11 (0,20 USDC par appel, 1 USDC par jour), **sans fenêtre** (CRITIQUE I4). Sinon, la boutique serait bloquée dans tout hôte sans élicitation, et chaque appel de compétence aurait une fenêtre.
- **Où :** dans le MCP, par élicitation. Elle couvre ainsi **les deux chemins** : un appel du modèle, comme un bouton du volet.
- **Au moins un champ obligatoire :** taper le budget total, ou cocher « *I confirm* », **non coché par défaut**. Le choix entre les deux revient à D (par défaut, à confirmer par JB).
  - **Pourquoi :** OpenCode 2 **accepte tout seul** une élicitation sans champ (« *When an MCP server sends a form elicitation whose `requestedSchema` has no properties, OpenCode replies `accept` with `{}` itself and never shows the message* »).
  - Ce bogue est ouvert (n° 63463, ouvert le 12/11/2026) ; son correctif (PR n° 63469) n'est pas fusionné ; il vient de la PR n° 36129, fusionnée le 10/07/2026 dans la branche `v2` (VERIFIED, CRITIQUE I4). OpenCode 1.19.6 : [À VÉRIFIER au test S4].
  - **Le MCP vérifie la réponse** : sans le champ, avec une valeur fausse, refusée ou vide, **il ne signe rien**.
- **Si l'hôte ne sait pas afficher la fenêtre,** le MCP **refuse la dépense de la flotte**, et le dit.
- **Qui l'affiche :**
  - Claude Code : « *Claude Code displays an interactive dialog in the terminal* » (VERIFIED, https://code.claude.com/docs/en/mcp) ; dans l'application de bureau, c'est une carte dans l'onglet Code ;
  - OpenCode : « *OpenCode shows the request as a form* » (VERIFIED, R-UI § 2.1).
- **[À VÉRIFIER au test S8] : la fenêtre s'affiche-t-elle quand l'appel vient d'un `$.mcp.call` du mod ?**
  - Si oui : rien à changer.
  - Si non (OPINION, à trancher par D et JB jeudi à minuit), deux voies :
    - le bouton d'une dépense **ne l'exécute pas lui-même** : il remplit la saisie (`$.prompt.fill`), et c'est l'appel de Claude qui ouvre la fenêtre du MCP ;
    - ou le mod demande lui-même, par `$.ui.ask`, la fenêtre de question de Claude Code (R-UI § 5.9). Mais alors la confirmation n'est plus dans le MCP : il faut le dire.
- **Ce qu'on dit au 2e tour** (CRITIQUE I4) :
  - jamais « *only a human can answer* » : un réglage `Elicitation` (un crochet de l'utilisateur ou d'un autre module) peut répondre seul (VERIFIED : « *To auto-respond to elicitation requests without showing a dialog, use the `Elicitation` hook* », https://code.claude.com/docs/en/mcp) ;
  - on dit : « ***A human confirms in a dialog, and the vault and the network cap the spend anyway.*** »

### 10.3 Les textes écrits par une IA (les raisons de l'agent)

- Le journal contient des phrases écrites par une IA, à partir de données du marché. Elles ne doivent pas servir à injecter des consignes dans Claude (R-UI § 5.9).
- **Une raison fait 200 caractères au plus, filtrée** : ni lien, ni code, ni mots d'instruction, comme le résumé d'une compétence (règle I4). L'hôte la filtre avant de l'écrire (spec S1 § 5).
- **Le volet l'affiche à l'humain seulement.** Le texte de `/<nom>` est marqué `isTextDisplayOnly`.
- **`fleet_logs`, que Claude lit, rend la version filtrée.**

### 10.4 Les liens

- seulement `https://hashscan.io/testnet/...` ;
- **la forme sans `@`** (VERIFIED, VERIFS-2 § 6.3, d'après le code de HashScan) :
  - une transaction : `https://hashscan.io/testnet/transaction/<repère>`, où le repère est l'**identifiant avec des tirets** (`0.0.88-1640084590-665216882`) ou l'**horodatage de consensus** (`1640084590.665216882`) ;
  - un compte : `/testnet/account/0.0.x` ; un fil HCS : `/testnet/topic/0.0.x` ; un contrat : `/testnet/contract/0.0.x` ; un jeton : `/testnet/token/0.0.x` ;
- dans l'application de bureau et VS Code, seuls `https:` (ou `http://localhost`) s'ouvrent, et une adresse avec `@` ne marche pas (VERIFIED, R-UI § 1.3).

### 10.5 Ce que le panneau ne fait pas

- il ne protège pas l'argent : c'est le coffre et le réseau ;
- il ne recommande rien : `fleet_plan` transcrit la règle de la personne (spec S6 § 7) ;
- il ne prévient pas la nuit sans session ouverte.

## 11. Le repli, quand le volet ne s'affiche pas (R-UI § 5.10, CRITIQUE § 5.2)

| Cas | Ce que l'utilisateur a |
|---|---|
| terminal en mode classique, ou trop étroit | le volet au-dessus de la saisie (compact) ; la bande ; une fois, le conseil « *Run /tui fullscreen to dock it on the side* » |
| VS Code, panneau de moins de 800 pixels | le volet au-dessus de la saisie, 12 lignes ; la bande ; les toasts |
| un volet que le mod ouvre tout seul, refusé (moins de 144 colonnes) | un toast : « *Your agents: type /<nom>* » |
| `claude -p`, Agent SDK, téléphone | les outils `fleet_status` et `fleet_logs` dans le chat |
| mods coupés (`disableAllHooks`, `allowManagedModsOnly`) | les outils `fleet_*` dans le chat : le MCP du module se charge quand même (VERIFIED : « *the plugin stays installed, and its skills, commands, agents, and MCP servers load* ») ; la page web |
| mods coupés à distance par Anthropic (« *rollout switch served off* ») | les outils `fleet_*`, si le MCP se charge encore [À VÉRIFIER : la doc ne le dit pas] ; la page web |
| `--safe-mode` | aucun module ne se charge (VERIFIED) : la page web seulement |
| OpenCode | les outils `fleet_*` dans le chat ; puis le greffon OpenCode 2, en P2 (§ 12) |
| le juge sans Claude Code | la page de l'agent sur notre site, sans portefeuille, avec la flotte de démo |
| JB veut « à gauche » | la page web de l'agent à gauche de l'écran, Claude à droite : deux fenêtres côte à côte |
| l'indexeur en panne | le repli direct sur le mirror node et Hashio, avec « *source: mirror node* » affiché |

- **L'ordre du repli** (CRITIQUE § 5.2, OPINION) :
  1. la bande, la commande `/<nom>` et les notifications ;
  2. les outils `fleet_*` dans le chat ;
  3. la page de l'agent sur le site ;
  4. pour la vidéo, des prises datées sur la machine du tournage, avec la version de Claude Code figée. Si les mods sont coupés à distance pendant le week-end, on montre la prise datée, et on le dit.
- **Pour le README** (CRITIQUE § 5.2) : « *Works in Claude Code (terminal, Desktop Code tab, VS Code). Not in the Claude chat app. Team or Enterprise policies may block it.* »

## 12. La parité avec OpenCode 2 (P2 ; R-UI § 2)

- **OpenCode 2 est la version courante** (VERIFIED, R-UI § 2.1) :
  - « *The current version is OpenCode v2* » ; la v2.4.3 date du 29/11/2026 ;
  - OpenCode 1.19.6 (17/11, toujours la dernière sur npm, sous le nom `opencode-ai`) propose de passer à la v2, et prévient : « *Plugins made for OpenCode 1 need an update* ».
- **Le même panneau, dans un 2e hôte** (OPINION, R-UI § 2.2) : un greffon OpenCode 2, le paquet npm `<nom>-opencode`, avec :
  - une section « *Online agents* » dans la barre latérale du terminal (l'emplacement `sidebar.content`) ;
  - un volet de session (`session.panel`) pour le détail, ouvert par une commande ;
  - des toasts (`ui.toast`) et des dialogues (`confirm`, `select`, `prompt`).
- **Les mêmes données et les mêmes ordres** passent par **le même MCP local** (`fleet_*`) : seule la couche de dessin change.
- **Le chargement :** `init` ajoute `"plugins": ["<nom>-opencode"]` dans `opencode.json(c)`, en OpenCode 2 seulement.
- **La règle I15 tient dans OpenCode** grâce au champ obligatoire (§ 10.2).
- **OpenCode 1 : non.** Ses greffons ne tournent plus en v2, et nous n'avons pas vérifié son interface.
- **Partout, même sans greffon,** les outils `fleet_*` marchent dans le chat d'OpenCode.
- **Les heures :** 6 à 10 h (ESTIMATED, R-UI § 6.1). **C'est la 1re pièce coupée** (§ 14.3).

## 13. Les tests (R-UI § 5.11 ; CRITIQUE I4 et I6)

1. **`claude plugin test`**, sur les quatre surfaces (`terminal`, `desktop`, `vscode`, `mobile`), sans session ni réseau. Le kit de test bouche `$.mcp.call` et `$.http.fetch` comme n'importe quel appel (VERIFIED). On vérifie :
   - l'état vide (avec la flotte de démo en lecture seule), puis 3 agents, puis chacun des 7 états ;
   - `dock`, `inline` et `widget` ;
   - « *Pause* » appelle `fleet_pause` avec le bon agent ;
   - un nouveau message du journal fait un toast ;
   - un `$.http.fetch` refusé fait passer au repli, et affiche la source ;
   - **aucun texte dessiné ne ressemble à une clé** (une chaîne hexadécimale de 64 caractères, ou « PRIVATE ») ;
   - **aucun lien ne contient `@`** ;
   - en lecture seule, aucun bouton n'est dessiné.
2. **`claude plugin validate`** : les appels listés sont ceux du § 10.1, sans `fs.read`.
3. **La règle I15** (CRITIQUE I4) :
   - lancer, recharger, essayer le coffre et donner le feu vert ouvrent la fenêtre du MCP ;
   - **une fenêtre vide, refusée, ou sans le champ obligatoire, ne dépense rien**, sur **OpenCode 2.x et 1.19.6**, et dans Claude Code ;
   - un appel du modèle sans réponse humaine ne dépense rien ;
   - `skill_run` et le pont n'ouvrent pas de fenêtre : ils restent sous les plafonds I11.
4. **De bout en bout, jeudi et vendredi :**
   - `npx <nom> init` sur un Mac propre (Claude Code 2.1.331 ou plus), `/reload-plugins`, puis `/<nom>` ouvre le volet ;
   - la même chose dans l'application de bureau (onglet Code) et dans VS Code (2.1.304 ou plus) ;
   - `claude plugin test`, dans un dossier vide, répond « *no hooks module to load* » (les mods peuvent se charger), sur les 5 machines de l'équipe et sur celle du tournage.
5. **Les règles de la flotte, vues dans le volet :**
   - on éteint l'hôte : l'agent passe *Offline*, et l'arrêt met le coffre en `kill` et les allocations à 0 (règle I8) ;
   - le refus de 200 USDC par `fleet_test_vault` apparaît en rouge, avec son lien.
6. **Dimanche 9 h :** le module testé sur la voie « *stable* » **et** sur la « *latest* » du jour (CRITIQUE I6).

## 14. Les heures, le calendrier et la coupe (couloir D)

### 14.1 Les heures (ESTIMATED, R-UI § 6.1)

| Brique | Couloir | Heures |
|---|---|---|
| `GET /api/fleet` dans l'indexeur (l'état du coffre par `eth_call`, le journal, la dépense du jour, les alertes) | B | 4–6 |
| les nouveaux outils MCP (`fleet_list`, `fleet_plan`, `fleet_resume`, `fleet_topup`), les fenêtres de confirmation, `agents.json` | C (les outils), D (l'aide commune pour la fenêtre) | 5–8 |
| le mod : le volet (états, lignes, détail, état vide, `dock`, `inline`, `widget`), la bande, les notifications, la commande | D | 8–12 |
| le mod : les boutons (`$.mcp.call`), les minuteries, le repli sur le mirror node | D | 3–5 |
| les tests (`claude plugin test` sur 4 surfaces), `validate`, la place de marché | D | 3–4 |
| `init` : l'installation du module, les messages (`/reload-plugins`, `/tui fullscreen`) | D | 1–2 |
| les prises du volet pour la vidéo | D (B filme) | 1–2 |
| **Sous-total** | | **25–39** (COMPUTED) |
| **Avec l'intégration** (+15 %, la règle du `BUILD-PLAN`) | | **≈ 29–45** (COMPUTED) ; dont **≈ 18 à 29 h pour le couloir D** (COMPUTED : 16 à 25 h, plus 15 %) |
| la version la plus légère (la bande, `/<nom>` en texte, les toasts, sans volet) | D | 6–10 |
| P2 : le greffon OpenCode 2 | D | 6–10 |
| P1 : le mode spectateur (§ 4.6) | D | non chiffré par les sources |

### 14.2 Le calendrier (PLAN § 4 ; heure de Paris)

- **Jeudi 19 h 10 – 20 h 30 : le test S8** (les mods et le panneau, § 18). Puis, de 20 h 30 à 21 h 45, **le test S4, 2e moitié** (OpenCode 1.19.6 et 2.x, Claude Code).
- **Jeudi 22 h 10 – 24 h :** D relit et redate les consignes N1-B (le poste local) et **N1-D** (le module).
- **Nuit 1, l'agent N1-D :** le squelette du module : la bande, la commande `/<nom>`, le volet et ses 7 états sur des **données d'essai**, les tests `claude plugin test`. Sur le compte de [prénom 4] (2e session, si son plan le permet) ou de [prénom 5] (PLAN § 4.3).
- **Vendredi 14 h 15 – 19 h :** la bande en direct, `/<nom>`, les notifications, sur les données des tranches 1 à 3 (machines vérifiées, dépense, compteur de fuites).
- **Vendredi 20 h 15 – 0 h 30 :** le volet v0 (la liste, les états) sur les données d'essai de `/api/fleet`.
- **Nuit 2, l'agent N2-D :** `claude plugin test` sur les 4 surfaces ; les 7 états ; aucun texte qui ressemble à une clé ; aucun lien avec `@`. Sur le compte de [prénom 4] (PLAN § 4.5).
- **Samedi 8 h 45 – 12 h :** le volet complet : le détail, les boutons avec confirmation, la création d'une phrase (`fleet_plan`, puis la carte, puis `fleet_launch`).
- **Samedi 12 h, point de contrôle n° 4 :** le volet est branché sur l'agent qui tourne.
- **Samedi 12 h 20 – 18 h :** la vérification du `payTo` dans le pont (règle I16, spec S3 § 2) ; les essais dans l'application de bureau et VS Code ; **les prises du volet** pour la vidéo.
- **Samedi 23 h : le gel.** L'étiquette git du module et la version npm sont posées (CRITIQUE I5).
- **Dimanche :** à 9 h, le test sur « *stable* » et « *latest* » (§ 13, point 6) ; dans la matinée, la sortie de `claude plugin validate` pour le README.

### 14.3 L'ordre de coupe du panneau (le 1er part en 1er ; R-UI § 6.1, PLAN § 6)

1. le greffon OpenCode 2 ;
2. la vue `widget` ;
3. le repli direct sur le mirror node (on garde l'indexeur seul) ;
4. le volet lui-même : on garde **la bande, la commande `/<nom>`, les notifications et les outils `fleet_*`**.

- **On ne coupe jamais la bande et la commande `/<nom>`** (6 à 10 h), **si le test S8 dit que les mods se chargent** (PLAN § 6).
- **Si la flotte est coupée,** le volet montre les machines et les compétences payées, et la flotte passe dans « *what's next* » (R-UI § 6.1).
- **La règle par défaut de minuit** (CRITIQUE § 8) : si les mods ne se chargent pas sur une machine, son propriétaire ne développe pas le module ; D garde une machine où ils se chargent.

## 15. La version de Claude Code à viser

- **Les versions du 2/12** (VERIFIED, `npm view @anthropic-ai/claude-code dist-tags`) :
  - la voie « *stable* » est **2.1.331** (23/11/2026) ; elle a « *typically about one week old* » (VERIFIED, https://code.claude.com/docs/en/setup) ;
  - la « *latest* » est **2.1.334** (1/12/2026).
- **On vise la voie stable, celle du juge : 2.1.331 ou plus** (OPINION). On teste aussi sur la dernière (R-UI § 0, point 2).
- **Les seuils** (VERIFIED, R-UI § 1) :
  - les mods sont activés par défaut depuis la **2.1.287** (1/10/2026) dans le terminal, et depuis la 2.1.286 dans l'application de bureau ;
  - l'installation en une commande (`--marketplace`) demande la **2.1.292** ;
  - les mods se chargent derrière une passerelle (`ANTHROPIC_BASE_URL`, notre commande `<nom> claude`) depuis la **2.1.290** ;
  - l'extension VS Code dessine le volet depuis la **2.1.299** (2.1.304 pour une session qui ne télécharge pas les réglages d'Anthropic).
- **L'interface des mods est en « *EARLY ACCESS* »** : « *this surface may change between releases without notice* » (VERIFIED, types de la 2.1.330).
  - La 2.1.333 a ajouté `wait` à `$.ui.open`, et la 2.1.334 `placement: "full"`.
  - **On n'utilise donc pas ces deux options** : elles n'existent pas dans la 2.1.331 (COMPUTED).
- **Chaque dessin a son `.catch`**, qui dessine une version simple : un crochet qui échoue est sauté seul (VERIFIED, référence locale de la compétence « plugin-authoring », R-UI § 6.3).
- **Sur la machine du tournage et sur celle de D :** `DISABLE_AUTOUPDATER` à `"1"` dans le réglage `env` de Claude Code, pour que la version ne bouge pas pendant le week-end (VERIFIED, https://code.claude.com/docs/en/setup, « *Disable auto-updates* » ; CRITIQUE I6). Chacun le fait chez lui, jeudi.
- **Le README cite la version testée.**

## 16. Ce qu'on dit, et ce qu'on ne promet pas (R-UI § 5.13 ; PLAN § 2.6, § 7.5 et § 7.6)

- **On dit :**
  - « *beside the chat* » ;
  - « *updated every 15 s* », avec l'heure affichée ;
  - « *The panel shows public data and signs nothing.* »
- **La question n° 14 du 2e tour**, « *Does your panel hold keys? Could a prompt make it spend?* ». La réponse de référence est `../DEMO.md` § 4, question 14 (même texte, à garder identique).
- **On ne promet pas :**
  - « *on the left* » dans le terminal (peut-être dans l'application de bureau : à vérifier) ;
  - « *real-time* » ;
  - « *everywhere* » : on donne la liste du § 2 ;
  - « *it alerts you at night* » : seulement pendant qu'une session de Claude Code est ouverte ;
  - « *the panel protects your money* » : c'est le coffre et le réseau ;
  - « *only a human can answer* » (§ 10.2).

## 17. Le moment de la vidéo (PLAN § 7.3, d'après R-UI § 5.12 ; à valider par Florent)

- **2:00 – 2:05 :** la phrase tapée dans le chat ; la carte du brouillon dans le volet (les règles, le budget total) ; la fenêtre de confirmation ; « oui ».
- **2:05 – 2:15 :** la ligne de l'agent passe de « *Starting 1/7… 7/7* » (un lien par étape) à « *Running* ».
- **2:15 – 2:25 :** « *What did my agent do tonight?* » : le détail, les décisions, leurs raisons, le geste V1 contre V2, les liens HashScan.
- **2:25 – 2:35 :** `fleet_test_vault(200)` : la ligne rouge « *Refused by vault* » et le toast ; on clique le lien HashScan.
- **2:35 – 2:40 :** l'arrêt (touche `s`) : « *Stopped* », allocations à 0. Seulement si le test de la règle I8 passe.
- **Le tournage** (PLAN § 9.14 ; CRITIQUE M6) :
  - le terminal en plein écran ; le volet ouvert par `/<nom>` (ouvert par le mod lui-même, il demanderait 144 colonnes) ;
  - le volet fait ≈ 46 colonnes : une grande police au tournage, ou un zoom au montage.
- Le texte complet de l'acte 3 est dans `../DEMO.md` § 2.

## 18. Ce qui reste à vérifier : le test S8 (jeudi 19 h 10 – 20 h 30, couloir D ; R-UI § 6.4, PLAN § 9.10)

1. `claude plugin test` dans un dossier vide, sur les 6 machines (les 5 de l'équipe et celle du tournage) : « *no hooks module to load* » veut dire que les mods peuvent se charger.
2. [À VÉRIFIER] Une fenêtre de confirmation du MCP, lancée par un `$.mcp.call` du mod, s'affiche-t-elle ? Sinon : § 10.2.
3. [À VÉRIFIER] Dans l'application de bureau, le volet d'un mod peut-il aller à gauche ? Et dans VS Code, à côté du chat ?
4. [À VÉRIFIER] Le nom exact du serveur MCP du module, vu par `$.mcp.call` (`plugin:<nom>:<serveur>` d'après la doc).
5. [À VÉRIFIER] `--marketplace` accepte-t-il une étiquette (`#v0.x`) ?
6. [À VÉRIFIER, au test S4] La version d'OpenCode des testeurs (1.19.6 ou 2.4.x) ; l'élicitation sans champ dans OpenCode 1.19.6.
7. **Réglé** (VERIFS-2 § 6.3) : le format des liens HashScan (§ 10.4).
8. Les versions testées : 2.1.331 (stable) et 2.1.334 (latest).

**La décision de minuit** (lignes à écrire dans `docs/spikes.md`) :
- les mods se chargent-ils sur les 6 machines ?
- le volet : à droite (terminal), ou à gauche (application de bureau) ? Si la gauche marche dans l'application de bureau, l'acte 3 s'y filme ; sinon, à droite dans le terminal (les choix par défaut, en tête de cette spec) ;
- la fenêtre s'affiche-t-elle pour un appel du mod ? Sinon, laquelle des deux voies du § 10.2 ;
- OpenCode : quelle version pour la démo, quel format.
