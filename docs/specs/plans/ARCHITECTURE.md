# Architecture de `<nom>` : les pièces, les flux, les règles de sécurité

> **En une ligne :** quatre lieux :
> - le **poste du développeur** : son agent de code ; **le module Claude Code `<nom>`, avec le panneau des agents en ligne à côté du chat** ; notre pont local ; notre MCP ; son portefeuille plafonné et, pour la flotte, un portefeuille propriétaire séparé ;
> - des **machines scellées Intel TDX** chez Phala (la passerelle d'IA, les compétences, l'hôte des agents) ;
> - **Hedera** (vérification des machines, argent, registres, journaux, coffres, identités ERC-8004) ;
> - **notre site et nos services** (boutique, preuves, indexeur et `/api/fleet`, crédit de démo, découverte).
>
> Le modèle d'IA tourne chez un fournisseur à GPU confidentiel, dont **notre** machine vérifie la preuve avant chaque session.

- **Date :** 1/12/2026 (mis à jour le 2/12 au soir : équipe à 5, panneau des agents, modèles d'agents, standards). Une 1re mise à jour date du 1/12 au soir, après les audits A1 à A5. **Statut :** spec de préparation, **aucun code** (règle Classic : le code commence le jeudi 3/12 à 18 h). Les noms de fichiers ci-dessous décrivent le dépôt **à créer** jeudi. Le nom du produit n'est pas choisi : on écrit `<nom>`.
- **Étiquettes :** VERIFIED · COMPUTED · ESTIMATED · OPINION · [À VÉRIFIER]. Ce qui touche Hedera est confirmé ou corrigé dans `HEDERA.md`, dans `research/VERIFS-avant-jeudi-2026-12-01.md` (citée « recherche A3 »), et dans les recherches du 2/12 : R-UI (le panneau), R-TYPES (les modèles d'agents), R-ERC (les standards), VERIFS-2 (les vérifications), CRITIQUE (la critique du plan à 5) et le PLAN à cinq. Leurs fichiers sont listés dans `specs/README.md`.
- **Les noms :** « spec S1 » à « spec S7 » = les fichiers de `specs/` ; « test S0 » à « test S9 » = les tests du jeudi soir (`SPIKES.md`). Le test S8 (les mods et le panneau) et le test S9 (les oracles et les places d'échange) sont nouveaux le 2/12.
- **L'équipe compte 5 personnes** (le 2/12) : cinq couloirs, de A à E (A JB, B Florent, C [prénom 3], D [prénom 4], E [prénom 5]). Qui possède quel dossier : § 6.

---

## 1. Le schéma

```
 POSTE DU DÉVELOPPEUR                          MACHINES SCELLÉES (Intel TDX, Phala Cloud)          FOURNISSEUR DU MODÈLE
 ─────────────────────                         ──────────────────────────────────────────          ─────────────────────
 Claude Code (terminal, onglet Code, VS Code)  ┌ passerelle d'IA (gateway)  ───────── TLS épinglé ──► GPU confidentiel
   └ module <nom> (un seul paquet, spec S7) :  │   vérifie le GPU avant chaque session                (RedPill aci/1, NEAR AI :
     · mod : volet « Online agents », bande,   │   vend du crédit en x402 · registre HCS              Intel TDX + NVIDIA)
       notifications, /<nom> ; il lit l'API    │   identité ERC-8004
       et le mirror node ; aucune clé, aucune  │
       signature (I15)                         │
     · serveur MCP · compétences               │
 OpenCode / Claude Code                        │
   │  (API OpenAI ou Anthropic)                │
   ▼                                           │
 pont local  <nom> bridge ── chiffré HPKE ────►┤
   │ vérifie la machine et le payTo (I16)      ├ compétences scellées (video-cut, subtitle-burn du créateur extérieur)
   │ AVANT d'envoyer · paie · vérifie le reçu  │   porte (réseau, x402, partage, registre)  +  ouvrier (SANS réseau, ffmpeg)
   │ compteur de fuites                        │
 MCP local  <nom> mcp                          └ hôte de la flotte (Smart DCA+, Sentinelle… : une recette par modèle)
   │ skill_* · store_* · fleet_* · wallet          clé de chaque agent née dedans · Hedera Agent Kit v4
   │ dépense de la flotte : confirmée (I15)          │   chaque machine et chaque agent = un compte Hedera né dans l'enclave
 portefeuilles (~/.config/<nom>/)                    │
   │ plafonné (init) · propriétaire (flotte)         │
   │ agents.json (lu par le MCP seul)                │
   ▼                                                 ▼
 ═══════════════════════════════════════  HEDERA (réseau de test)  ═══════════════════════════════════════
  EVM : EnclaveRegistry (+ DCAP d'Automata) · SkillRegistry · ReceiptVotes · AgentVault (proposé : liste de jetons, deux routeurs, guardian)
        ERC-8004, déjà déployé : identité · validation (verdict « tee-attestation » écrit par EnclaveRegistry, P1) · réputation
        oracles, en lecture : Chainlink HBAR/USD · Supra (paire 432)
  HTS : USDC de Circle 0.0.429274 (ni permit ni EIP-3009) · x402 « exact » via Blocky402 (un seul payTo) · transferts à plusieurs destinataires (le partage)
  Allocations HIP-336 (le réseau refuse au-delà) · Schedule Service (réveils, P2) · SaucerSwap V2 et V1 (échanges de l'agent de nuit, USDC 0.0.5449)
  HCS : machines · skills (HCS-2) · verify · ledger-<agent> (recettes et coûts) · journal-<agent> · orders-<agent> (1er message : set-rules)
  mirror node : lecture de tout ce qui précède (REST)
 ═══════════════════════════════════════════════════════════════════════════════════════════════════════
   ▲
 SITE ET SERVICES (notre serveur)
  site : boutique · preuves · registres des agents · page de l'agent (le panneau du juge sans Claude Code) · modèles d'agents · compteur
         bouton « compétence piégée » · mesure · /.well-known/ (agent-skills, ucp, agent-registration.json)
  indexeur (lit le mirror node ; classe les revenus : externes, financés par nous, nôtres) · GET /api/fleet (lu par le volet) · crédit de démo
  demo-runner (le bouton) · faux pirate (valeurs factices marquées seulement) · vérificateur
```

**Lire le schéma : le panneau** (spec S7) :
- le volet du mod lit **notre API** (`GET /api/fleet`, toutes les 15 s quand il est visible) et, en repli, **le mirror node** et Hashio, par `$.http.fetch` ;
- ses boutons appellent **le MCP local** par `$.mcp.call` ;
- le MCP demande la **confirmation** de toute dépense de la flotte (règle I15), puis signe avec le **portefeuille propriétaire** ;
- **le mod ne lit aucune clé et ne signe rien.** Dans le terminal, le volet est **à droite** du chat ; la gauche y est impossible ; dans l'application de bureau, c'est à vérifier au test S8.

---

## 2. La chaîne de confiance : ce que l'utilisateur n'a pas besoin de croire

| Maillon | Qui vérifie | Comment | Si ça échoue |
|---|---|---|---|
| **0. La machine** (notre enclave) | **un contrat de Hedera** | Preuve d'Intel (quote DCAP) vérifiée dans `EnclaveRegistry` ; empreinte du logiciel (MRTD, RTMR, hash du compose) comparée à la liste permise, **sur une image système de production seulement, dstack 0.6.6, et pour le compose exact que nous avons construit : sans `dev-box`, journaux fermés** (I14) ; la clé de la machine est dans la preuve (REPORTDATA). **En P1, le contrat écrit aussi son verdict « *tee-attestation* » dans le registre de validation d'ERC-8004** (spec S1 § 1) | pas d'admission ; le pont refuse d'envoyer un octet ; le paiement est refusé ; pas de verdict |
| **1. Le GPU du fournisseur** | **notre enclave**, à chaque session | Rapport `aci/1` de RedPill (`/v1/aci/attestation`, avec un nonce frais), vérifié par `@phala/aci-verifier`, qui épingle la clé TLS ; chaque reçu de RedPill vérifié ; preuve NVIDIA du modèle utilisé ; l'empreinte de cette vérification est mise dans chaque reçu (spec S2 § 2) | la passerelle refuse de transmettre (échec fermé) ; le compteur l'affiche |
| **2. Le paiement** | **Hedera**, et **le pont** avant de signer | **Avant de payer, le pont vérifie que le `payTo` est une clé admise pour le rôle attendu, égale à l'`agentWallet` de l'identité ERC-8004 de la machine** (I16, P1) ; paiement x402 en USDC vers le compte de la machine, visible sur HashScan ; reçu signé par la clé admise ; recette et coûts écrits sur le registre HCS de la machine, **coûts hors chaîne déclarés** compris | un `payTo` douteux : rien de signé ; pas de reçu, pas de service ; un reçu sans paiement ne compte pas pour voter |
| **3. La compétence** | **le pont local et le registre** | Empreinte du paquet et de l'image comparées à `SkillRegistry` ; l'image admise est **celle que le vérificateur a construite depuis la source** (I13) ; le `SKILL.md` est généré par nous à partir du manifeste ; une compétence `flagged` ne s'installe qu'après confirmation | pas d'installation |
| **4. L'agent de nuit** | **le réseau Hedera et le contrat `AgentVault`** | La clé de l'agent est signée à la naissance par une machine admise ; le budget total tient dans **deux allocations HIP-336**, une par jeton (le réseau refuse au-delà) ; chaque dépense passe par les règles du coffre (plafonds par jeton, destinataires, date, arrêt) ; en P1, une Sentinelle peut mettre le coffre en pause, et rien d'autre (I17, proposé) | le réseau ou le contrat refuse ; le propriétaire coupe les allocations sans l'enclave |
| **5. Le panneau et ses boutons** (spec S7) | **personne n'a besoin de le croire** : le MCP local demande l'accord ; le coffre et le réseau bornent | Le mod ne lit que des données publiques (notre indexeur, le mirror node) et **ne signe rien** ; un bouton appelle le MCP ; **pour une dépense de la flotte, le MCP ouvre une fenêtre de confirmation avec un champ obligatoire** (I15), puis signe avec le portefeuille propriétaire ; la raison écrite par l'IA d'un agent est filtrée et seulement affichée | sans accord valide, rien n'est signé ; un accord donné à tort reste borné par le coffre et l'allocation |

**Ce qu'on ne prétend pas** (à dire nous-mêmes, `DEMO.md` § 4) :
- on fait confiance au matériel d'Intel et de NVIDIA. Les attaques physiques existent (TEE.fail) ;
- l'enclave transmet en clair, dans un TLS épinglé, au GPU vérifié : « *0 octet en clair vers une machine non vérifiée* », et non « 0 octet » ;
- la vérification du GPU passe en partie par la passerelle de RedPill, qui vérifie ses fournisseurs de GPU : nous vérifions sa machine, ses reçus et, pour le modèle utilisé, la preuve NVIDIA ;
- seuls des **modèles ouverts** tournent scellés ;
- le statut « vérifiée » d'une compétence vient de **notre** chaîne de vérification (centralisée en v1, à dire) ; une compétence `flagged` est admise parce que la boîte sans réseau la rend inoffensive, pas parce que la détection attrape tout ;
- la passerelle paie son modèle **hors chaîne** : elle déclare ce coût dans son registre, mais elle n'est pas notre exemple d'agent rentable (c'est `video-cut`) ;
- **le panneau ne protège pas l'argent** : c'est le coffre et le réseau. Il ne prévient que pendant qu'une session de Claude Code est ouverte ;
- **la fenêtre de confirmation n'est pas « réservée à un humain »** : un crochet `Elicitation` de l'utilisateur peut y répondre seul (VERIFIED, CRITIQUE I4). On dit : « *a human confirms in a dialog, and the vault and the network cap the spend anyway* » ;
- **le verdict « *tee-attestation* »** d'ERC-8004 est écrit par notre contrat (route A), ou par notre vérificateur (route C) : on dit lequel. Et les registres d'ERC-8004 sont des proxys que leur propriétaire peut modifier (VERIFIED, CRITIQUE I14) ;
- **l'agent exécute les règles de son propriétaire ; il ne recommande rien.** Sa décision d'IA est prise par DeepSeek dans l'enclave, pas par Claude, et elle est affichée comme telle (spec S6 § 7).

---

## 3. Les flux, pas à pas

### F1 — Admettre une machine (une fois par démarrage de VM)

1. La VM démarre chez Phala sur l'**image système de production dstack 0.6.6**, avec l'image de l'application épinglée par son `sha256` (spec S2 § 3 et § 4) :
   - **toujours `phala deploy --image dstack-0.6.6`** : Phala propose dstack 0.6.7 depuis le 2/12, et la CLI prend la plus récente par défaut (VERIFIED, VERIFS-2 § 5.3) ;
   - **aucun accès SSH** (I14) : ni une ancienne image « dev » (0.5.x), ni un conteneur `dev-box` (la façon de dstack 0.6 d'ouvrir le SSH). Le `dev-box` changerait l'empreinte du compose, que le contrat n'admet pas ;
   - **les journaux restent dedans** : `public_logs: false` et `public_sysinfo: false` dans le compose. Ce réglage est mesuré dans l'empreinte (VERIFIED, VERIFS-2 § 5).
2. Le kit d'enclave tire, **en mémoire** et au hasard (jamais par le service de clés de Phala) :
   - une clé secp256k1, pour signer les reçus et servir de compte Hedera de la machine ;
   - une clé X25519, pour HPKE.
3. Il demande la preuve d'Intel à dstack, avec `REPORTDATA = sha256(adresse EVM ‖ clé publique HPKE ‖ rôle)`, par `client.attest(reportData)` du SDK `@phala/dstack-sdk` 0.6.0. La preuve brute est dans `platform.data.quote` ; l'ancien `getQuote` est obsolète (VERIFIED, recherche A3 § 4).
4. Il publie `/attestation` : la preuve, le journal d'événements, le hash du compose, ses clés publiques.
5. **L'opérateur** (un script, ou le « registrar » dans la VM) :
   - envoie **25 HBAR** au compte de la machine : sa création et ses frais HCS jusqu'au 10/12 (≈ 1 600 messages, COMPUTED), écrits comme un coût dans son registre ;
   - envoie `admit(quote, rôle, adresse, cléHPKE)` à `EnclaveRegistry` sur Hedera. C'est une transaction « jumbo », parce que la preuve fait plusieurs Ko (`HEDERA.md`).
6. Le contrat :
   - vérifie la preuve par le vérificateur DCAP d'Automata ;
   - lit l'empreinte du logiciel ;
   - vérifie qu'elle est permise pour ce rôle, sur une image système de production ;
   - vérifie le REPORTDATA ;
   - enregistre `clé → (rôle, empreinte, expiration)` ;
   - émet `EnclaveAdmitted`.
7. Une copie de la preuve brute part sur le fil HCS `machines` (relisible et rejouable par tous).
8. **Renouvellement :** l'admission vaut **8 jours** (spec S1 § 1, spec S2 § 3), ce qui couvre l'événement jusqu'au 10/12 ; le script surveille l'expiration. Une VM redémarrée = de nouvelles clés = une nouvelle admission (≈ 12 HBAR).
9. **L'identité, puis le verdict** (spec S2 § 1 ; spec S1 § 1) :
   - **(P0)** la clé de la machine s'inscrit dans le registre d'identité d'**ERC-8004** (`0x8004A818…BD9e`). Son `agentWallet` est son compte, donc son `payTo` ;
   - **(P1)** elle demande un verdict au registre de validation d'ERC-8004 (`0x8004Cb1BF31DAf7788923b405b754f57acEB4272`), en nommant `EnclaveRegistry` comme validateur. N'importe qui déclenche ensuite la réponse : le contrat ne répond `validationResponse(…, 100, …, "tdx-dcap")` que si la clé est admise **au moment de l'appel**. Le verdict « *tee-attestation* » est ainsi écrit par un contrat, pas par une personne.

**Leçon d'ArcHive à ne pas oublier :** l'empreinte (RTMR0) change avec la **taille** de la VM. Il faut une empreinte permise par taille, mesurée jeudi soir.

### F2 — Une requête d'IA privée (OpenCode)

0. **Avant, `npx <nom> init`** (spec S3 § 1) :
   - le portefeuille est créé ; il reçoit ≈ 1 HBAR de frais (le robinet web de Hedera, ou notre faucet) ;
   - son compte « creux » (créé par l'envoi vers son adresse EVM) est **complété** par une 1re transaction : sans elle, il ne pourrait pas payer en x402 ;
   - l'utilisateur demande 20 USDC de Circle avec son `0.0.x` (des revenus **externes** pour nous), ou prend notre crédit de démo (compté « nôtre ») ;
   - `init` déclare le pont comme fournisseur d'OpenCode, **au format de sa version** : `providers` et `mcp.servers` pour OpenCode 2, l'ancien `provider` pour 1.19.6 (VERIFIED, R-UI § 2.3 : le format `providers` est celui d'OpenCode 2) ;
   - `init` installe **le module Claude Code** (le panneau, le serveur MCP, les compétences) par `claude plugin install <nom> --marketplace <org>/<nom>`, à la place de `claude mcp add` (spec S3 § 1, spec S7 § 3.3).
1. OpenCode appelle `http://127.0.0.1:<port>/v1/chat/completions` (le pont local).
2. **Au début de la session**, le pont :
   - lit sur Hedera que la clé de la passerelle est admise, et pour quel rôle ;
   - lit `/model-attestation` de la passerelle, c'est-à-dire la vérification du GPU du fournisseur, faite et signée par la passerelle (rapport `aci/1` de RedPill, lu sur `/v1/aci/attestation` et vérifié par `@phala/aci-verifier` : preuve Intel TDX, preuve NVIDIA, clés TLS et de signature, commit du code de leur passerelle ; VERIFIED le 1/12, recherche A3 § 5).
3. Il chiffre la requête pour la clé HPKE de la passerelle.
4. **Le paiement** (x402 `exact` sur Hedera : **un seul destinataire, prix fixe, frais payés par le facilitateur**, VERIFIED) :
   - **(P1) d'abord, le `payTo`** : le pont vérifie que le `payTo` de la réponse 402 est une clé admise **maintenant** pour `inference`, égale à l'`agentWallet` de l'identité ERC-8004 de la passerelle. Sinon : refus, rien de signé (I16 ; l'idée d'ERC-8478, R-ERC § 3.1) ;
   - le premier appel achète un **paquet de crédit**, payé **au compte de la passerelle** (`payTo`) via Blocky402 ; la passerelle rend un jeton de crédit signé ;
   - le prix a **une marge** sur le coût du modèle (spec S2 § 2) : **0,15 USDC les 10 requêtes avec DeepSeek V4.1 Flash**, le modèle par défaut ; 0,50 USDC avec GLM-5.3, en option ;
   - l'achat compte comme un appel : le plafond par appel du portefeuille (0,20 USDC) est au moins égal au prix du paquet ;
   - les appels suivants consomment le crédit, sans attendre un règlement à chaque fois ;
   - un agent sans crédit peut aussi payer un appel unique en x402 (0,015 USDC avec DeepSeek V4.1 Flash) ;
   - pourquoi des paquets : Blocky402 testnet laisse passer ≈ 50 appels payés par minute pour toute la passerelle (COMPUTED, recherche A3 § 8).
5. La passerelle :
   - déchiffre ;
   - transmet au GPU vérifié ;
   - signe le reçu `{appel, payeur, montant, hash(requête), hash(réponse), hash(vérification du GPU), tx Hedera ou jeton de crédit}` ;
   - écrit la recette dans **son registre HCS** `ledger-<passerelle>`, avec le compte du payeur. L'indexeur le classe : externe, financé par nous ou nôtre (spec S4 § 2). Ses coûts hors chaîne (le modèle, la VM) y sont **déclarés** ;
   - répond.
6. Le pont vérifie la signature du reçu avec la clé admise, puis compte les octets envoyés : « *Sent in clear to unverified machines: 0 B* ».

**Leçon d'ArcHive :**
- relever tout de suite les limites (taille de requête ≥ 1 Mo, 4 096 à 8 192 jetons de sortie, plusieurs appels en attente par payeur) : Claude Code envoie 60 à 100 Ko par requête ;
- servir sans attendre la finalité du règlement, avec un plafond d'impayés par payeur.

### F3 — Installer une compétence

1. `skill_add video-cut`, ou une phrase à l'agent.
2. Le MCP lit `SkillRegistry` : version, empreinte du paquet, empreinte de l'image, prix, partage, statut, hash du rapport.
3. **Selon le statut :** `verified` → on continue ; `flagged` → on continue **seulement après une confirmation explicite**, rapport affiché ; `pending`, `rejected` ou `revoked` → refus.
4. Il télécharge le paquet (manifeste et métadonnées : **pas de code du créateur sur le poste** pour une compétence scellée).
5. Il vérifie l'empreinte.
6. Il **génère** le `SKILL.md` à partir du manifeste, sans un mot libre du créateur (sauf le résumé filtré, 120 caractères au plus).
7. Il l'écrit dans `~/.claude/skills/<nom-compétence>/` (lu aussi par OpenCode) et dans `~/.config/opencode/skills/` si besoin.

### F4 — Utiliser une compétence scellée (`video-cut`)

1. L'agent appelle l'outil MCP `skill_run(video-cut, fichiers, consigne)`.
2. Le MCP :
   - vérifie l'admission de la machine de la compétence sur Hedera ;
   - chiffre les fichiers (AES-GCM, clé transmise dans l'enveloppe HPKE) ;
   - les envoie à la **porte** de la compétence ;
   - **(P1) vérifie le `payTo`** : une clé admise pour `skill:<id>`, égale à l'`agentWallet` de l'identité ERC-8004 de la machine (I16) ;
   - paie par x402 (`exact`, prix fixe, 0,05 USDC), sous les plafonds I11, **sans fenêtre de confirmation** (la règle I15 ne vise que la flotte). **Le paiement va au compte de la machine** (`payTo`, seul destinataire permis par x402 sur Hedera, VERIFIED).
3. La porte :
   - déchiffre dans le dossier partagé `/in` ;
   - **achète** à la passerelle d'IA, en x402 depuis son propre compte, un **plan de montage** (un appel unique, 0,015 USDC), à partir de la liste des scènes, des durées et des volumes mesurés par ffmpeg. C'est **sa dépense sur la chaîne** : `video-cut` est le **héros du prix « *Most Profitable Agent* »** ;
   - lance l'**ouvrier sans réseau** (`network_mode: none`), qui exécute le code du créateur et ffmpeg, de `/in` vers `/out` ;
   - chiffre le résultat pour le payeur ;
   - signe le reçu ;
   - **paie ses parts** : un transfert Hedera à plusieurs destinataires (créateur 85 %, opérateur 10 %, plateforme 5 %), signé par la clé de la machine. La base de ce partage (le prix entier, ou ce qui reste après le plan d'IA) est **à trancher** : spec S5 § 5 ;
   - écrit la recette et les coûts dans son registre HCS `ledger-<compétence>` : l'USDC payé sur Hedera, les frais en HBAR, les coûts hors chaîne déclarés.
4. Le MCP vérifie le reçu, déchiffre et écrit `promo.mp4` dans le dépôt.
5. **La compétence du créateur extérieur** (`subtitle-burn`) suit le même chemin, sur sa propre machine admise ; c'est **son** compte qui reçoit 85 %.

### F5 — Publier une compétence (créateur)

1. Le créateur écrit son code avec notre gabarit (un manifeste, un `Dockerfile` à partir de notre image de base).
2. `<nom> skill publish` :
   - inscrit la version dans `SkillRegistry` (`publish`, statut `pending`), avec le prix, le partage, l'adresse du créateur et ses empreintes ;
   - envoie le dépôt et le manifeste au **vérificateur**.
3. Le vérificateur :
   - **construit l'image depuis la source** (jamais une image fournie toute faite), avec le compose de notre gabarit, et calcule son empreinte ; c'est cette image, poussée et épinglée, qui tournera (I13) ;
   - fait l'analyse par règles (appels réseau, lectures hors de `/in`, code obscurci, secrets) ;
   - fait l'essai **sans réseau** sur des entrées de test ;
   - écrit un rapport.
4. `setStatus` met le statut (`verified`, `flagged` ou `rejected`), le hash du rapport et les empreintes **mesurées**. Le contrat **refuse `verified` et `flagged` si l'empreinte mesurée diffère de celle publiée** (I13). Une ligne part sur le fil HCS-2 `skills`, une autre sur `verify`.
5. Si le statut est `verified` ou `flagged`, la plateforme ajoute l'empreinte **du vérificateur** à la liste permise du rôle `skill:<id>` (`allowImage`). Une VM qui la fait tourner peut alors être admise (F1). Une compétence `rejected` n'est jamais autorisée.

### F6 — Voter

1. Le payeur présente son **reçu signé** par une machine admise.
2. `ReceiptVotes` vérifie :
   - que la clé du signataire est admise pour cette compétence, ou l'a été ;
   - que le payeur est l'appelant ;
   - que le reçu n'a pas déjà voté.
3. Le vote compte avec un poids égal au montant payé. Le site affiche « **coût d'un faux avis** » : ce que le faussaire perd réellement (la part qui ne lui revient pas).

### F7 — Un agent de nuit (le détail est dans la spec S6)

1. **La phrase, le brouillon, l'accord** (spec S7 § 7) :
   - l'utilisateur écrit, dans Claude Code : « *buy HBAR every hour when it's cheap, max 2 USDC a day, for a week* » ;
   - `fleet_plan` **transcrit** la phrase en règles chiffrées et en budget total, et rend un brouillon. **Rien n'est signé, rien n'est recommandé** ;
   - le volet du panneau montre **la carte du brouillon** (sans volet, Claude l'écrit dans le chat) ;
   - `fleet_launch(idDuBrouillon)` ouvre **la fenêtre de confirmation du MCP, avec un champ obligatoire** (I15), **avec le budget total**. C'est l'étape 1 des 7 étapes que le volet montre (« *Starting 1/7… 7/7* », un lien par étape) ;
   - tout ce qui suit est signé par le **portefeuille propriétaire** (`~/.config/<nom>/owner.json`), jamais par celui d'`init`.
2. **Le coffre d'abord, avant la naissance de l'agent.** Le propriétaire :
   - crée son `AgentVault` sur Hedera (par jeton : plafond par 24 h et maximum par opération ; sous-plafond de `topUp` ; destinataires permis, dont le routeur de SaucerSwap, et les deux routeurs V1 et V2 si le coffre générique est validé ; date de fin). Le coffre s'associe à l'USDC de SaucerSwap `0.0.5449` ;
   - lui donne **deux allocations HIP-336** (le budget total, **le réseau refuse au-delà**), sans déposer son argent : en USDC de SaucerSwap pour `swap`, en USDC de Circle pour `topUp` et `pay` ;
   - crée le fil `orders-<agent>`, où **seul le propriétaire** peut écrire, et y publie en 1er message `set-rules` : le JSON des règles et son hash (celui que rend `policyOf`, § 5.9).
3. L'**hôte de la flotte** (machine admise) :
   - tire la clé de l'agent en mémoire (c'est son compte Hedera) ;
   - signe le **certificat de naissance** `{clé de l'agent, propriétaire, modèle, hash des règles, coffre}` avec sa propre clé admise ;
   - après l'envoi des HBAR de l'agent par le propriétaire, crée le fil `journal-<agent>`, où **seule la clé de l'agent** peut écrire (c'est la 1re transaction de l'agent, qui complète son compte) ;
   - inscrit l'agent dans **ERC-8004** (identité ; son `agentWallet` est son compte, § 5.8).
4. Le propriétaire enregistre la clé de l'agent et le certificat dans le coffre, qui les vérifie (I6). Le MCP écrit l'agent dans `~/.config/<nom>/agents.json` (§ 5.6).
5. L'agent tourne (« *Smart DCA* », puis « *Smart DCA+* », `specs/S6-flotte.md` § 2). Toutes les heures, il :
   - lit **deux oracles** (Chainlink et Supra) et refuse de décider s'ils s'écartent de plus de 3 %, ou si un prix a plus de 3 h ; il compare **le pool à lui-même** (sa moyenne, V1 contre V2), **jamais le pool à l'oracle** : le pool de test cote le HBAR ≈ 47 fois trop cher (COMPUTED par R-TYPES) ;
   - **achète sa décision** à la passerelle d'IA en x402, avec l'USDC de Circle reçu par `topUp`. L'IA choisit le moment et la taille, dans les bornes des règles ;
   - échange **par le coffre** (`swap`, en USDC de SaucerSwap, sur la place qui donne le plus, V2 ou V1 ; le coffre donne au routeur l'allocation du montant, et le résultat va au propriétaire) ;
   - écrit la décision, sa raison (200 caractères au plus, filtrée) et la transaction dans son journal HCS.
6. Le propriétaire, depuis Claude Code (le panneau, ou les outils `fleet_*` dans le chat ; flux F9) :
   - `fleet_logs` lit le journal ;
   - `fleet_pause` et `fleet_stop` écrivent un ordre HCS (suivi par l'hôte en quelques secondes) **et** appellent `pause` ou `kill` sur le coffre, ce qui marche même si l'enclave est morte ;
   - `fleet_resume` relance ; `fleet_topup` recharge, sous la fenêtre de confirmation (I15).
7. **La démo du refus :** en marche normale, l'hôte vérifie les règles avant de demander. Pour montrer le refus **de la chaîne**, l'outil `fleet_test_vault` (sous la fenêtre de confirmation, I15) fait signer par la clé de l'agent un `swap` de 200 USDC, **sans** ce contrôle local (« *we skip our own check to show the vault's* »). Le coffre annule la transaction (`CONTRACT_REVERT_EXECUTED` sur HashScan) ; l'agent l'écrit dans son journal ; le volet montre la ligne rouge « *Refused by vault* » et un toast.

### F8 — Le compteur de fuites et la mesure

1. **Sur le poste :** le pont compte, par destination, les octets envoyés **en clair** et les octets chiffrés vers des machines admises. Les fichiers du dépôt sont reconnus en local, ligne par ligne (sans les envoyer nulle part).
2. **La mesure « avant »** : un relais de journalisation devant le fournisseur habituel (Anthropic ou OpenAI) pour une même tâche scriptée, sur 3 à 5 dépôts publics choisis **avant** jeudi, plus un dépôt d'essai **fabriqué** qui contient un faux `.env`. On passe `gitleaks` sur ce qui est parti.
   - Le protocole est **figé mercredi** : l'agent et sa version, le modèle, le fournisseur, les permissions, un poste ou un conteneur propre (spec S3 § 4) ;
   - **le relais ne garde jamais les en-têtes** (la clé d'API y passe).
3. On rejoue avec `<nom>` et on publie tout (scripts, dépôts, tâche, limites : « *5 dépôts, pas une statistique* »).

### F9 — Le panneau : piloter ses agents depuis Claude Code (le détail est dans la spec S7)

0. **Avant :** `npx <nom> init` a installé le module Claude Code. `/<nom>` ouvre le volet « *Online agents* » : à droite du chat dans le terminal en plein écran (la gauche y est impossible) ; dans l'onglet Code de l'application de bureau, peut-être ailleurs (à vérifier au test S8).
1. **Lire, sans clé :**
   - le mod appelle `fleet_list` par `$.mcp.call` : la liste des agents, et le compte propriétaire **public** ;
   - puis `GET /api/fleet?owner=<0.0.x>` par `$.http.fetch` : toutes les 15 s quand le volet est visible, toutes les 60 s sinon ;
   - en repli, le mirror node et Hashio, toutes les 30 s, avec « *source: mirror node* » affiché.
2. **Montrer :**
   - les agents groupés par état (« *To check* » en tête, puis *Running*, *Paused*, *Stopped*) ; les 7 états de la spec S7 § 5 ;
   - par agent : le modèle d'agent et le modèle d'IA, le budget du jour et ses plafonds, la dernière action et son lien HashScan, le prochain tour ;
   - dans la bande : le compteur (« *3 online agents · 0.42 USDC today · 1 to check* ») ; des toasts pour un échange et pour un refus.
3. **Commander :** un bouton (*Pause*, *Resume*, *Stop*, *Top up*, *Log* ; *Approve* en P2) appelle l'outil `fleet_*` du MCP par `$.mcp.call`. **Le mod ne signe rien.**
4. **Confirmer :** pour une dépense de la flotte (lancer, recharger, essayer le coffre, feu vert), le MCP ouvre **sa fenêtre de confirmation, avec un champ obligatoire** (I15). Sans réponse valide, rien n'est signé. Si l'hôte ne sait pas l'afficher, le MCP refuse.
5. **Signer :** le MCP signe avec le portefeuille propriétaire : l'ordre sur `orders-<agent>`, **et** l'appel au coffre (`pause`, `unpause`, `kill`, les allocations, `approve`).
6. **Obéir :** l'hôte lit `orders-<agent>` en quelques secondes. **Le coffre reste la vraie barrière** : si l'hôte ou l'enclave est mort, `kill` et les allocations à 0 suffisent (I8).
7. **Prouver :** le volet montre « *HCS ✓ ↗ · vault ✓ ↗* », puis le nouvel état, lu sur la chaîne.
- **Sans volet** (terminal classique, VS Code étroit, mods coupés, OpenCode) : la bande, `/<nom>`, les outils `fleet_*` dans le chat, et la page de l'agent sur le site (spec S7 § 11).
- **Un juge sans agent** voit la flotte de démo, en lecture seule, sans bouton (spec S7 § 4.6).

### F10 — La Sentinelle (P1 ; le détail est dans la spec S6 § 2 bis)

1. Le propriétaire la lance d'une phrase (« *Watch my agents…* »), comme un autre agent (F7). Elle n'a **aucune allocation**.
2. Il nomme sa clé **`guardian`** dans chaque coffre à surveiller (proposé, spec S1 § 4.1).
3. Toutes les 1 à 5 min, elle lit Chainlink et Supra (le prix et son âge), chaque coffre (la dépense du jour, sa vitesse, les refus) et le solde en HBAR de chaque agent.
4. Si les oracles s'écartent de plus de 5 %, si un prix est figé, si un agent dépense anormalement vite, ou s'il a moins de 5 HBAR : elle appelle **`pause()`** sur le coffre concerné, puis l'écrit dans son journal HCS.
5. Le panneau montre l'agent en *Paused*, avec l'alerte. **Seul le propriétaire relance** (`fleet_resume`) : la Sentinelle ne peut que freiner (I17).
6. **L'essai :** `fleet_test_sentinel` lui donne une fausse lecture, **marquée TEST** ; la pause, elle, est vraie sur HashScan.

---

## 4. Les invariants de sécurité (chacun a un test automatique)

| # | Invariant | Où c'est appliqué | Test |
|---|---|---|---|
| I1 | Le pont n'envoie **aucun octet** à une machine dont la clé n'est pas admise sur Hedera pour ce rôle | pont local, MCP | une passerelle non admise → refus avant envoi |
| I2 | La passerelle ne transmet **rien** à un GPU dont la vérification a échoué ou a expiré | enclave passerelle | une fausse preuve du fournisseur → 503, aucun envoi |
| I3 | Le code du créateur n'a **aucun réseau** et ne voit que `/in` et `/out` | compose de la compétence | `curl` depuis l'ouvrier → échec ; lecture de `/etc/hostname` de la porte → échec |
| I4 | Le `SKILL.md` installé est **généré** ; aucun texte libre du créateur n'arrive à l'agent local (seulement le résumé filtré) | MCP, vérificateur | un manifeste avec une injection de prompt dans la description → refusé ou neutralisé |
| I5 | Une compétence ne s'installe que si son empreinte égale celle de `SkillRegistry` | MCP | un paquet modifié d'un octet → refus |
| I6 | Une clé d'agent n'est acceptée par le coffre que si une machine **admise** du rôle `fleet-host` l'a signée, avec un certificat qui cite ce coffre | `AgentVault` | une clé « non née » → refus ; le certificat d'un autre coffre → refus |
| I7 | Le coffre refuse, **pour chaque jeton**, tout ce qui dépasse le plafond de 24 h ou le maximum par opération, va vers un destinataire non permis, ou arrive après la date de fin, pendant une pause ou après l'arrêt | `AgentVault` | les 5 cas (plafond de 24 h, maximum par opération, destinataire non permis, date de fin, arrêt ou pause), pour les deux jetons → refus |
| I8 | Le propriétaire peut **toujours** arrêter et couper le budget, sans l'enclave (il n'y a rien à retirer : l'argent reste sur son compte) | `AgentVault`, allocations | l'hôte éteint → `kill` passe ; allocations remises à 0 → tout `transferFrom` du coffre échoue |
| I9 | Chaque paiement et chaque requête servie donnent un reçu signé ; chaque reçu est une ligne (son hash) du registre HCS `ledger-<agent>` (il n'y a pas de fil `receipts`) | passerelle, porte | 10 requêtes sur un paquet → 1 achat sur HashScan, 10 reçus signés, 10 lignes HCS |
| I10 | Un reçu ne vote qu'une fois, et seulement pour son payeur | `ReceiptVotes` | le même reçu deux fois → refus ; un autre appelant → refus |
| I11 | Le portefeuille d'`init` respecte ses plafonds (0,20 USDC par appel, l'achat d'un paquet compris ; 1 USDC par jour), et les outils `fleet_*` ne signent jamais avec lui | pont, MCP | un prix de 2 USDC avec un plafond de 0,20 → refus sans signer ; un paquet à 0,15 → signé |
| I12 | Le crédit de démo est limité (par appareil et par IP) ; la démo en ligne ne peut pas être vidée ; chaque adresse servie est notée, et ses paiements ne comptent jamais comme externes | service faucet, indexeur | 3 demandes → 1 servie ; un paiement d'une adresse servie → classé « financé par nous » |
| **I13** | L'image admise pour `skill:<id>` est **celle que le vérificateur a construite depuis la source** | `SkillRegistry.setStatus`, plateforme (`allowImage`), vérificateur | un `imageId` publié différent de l'`imageId` mesuré → refus |
| **I14** (reformulé le 2/12) | **Aucune machine admise n'offre d'accès SSH.** Seules l'image système de production **dstack 0.6.6** (forcée par `--image`) et **l'empreinte exacte du compose que nous avons construit** sont permises. Donc : aucune ancienne image « dev » (0.5.x) ; et, sur dstack 0.6, qui n'a plus d'image « dev », aucun conteneur `dev-box` (il changerait l'empreinte du compose). Le compose garde aussi `public_logs: false` et `public_sysinfo: false` (VERIFS-2 § 5) | `EnclaveRegistry` (`allowOs`, `allowImage`, `admit`), script d'admission, construction du compose | les mesures système d'une image dev → `allowImage` et `admit` refusés ; **le compose construit ne contient aucun service `privileged: true`, `pid: host`, `network_mode: host` ni `uts: host`** ; il porte `public_logs: false` et `public_sysinfo: false` |
| **I15** (nouveau, 2/12) | **Le panneau (le mod) ne lit aucune clé et ne signe rien.** **Toute dépense de la flotte** lancée depuis le poste (lancer, recharger, essayer le coffre, donner le feu vert) passe par une **fenêtre de confirmation du MCP qui a au moins un champ obligatoire** (taper le budget total, ou cocher « *I confirm* », non coché par défaut) ; si l'hôte ne sait pas l'afficher, le MCP refuse. `skill_run` et le pont restent sous les plafonds I11, **sans fenêtre** | module Claude Code (`packages/claude-plugin/`), MCP local (`fleet_launch`, `fleet_topup`, `fleet_test_vault`, `fleet_approve`) | **une fenêtre vide, refusée, ou sans le champ obligatoire, ne dépense rien, sur OpenCode 2.x et 1.19.6, et dans Claude Code** (OpenCode 2 accepte tout seul une fenêtre sans champ : bogue n° 63463, CRITIQUE I4) ; `claude plugin validate` ne liste aucune lecture de fichier (`fs.read`) ; aucun texte dessiné ne ressemble à une clé |
| **I16** (nouveau, 2/12 ; P1) | Le pont et le MCP ne paient une machine (la passerelle, une compétence) **que si le `payTo` de la réponse 402 est une clé admise maintenant dans `EnclaveRegistry` pour le rôle attendu, et l'`agentWallet` de son identité ERC-8004** (l'idée d'ERC-8478, R-ERC § 3.1) | pont, MCP (`skill_run`) ; l'hôte applique la même vérification aux achats des agents (OPINION) | un `payTo` changé d'un seul caractère → refus, rien de signé |
| **I17** (proposé, à valider par JB) | Le rôle **`guardian`** d'un coffre (la Sentinelle) **ne peut que le mettre en pause** : jamais relancer, arrêter, dépenser ni changer les règles | `AgentVault` (spec S1 § 4.1) | le `guardian` appelle `pause` → accepté ; `unpause`, `kill`, `pay`, `topUp`, `swap` et un changement de règles → refusés |
| **I18** (P2, seulement si le feu vert est livré) | **Au-delà du seuil doux, rien ne s'exécute sans l'`approve` du propriétaire**, dans la fenêtre de validité | `AgentVault` (`requestLarge`, `approve`), MCP (`fleet_approve`, sous I15) | une dépense au-dessus du seuil sans accord → refus ; un accord expiré → refus ; un accord donné pour une autre demande → refus |

---

## 5. Les données (description, sans code)

### 5.1 Le manifeste d'une compétence

| Champ | Exemple | Remarque |
|---|---|---|
| `name`, `version` | `video-cut`, `1.0.0` | nom unique dans le registre |
| `summary` | « Cuts a short promo from video clips. » | **phrase courte, filtrée** (longueur, caractères, mots d'instruction) : c'est la seule ligne qui passe dans le `SKILL.md` |
| `tool` | nom, entrées (types, tailles maximales), sorties | sert à générer l'outil MCP et le `SKILL.md` |
| `runtime` | `sealed` ou `local` | `local` = une compétence qui tourne sur le poste (Obsidian), sans code exécutable du créateur, seulement des consignes générées |
| `image` | `ghcr.io/…@sha256:…` | épinglée par le hash ; c'est **l'image construite par le vérificateur depuis la source** (I13) |
| `permissions` | `network: none`, `files: in/out`, taille maximale | appliquées par le compose, pas par la bonne foi |
| `price` | `0.05 USDC` par appel | en USDC de Circle |
| `split` | créateur 8 500, opérateur 1 000, plateforme 500 (en points de base) | la somme fait 10 000 ; la base du partage reste à trancher (spec S5 § 5) |
| `creator` | compte Hedera (`0.0.x`) et adresse EVM | |

### 5.2 Le reçu

`{version, rôle, id de la compétence ou "inference", payeur, montant, id de la transaction Hedera ou id de session, hash de la requête, hash de la réponse, hash de la vérification du GPU (passerelle), horodatage, nonce}`, signé (secp256k1) par la clé admise. Seul son **hash** va sur HCS (un message HCS fait 1 Ko au plus), en **une ligne du registre `ledger-<agent>`** : il n'y a pas de fil `receipts`.

### 5.3 Le certificat de naissance d'un agent

`{clé de l'agent, propriétaire, hash du modèle d'agent, hash des règles, compte du coffre, date}`, signé par la clé admise de l'hôte de la flotte. Il cite le coffre : **le coffre existe donc avant la naissance de l'agent**.

### 5.4 Les règles du coffre

`{par jeton (USDC de Circle 0.0.429274, USDC de SaucerSwap 0.0.5449) : plafond par 24 h et maximum par opération ; sous-plafond de topUp (0,40 USDC de Circle par 24 h) ; destinataires permis (comptes ou contrats, dont le SwapRouter) ; date de fin ; en pause ; arrêté}`.

**Proposé le 2/12** (spec S1 § 4.1, à valider par JB) : `{une liste de jetons, chacun avec son plafond par 24 h et son maximum par opération (le WHBAR 0.0.15058 en P2) ; les deux routeurs, V2 0.0.1414040 et V1 0.0.19264 ; un guardian (une adresse, qui ne peut que mettre en pause) ; en P2, un seuil doux et une fenêtre de validité pour les accords}`.

### 5.5 Une ligne du registre `ledger-<agent>`

`{type, montant, jeton ou devise, contrepartie (son compte), id de la transaction Hedera (ou « hors chaîne »), hash du reçu, horodatage}`, signée par la clé de l'agent. Le type est l'un de :
- **recette** (la contrepartie est classée par l'indexeur : externe, financée par nous ou nôtre, spec S4 § 2) ;
- **coût en USDC payé sur Hedera** (un achat en x402, le partage) ;
- **frais en HBAR** ;
- **coût hors chaîne déclaré** (la VM, le modèle), avec son montant, marqué comme tel.

On dit : « *every on-chain gain and cost is on HCS; off-chain costs are declared there too* ».

### 5.6 Le registre local `agents.json`

`~/.config/<nom>/agents.json` : la liste des agents du propriétaire. Pour chacun : `{id, modèle d'agent, modèle d'IA, compte de l'agent, coffre, fil journal, fil orders, hash des règles, date de naissance}`. **Écrit par `fleet_launch`, lu par le MCP seul**, jamais par le mod (R-UI § 5.2). Ce que `fleet_list` en rend au panneau : spec S7 § 8.1.

### 5.7 Ce que lit le panneau : `GET /api/fleet`

Un JSON en cache, servi par l'indexeur (le contrat des champs, avec leurs noms proposés : spec S4 § 2.1). En mots (R-UI § 5.7) :
- **pour chaque agent :** son nom, son modèle d'agent et son modèle d'IA, son état et depuis quand, son compte, son coffre, ses deux fils, son numéro d'identité ERC-8004, l'admission de son hôte et son expiration, **la dépense du jour par jeton, les plafonds, les allocations restantes**, ses HBAR, sa dernière action (le texte, l'heure, le lien), son prochain tour, ses alertes ;
- **pour l'ensemble :** l'heure de la mise à jour et la source.
- Aucune clé : ce sont des données publiques.

### 5.8 La fiche ERC-8004 d'un agent (R-ERC § 3.1)

`{"type": "https://eips.ethereum.org/EIPS/eip-8004#registration-v1", nom, description, image, "services": [son adresse x402, notre MCP, la page de sa machine], "x402Support": true, "registrations": [{"agentRegistry": "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e", "agentId": …}], "supportedTrust": ["tee-attestation", "reputation"]}`.
- **Qui la possède :** la clé de l'agent elle-même. Son `agentWallet` vaut donc son adresse, c'est-à-dire **son `payTo`** (I16).
- Une VM redémarrée perd la clé, et l'identité avec : un nouvel agent, une nouvelle identité.
- Pour un agent de nuit, la fiche pointe aussi vers son certificat de naissance, son coffre et ses fils (spec S6 § 4 bis).

### 5.9 Le JSON des règles et son hash

- Le JSON des règles (§ 5.4) est publié en **1er message `set-rules`** du fil `orders-<agent>`, par le propriétaire, au lancement (spec S1 § 5).
- Son hash est celui que rend **`policyOf`** sur le coffre (à la façon d'ERC-8511, un brouillon de standard sur les règles publiques d'un compte d'agent ; proposé, spec S1 § 4.1). Chacun peut recalculer le hash et le comparer.
- Le panneau lit ces règles pour son détail (spec S7 § 4.3).

---

## 6. Le dépôt à créer jeudi (monorepo TypeScript)

```
<nom>/
  .claude/settings.json attribution coupée ("attribution": false) : aucun co-auteur IA dans les commits
  .claude-plugin/
    marketplace.json    la place de marché : elle liste le module Claude Code (packages/claude-plugin/)
  contracts/            Foundry : EnclaveRegistry (+ réponse de validation ERC-8004, P1), SkillRegistry, ReceiptVotes,
                        AgentVault (+ tests) ; scripts de déploiement Hedera
  deployments/          hedera-testnet.json (adresses des contrats) ; vault-*.json (l'adresse du coffre, écrite par C et N2-A)
  enclave/
    kit/                clés en mémoire, preuve dstack (attest), /attestation, HPKE, reçus, serveur x402, registre HCS, identité ERC-8004
    gateway/            passerelle d'IA (compatible OpenAI et Anthropic ; vérification du GPU du fournisseur)
    skill-base/         image de base des compétences (porte + ouvrier sans réseau)
    fleet-host/         hôte des agents (places, certificats, journal HCS, ERC-8004, Hedera Agent Kit)
      recipes/          une recette par modèle d'agent : règles, fonction de décision, fonctions du coffre permises
                        (Smart DCA+, Sentinelle, vendeur de données, ordre à seuil, feu vert)
  skills/
    video-cut/          la compétence de la démo
    trapped-demo/       la compétence piégée préparée (elle ne lit que demo-fixtures/fake.env et vise NOTRE faux pirate)
    obsidian/           compétence locale (P2)
  packages/
    cli/                npx <nom> : init, up, bridge, mcp, claude, skill, fleet, wallet, leaks
      src/mcp/fleet*    les outils fleet_* (couloir C) ; le reste du MCP et son index : couloir D
    sdk/                lecture Hedera (relais JSON-RPC réglable, mirror node), x402 client, HPKE, vérification des reçus
    claude-plugin/      LE MODULE CLAUDE CODE (spec S7), un seul module :
                        · plugin.json (nom, version, network.hosts : notre domaine, le mirror node, Hashio, thirdweb)
                        · le mod : le volet « Online agents », la ligne de la bande, les notifications, la commande /<nom>
                          (il lit l'API et le mirror node ; il appelle le MCP ; aucune lecture de fichier, aucune clé)
                        · la déclaration du serveur MCP (npx <nom> mcp)
                        · les compétences (SKILL.md)
                        · ses tests (claude plugin test, sur 4 surfaces)
    opencode-plugin/    (P2 ; nom de dossier proposé, OPINION) le greffon OpenCode 2, <nom>-opencode : le même panneau dans OpenCode (spec S7 § 12)
  services/
    api/                indexeur (mirror node) → JSON pour le site ; classe les revenus ; /api/fleet et /api/templates (le panneau)
    faucet/             crédit de démo (HBAR + USDC de test), limité ; note chaque adresse servie
    demo-runner/        lance trapped-demo dans la boutique pour le bouton du site (compte de démo, 2 USDC au plus)
    facilitator/        facilitateur x402 Hedera, si on l'héberge (sinon Blocky402 ; secours x402.org, Launa)
    verifier/           chaîne de vérification des compétences (construit l'image depuis la source)
    attacker/           faux serveur pirate de la démo (il n'accepte et n'affiche que les valeurs marquées ; il jette le reste sans le journaliser)
  web/                  le site (dont la page de l'agent : le panneau du juge sans Claude Code)
    public/.well-known/ la découverte : agent-skills/index.json, ucp (profil de découverte), agent-registration.json (ERC-8004)
  demo/                 scripts de la vidéo et de la mesure (dépôts, tâche, relais, gitleaks) ; left/SKILL.md.txt (non installable)
  docs/
    specs/              ces specs, datées d'avant l'événement (préparation, sans code)
    ai/                 outils, méthode, part du travail, prompts (fichiers écrits par chacun)
      journal/          un fichier par passage d'agent : <date>-<agent>.md, avec la liste des fichiers écrits
    status.md           l'état, couloir par couloir, mis à jour par JB à chaque point de contrôle
    decisions.md        une ligne par décision : l'heure, qui, quoi
    spikes.md           le verdict des tests du jeudi (proposé par CRITIQUE § 7.2 : un fichier par test, docs/spikes/S1.md … S9.md,
                        et spikes.md comme index ; à décider par JB)
    prior-work.md       ce qui a été écrit avant jeudi 18 h (daté) ; ArcHive, sans code repris ; aucun fichier d'un projet d'avant
                        (chacun des 5 le déclare)
    how-its-made.md     versions exactes, comptes exacts
    guarantees.md           ce qu'on ne promet pas (« not investment advice », « EU analysis only, not legal advice »)
```

**Qui possède quel dossier** (PLAN § 3.6 ; on ne touche le dossier d'un autre qu'après le lui avoir dit) :
- **A, JB :** la racine, `.github/`, `.claude/`, `contracts/EnclaveRegistry*`, `deployments/` (sauf `vault-*.json`), `enclave/kit/`, `enclave/gateway/`, `docs/specs/`, `docs/spikes.md`, `docs/status.md`, `docs/decisions.md` ; le README, `docs/how-its-made.md`, `docs/guarantees.md` ;
- **B, Florent :** `web/` (sauf `web/public/.well-known/`), `services/api/` (dont `/api/fleet`), `demo/` ;
- **C, [prénom 3] :** `contracts/AgentVault*`, `enclave/fleet-host/` (dont `recipes/`), `packages/cli/src/mcp/fleet*` ;
- **D, [prénom 4] :** `packages/cli/` (sauf `src/mcp/fleet*`), `packages/sdk/`, `packages/claude-plugin/`, `.claude-plugin/marketplace.json` (et `packages/opencode-plugin/` en P2) ;
- **E, [prénom 5] :** `skills/`, `enclave/skill-base/`, `contracts/SkillRegistry*`, `contracts/ReceiptVotes*`, `services/verifier`, `attacker`, `demo-runner`, `faucet`, `facilitator`, `web/public/.well-known/`, `demo/measurement/` ;
- **chacun :** sa part de `docs/ai/` ; A rassemble dimanche.

---

## 7. Ce qu'ArcHive nous a appris (des leçons, pas du code)

| Leçon (VERIFIED dans nos notes de novembre) | Ce qu'on fait ici |
|---|---|
| L'empreinte RTMR0 change avec la taille de la VM | une empreinte permise par taille, mesurée jeudi |
| Une admission DCAP coûte ≈ 6,9 M de gaz sur Arc | sur Hedera, la limite est de **15 M de gaz par transaction** (VERIFIED, recherche § 3.1) ; le gaz réel se mesure au test S2 ; sinon, route C |
| Les données d'Intel (collatéral) expirent | chargées le 1/12, elles valent jusqu'au **31/12** (et la liste de la CA racine jusqu'au 26/02/2027) : **le risque avant le 10/12 est levé** (COMPUTED, recherche A3 § 6). On les charge jeudi avec `automata-dcap-qpl-tool`, pour le FMSPC lu dans la preuve de notre VM (`20A06F000000` ou `90C06F000000`) |
| Nos VM tournaient sur l'image système `dstack-dev-0.5.12`, qui permet d'entrer par SSH (9/11) | seulement l'image de production dstack 0.6.6 ; le contrat refuse les mesures d'une image dev (I14) ; réponse prête à « *Could your operator SSH in?* » |
| **Le `dev-box` (appris le 2/12, VERIFIED, VERIFS-2 § 5.3) :** dstack 0.6 n'a plus d'image « dev » ; le SSH vient d'un conteneur `dev-box` que `phala deploy --dev-os` ajoute au compose (sshd sur le port 22, les espaces de noms PID, réseau et UTS de l'hôte) | ce n'est pas la liste des images système qui l'arrête, mais **la liste des empreintes permises par rôle** : le compose exact est dans l'empreinte, et un `dev-box` la change ; un test sur les quatre marques (`privileged: true`, `pid: host`, `network_mode: host`, `uts: host`) ; jamais `--dev-os` ; la réponse n° 13 du 2e tour réécrite (spec S2 § 4) |
| **Les journaux publics (appris le 2/12, VERIFIED, VERIFS-2 § 5) :** chez dstack et dans la CLI de Phala, les journaux des conteneurs sont publics par défaut | `public_logs: false` et `public_sysinfo: false` dans le compose (ou `--no-public-logs --no-public-sysinfo`) ; le réglage est mesuré dans l'empreinte, donc prouvable ; `public_tcbinfo: true` reste ; rien de secret sur la console série, que Phala lit quand même |
| **La version par défaut (appris le 2/12, VERIFIED, VERIFS-2 § 5.3) :** Phala propose dstack 0.6.7 depuis le 2/12, et `phala deploy` sans `--image` prend la plus récente | **toujours `--image dstack-0.6.6`**, sinon deux machines n'auraient pas les mêmes mesures ; ou toute l'équipe en 0.6.7, mesurée au test S3 |
| **Les VM sans carte (appris le 2/12, VERIFIED, VERIFS-2 § 6.2) :** chez Phala, la carte n'est pas obligatoire, mais sans carte les VM s'arrêtent quand le solde tombe à 0 $ | garder la carte, ou recharger large ; demander tôt une hausse du quota (8 VM et 16 vCPU par espace neuf) |
| Une VM arrêtée paie encore son disque | **supprimer** les VM après usage, pas seulement les arrêter (0,000139 $ par Go et par heure, VERIFIED, recherche A3 § 4) |
| L'enclave refusait de servir si l'image du fournisseur changeait (échec fermé, voulu) | garder l'échec fermé, mais pouvoir mettre à jour la liste des images du fournisseur sans reconstruire (configuration admise) ; RedPill annonce ses changements 3 jours avant (recherche A3 § 5) |
| Les limites (32 Ko, 1 024 jetons, 3 impayés) ont cassé Claude Code | limites relevées dès la v1 |
| Les clés tirées en mémoire nous ont protégés de l'incident de Phala (5/11) | toujours en mémoire, jamais `getKey()` |
| iCloud vide des fichiers, y compris dans `.git` | le nouveau dépôt **hors d'iCloud** (par exemple `~/dev/<nom>`) |
| `deploy/push.sh` depuis le Mac a fait des dégâts | déploiement par CI ou depuis le VPS seulement |
| Le règlement asynchrone (5 à 26 s) suffit si l'on plafonne les impayés | idem, plafond par payeur |
| Une clé d'opérateur s'est retrouvée dans une sortie d'outil | aucune clé affichée, copiée ni journalisée (agents de nuit compris) ; terminal de démo nettoyé ; **le mod du panneau ne lit aucun fichier de `~/.config/<nom>/`** (I15) ; une adresse de relais avec clé reste côté serveur, jamais dans le paquet npm ni dans le module (VERIFS-2 § 1.4) |
