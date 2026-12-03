# Spec S2 — Les machines scellées : le kit d'enclave, la passerelle d'IA, l'admission

> **En une ligne :** chaque machine scellée (Intel TDX chez Phala) :
> - **tire ses clés en mémoire** et les met dans la preuve d'Intel ;
> - se fait **admettre par le contrat de Hedera** ;
> - **a son propre compte Hedera** (sa clé née dans l'enclave) : elle **encaisse** en x402, **paie** ses propres dépenses, et écrit son **registre des recettes et des coûts** sur HCS.
>
> Chaque machine est donc un agent qui gagne et qui dépense, ce que demande le prix Hedera « *Most Profitable Agent* ».
> - **Le héros de ce prix est `video-cut`** (spec S5 § 5) : elle vend en x402, et elle **achète son plan d'IA à la passerelle en x402**.
> - **La passerelle d'IA** vend de l'IA privée et vérifie le GPU du fournisseur avant chaque session. Mais **elle paie son modèle hors chaîne** (clé d'API de RedPill) : on le dit.
>
> **Le 2/12 :** l'image système est **dstack 0.6.6, forcée** (`--image dstack-0.6.6`) ; le compose porte **`public_logs: false`** et **`public_sysinfo: false`** ; aucun accès SSH, ni par une ancienne image « dev », ni par un conteneur `dev-box` (règle I14, reformulée) ; chaque machine a son identité ERC-8004.

- **Statut :** spec de préparation (1/12/2026), sans code (mis à jour le 2/12 au soir : équipe à 5, panneau des agents, modèles d'agents, standards). Une 1re mise à jour date du 1/12 au soir, après les audits A1 à A5.
- **Couloir :** A, JB (second relecteur : D). La porte et l'ouvrier des compétences sont au couloir E, avec le kit de JB (spec S5 § 3). Seul JB tient la clé de la plateforme et le compte Phala (PLAN § 3.1).
- **Faits utilisés :**
  - x402 `exact` sur Hedera : **un seul destinataire `payTo`**, prix fixe, frais payés par le facilitateur (le service qui vérifie et soumet le paiement) ; Blocky402 testnet est ouvert, sans clé (VERIFIED, recherche § 2) ;
  - Blocky402 testnet accepte **100 requêtes par minute et par IP**, avec une rafale de 10. Un paiement demande `/verify` puis `/settle` : **≈ 50 appels payés par minute au plus pour toute la passerelle** (VERIFIED et COMPUTED, recherche A3 § 8) ;
  - deux facilitateurs de secours, sans clé : x402.org (`https://x402.org/facilitator`) et Launa (`https://testnet.facilitator.launa.dev`) (VERIFIED, recherche § 2.3) ;
  - USDC de Circle `0.0.429274` ; id de chaîne EVM du réseau de test : **296** (COMPUTED, recherche A3 § 2.1) ;
  - message HCS ≈ 0,0008 $, soit ≈ 0,0155 HBAR (COMPUTED, à 0,0515 $ le HBAR) ;
  - **le SDK dstack `@phala/dstack-sdk` 0.6.0** (VERIFIED, recherche A3 § 4) :
    - on demande la preuve par **`client.attest(reportData)`**, avec 1 à 64 octets en `Buffer` ou `Uint8Array`, **jamais une chaîne** (complétés à droite par des zéros) ;
    - la preuve TDX brute est dans `platform.data.quote`, le journal d'événements dans `platform.data.event_log`, nos octets dans `stack.data.report_data` ;
    - l'ancien `getQuote` est obsolète ; le conteneur parle à l'agent dstack par `/var/run/dstack.sock` ;
  - **RedPill** (VERIFIED, recherche A3 § 5) :
    - la preuve canonique est `GET https://api.redpill.ai/v1/aci/attestation?nonce=<64 caractères hexadécimaux>` (rapport `aci/1`) ;
    - l'outil officiel pour la vérifier est `@phala/aci-verifier` 0.11.1 ;
    - au plus 300 requêtes par minute par espace de travail ; budget atteint → erreur `402 insufficient_quota`.
  - **`@x402/hedera`** : 2.32.0 le 1/12 ; **2.33.0 est sortie le 1/12 à 20 h 40 UTC**. Elle sait payer depuis un contrat à règles (`transferExecutor`), mais Blocky402 n'admet que ses 3 exécuteurs : on ne s'en sert pas ce week-end (« *what's next* ») (VERIFIED, R-ERC § 0, point 5). La version s'épingle jeudi.
- **Phala et dstack, le 2/12** (VERIFIED, VERIFS-2 § 5 et § 6.2 ; les noms courts des sources sont dans `README.md`) :
  - **dstack 0.6.7 est proposé depuis le 2/12** (`os_image_hash` `e6cd2f2d…7ca5`), et `phala deploy` sans `--image` prend « *newest production image* ». D'où **`--image dstack-0.6.6`, toujours** (§ 4) ;
  - **dstack 0.6 n'a plus d'image « dev »** : les images 0.6.x sont toutes marquées `is_dev: false`. Le SSH vient d'un conteneur **`dev-box`**, ajouté au compose par `phala deploy --dev-os` : il fait tourner sshd sur le port 22, et partage les espaces de noms PID, réseau et UTS de l'hôte (VERIFIED, CLI de Phala 1.2.8 du 17/11) ;
  - **les journaux des conteneurs sont publics par défaut**, chez dstack comme dans la CLI de Phala (`--public-logs` vaut `true`). `"public_logs": false` les ferme. **Ce réglage est mesuré** : il est dans le compose, dont l'empreinte est dans la preuve ;
  - **la carte n'est pas obligatoire** : on peut recharger le solde. **Mais sans carte, les VM s'arrêtent quand le solde tombe à 0 $.** Le crédit de bienvenue n'est proposé qu'avec une carte, et son montant n'est pas public ;
  - un nouvel espace de travail a au plus **8 VM, 16 vCPU, 32 Go de mémoire et 160 Go de disque** ; au-delà, l'erreur « *No available nodes found* ». Les VM ordinaires sont **facturées à la minute**.

---

## 1. Le kit (commun à toutes nos machines, `enclave/kit`)

**Au démarrage :**
1. Tirer **au hasard, en mémoire** :
   - une clé **secp256k1** : elle signe les reçus, et c'est **le compte Hedera de la machine** (adresse EVM) ;
   - une clé **X25519** (HPKE).
   - **Jamais** par le service de clés de Phala ni par `getKey()` (leçon de l'incident du 5/11).
2. Calculer `REPORTDATA = sha256(adresse ‖ cléHPKE ‖ rôle)` (32 octets), puis demander la preuve d'Intel par `client.attest(reportData)`. Lire la preuve dans `platform.data.quote`.
3. Servir `/attestation` : la preuve, le journal d'événements, le hash du compose, l'adresse, la clé HPKE, le rôle, la version.
4. **Le compte Hedera :**
   - il naît quand l'opérateur envoie **25 HBAR** à l'adresse (§ 3). C'est un compte « **creux** » : il reçoit HBAR et jetons, et s'associe tout seul à l'USDC (HIP-904), mais **il ne peut rien envoyer** avant d'avoir payé lui-même une transaction (VERIFIED, recherche A3 § 9) ;
   - la machine le **complète** par sa première transaction, payée et signée par elle : la création de son fil `ledger-<agent>`, avec elle-même comme clé d'écriture.
5. Attendre l'admission (lue sur `EnclaveRegistry`) avant d'accepter le moindre appel payant.
6. **S'inscrire dans ERC-8004** (P0 ; R-ERC § 3.1, point 1) : la clé de la machine appelle `register(agentURI)` sur le registre d'identité `0x8004A818BFB912233c491871b3d84c89A494BD9e`.
   - La fiche JSON est décrite dans `../ARCHITECTURE.md` § 5.8.
   - La clé de la machine possède l'identité : son **`agentWallet`** vaut donc son compte, c'est-à-dire **son `payTo`** x402. Le pont le vérifie avant de payer (règle I16, spec S3 § 2).
   - Une VM redémarrée = de nouvelles clés = une nouvelle identité.
7. **(P1) Demander le verdict « *tee-attestation* »** : la machine appelle `validationRequest` sur le registre de validation, en nommant `EnclaveRegistry` comme validateur (spec S1 § 1).

**Les briques fournies aux rôles :**
- **HPKE**, pour déchiffrer les requêtes (RFC 9180, X25519, HKDF-SHA256, AES-128-GCM).
- **Le serveur x402 :**
  - paquet public `@x402/hedera` (2.33.0, la dernière le 2/12, épinglée jeudi), schéma `exact`, réseau `hedera:testnet`, actif USDC de Circle ;
  - **`payTo` = le compte de la machine** ;
  - facilitateur Blocky402 testnet ; en secours, x402.org ou Launa ; le nôtre seulement si les trois manquent (spec S4 § 3) ;
  - **déclarer `extensions.bazaar`** (`info` et `schema`) dans chaque réponse 402, dès la 1re route payante. Le facilitateur inscrit alors la ressource dans le **Bazaar**, l'annuaire x402 des services payants (VERIFIED, recherche A3 § 8 ; l'annuaire de test n'a que 2 entrées le 1/12).
- **Les reçus** signés en données typées EIP-712 (vérifiables par `ecrecover` dans `ReceiptVotes`) :
  - domaine `<nom>`, version 1 ;
  - id de chaîne EVM du réseau de test de Hedera : **296** (COMPUTED, recherche A3 § 2.1) ;
  - contenu : `../ARCHITECTURE.md` § 5.2.
- **Le registre `ledger-<agent>`** (`../ARCHITECTURE.md` § 5.5) : une ligne par recette et par coût, avec le type, le montant, la contrepartie (son compte), l'id de la transaction et le hash du reçu. **Trois sortes de coûts :**
  - **l'USDC payé sur Hedera** (par exemple le plan d'IA de `video-cut`) ;
  - **les frais en HBAR** (les messages HCS, le transfert du partage) ; les 25 HBAR donnés par l'opérateur y sont écrits comme un coût (§ 3) ;
  - **les coûts hors chaîne déclarés** (la VM chez Phala, le modèle chez RedPill), avec leur montant, **marqués comme tels**, par exemple une ligne par jour.
  - On dit : « *every on-chain gain and cost is on HCS; off-chain costs are declared there too* ».
- **Les journaux de service :** les tailles, les durées et les codes, **jamais le contenu**.
- **Les journaux restent dans la machine** (VERIFS-2 § 5.2) :
  - le compose porte `"public_logs": false` et `"public_sysinfo": false` (ou `phala deploy … --no-public-logs --no-public-sysinfo`) ;
  - on garde `"public_tcbinfo": true` : c'est la preuve, utile au juge, et elle ne contient pas nos secrets (les variables d'environnement sont chiffrées) ;
  - **rien de secret sur la console série** : Phala la lit, même avec `public_logs: false` (VERIFIED, doc de Phala) ;
  - le réglage est dans l'empreinte du compose : la page « *Verify it yourself* » peut l'afficher, et un test le vérifie (§ 5).

## 2. La passerelle d'IA (`enclave/gateway`, rôle `inference`)

**Ce qu'elle vend (en USDC de Circle, avec une marge) :**
- **des paquets de crédit** par x402 : `POST /v1/credits`, prix fixe. Elle rend un **jeton de crédit signé**, lié à l'adresse du payeur :
  - **DeepSeek V4.1 Flash** (`deepseek/deepseek-v4.1-flash-1017`), **le modèle par défaut** : **0,15 USDC les 10 requêtes** ;
  - **GLM-5.3** (`z-ai/glm-5.3`), en option : **0,50 USDC les 10 requêtes** ;
- **un appel unique** par x402, pour les agents sans crédit, au même prix par requête : 0,015 USDC avec DeepSeek V4.1 Flash, 0,05 USDC avec GLM-5.3 (COMPUTED à partir des paquets). C'est ainsi que `video-cut` achète son plan, et l'agent de nuit ses décisions.
- **Pas de « session prépayée par simple transfert »** (reste d'un ancien plan) : ce ne serait plus du x402. Le client paierait ses frais en HBAR, et on perdrait « *pays for its own data via x402* ».

**La marge** (COMPUTED ; prix des modèles VERIFIED le 1/12, recherche A3 § 5) :
- une requête de Claude Code fait 15 000 à 25 000 jetons en entrée ; on compte ≈ 1 000 jetons en sortie (ESTIMATED) ;
- DeepSeek V4.1 Flash (0,30 $ et 1,20 $ par million de jetons) : ≈ 0,006 à 0,009 $ la requête, soit ≈ 0,06 à 0,09 $ les 10, vendues 0,15 ;
- GLM-5.3 (1,40 $ et 4,40 $) : ≈ 0,025 à 0,039 $ la requête, soit ≈ 0,25 à 0,39 $ les 10, vendues 0,50 ;
- `z-ai/glm-5.3-flash` (0,15 $ et 0,50 $, avec les outils) est le moins cher : à essayer au test S4.

**Ce qu'elle sert :**
- `/v1/models` ;
- `/v1/chat/completions`, avec le flux continu et les outils (natifs si le fournisseur les sait, sinon émulés en texte, d'après le test S4) ;
- **`/v1/messages`** (le format d'Anthropic, pour Claude Code, tranche 7) : **relayée vers la même route de RedPill** (`/v1/messages`), avec les **mêmes reçus** et les **mêmes limites**. Les outils y sont probables (ESTIMATED, recherche A3 § 5), à mesurer au test S4 ;
- `POST /v1/credits` : les paquets, ci-dessus ;
- `/model-attestation` : la dernière vérification du GPU, signée par la clé de la machine.

**Le second maillon (le GPU du fournisseur)**, à chaque session et toutes les 10 min :
1. **Le rapport de la passerelle de RedPill :** `GET /v1/aci/attestation?nonce=<64 hex>`, avec un nonce frais (un nombre au hasard, pour qu'on ne puisse pas rejouer un vieux rapport). On le vérifie avec l'outil officiel **`@phala/aci-verifier`** (VERIFIED, recherche A3 § 5) :
   - `connectAci()` vérifie le rapport lié au nonce et **épingle la connexion TLS** sur la clé prouvée ;
   - `verifyReceipt()` vérifie **chaque** reçu signé de RedPill (empreintes de la requête et de la réponse, fournisseur vérifié) : on l'appelle pour chaque réponse ;
   - dans cette route, c'est **la passerelle de RedPill** qui vérifie le GPU avant de transmettre : son reçu porte `upstream.verified.result = verified`, et l'option de requête `"provider": {"aci_verified": true}` l'exige.
2. **La preuve NVIDIA du modèle :** elle n'est donnée que par l'ancien alias `/v1/attestation/report?model=<id>` (champ `nvidia_payload`).
   - **On n'utilise qu'un modèle dont le rapport porte sa propre preuve NVIDIA**, vérifiée par le service NRAS de NVIDIA ;
   - un même modèle peut être servi par plusieurs fournisseurs (DeepSeek V4.1 Flash : near-ai, phala, tinfoil ; recherche § 9.1) : noter au test S4 lequel le sert.
3. **À la main, en secours** (les étapes de la doc de Phala, recherche A3 § 5) : la preuve TDX avec les données d'Intel (`dcap-qvl` de Phala, 0.7.x, ou `dcap-rs` d'Automata) ; l'empreinte du jeu de clés ; `not_after` ; RTMR3 rejoué et comparé à `sha256(app_compose)` ; l'empreinte du compose comparée à notre propre liste.
4. **Épingler** la clé TLS ; mettre le hash de la vérification dans chaque reçu.
5. **En cas d'échec : refuser de transmettre (I2).**
   - La liste des empreintes acceptées pour la passerelle de RedPill est **un réglage admis** : il fait partie du compose, donc de notre empreinte. Une mise à jour du fournisseur demande donc une nouvelle empreinte et une nouvelle admission, mais pas un nouveau code.
   - RedPill annonce ses changements d'empreinte **au moins 3 jours avant** (préversions `gateway-stable-<date>`). Une version `gateway-stable-2026-12-01` est sortie le 1/12 : **surveiller ces publications** pendant l'événement (VERIFIED, recherche A3 § 5).

**Les limites (relevées dès la v1, leçon d'ArcHive) :**
- requête de 1 Mo au plus ;
- 8 192 jetons de sortie au plus ;
- 20 requêtes en cours par payeur ;
- temps maximal par requête : 120 s ;
- **≈ 50 appels payés par minute** au plus pour toute la passerelle, à cause de Blocky402 (COMPUTED) : **d'où les paquets de crédit** ;
- RedPill : 300 requêtes par minute ; budget atteint → une erreur claire, jamais une bascule silencieuse.

**Ses coûts, pour le registre :**
- **hors chaîne, déclarés :**
  - le modèle chez RedPill (payé par carte, recharge automatique plafonnée à 30 $) ;
  - la VM chez Phala (≈ 1,46 $ par jour pour une tdx.small, COMPUTED, recherche A3 § 4) ;
  - on les écrit dans `ledger-<passerelle>`, avec leur montant, marqués « hors chaîne », et tels quels dans le README ;
- **sur Hedera :** ses frais en HBAR (les messages HCS) et les 25 HBAR reçus de l'opérateur. Des achats d'IA en x402 seulement si un fournisseur acceptait x402 [À VÉRIFIER, recherche § 9] ;
- **ce qu'on dit :** la passerelle vend de l'IA, mais paie son modèle hors chaîne. **Elle n'est pas le héros du prix « *Most Profitable Agent* »** : c'est `video-cut` (spec S5 § 5), qui achète son plan de montage à la passerelle en x402. Ne jamais écrire que la passerelle « est l'idée n° 1 de Hedera ».

## 3. L'admission (le script de l'opérateur, hors enclave)

1. **Mesurer l'empreinte** (`imageId`) pour **chaque taille de VM**, à partir du compose et de l'**image système de production dstack 0.6.6** (jamais une ancienne image « dev », ni un `dev-box` : I14). La plateforme fait `allowOs` une fois, puis `allowImage(rôle, …)` (spec S1 § 1).
   - **Avant `allowImage`, le compose construit passe deux contrôles** (VERIFS-2 § 5.3 ; tests au § 5) :
     - **aucun service** n'a `privileged: true`, `pid: host`, `network_mode: host` ni `uts: host` (les quatre marques du `dev-box`) ;
     - `public_logs` et `public_sysinfo` valent `false`.
2. Déployer la VM chez Phala, avec l'image de l'application épinglée par son `sha256` : **`phala deploy --image dstack-0.6.6 --no-public-logs --no-public-sysinfo`** (la CLI 1.2.9 met `--public-logs` et `--public-sysinfo` à `true` par défaut, VERIFIED, VERIFS-2 § 5.1). **Jamais `--dev-os`.**
3. Envoyer **25 HBAR de test** au compte de la machine : sa création et ses frais HCS jusqu'au 10/12 (≈ 1 600 messages, COMPUTED). Les écrire comme un coût dans son registre. **Alerte sous 5 HBAR** (spec S4 § 4).
4. Lire `/attestation`, puis :
   - **route A** : `admit(quote, rôle, adresse, cléHPKE)`, en transaction « jumbo » (≈ 7 M de gaz, sous la limite de 15 M ; ≈ 12 HBAR de test) ;
   - **route C** : le vérificateur vérifie hors chaîne, publie sur HCS `machines`, puis `admitAttested`.
5. Publier la preuve brute sur le fil `machines` (relisible par tous).
6. **Le FMSPC** (l'identifiant de la famille de processeur, qui dit quelles données d'Intel charger) : `20A06F000000` ou `90C06F000000` chez Phala. **Le lire dans la preuve de notre propre VM** (COMPUTED, recherche A3 § 6).
7. **Le renouvellement :**
   - la validité est de **8 jours**, ce qui couvre l'événement jusqu'au 10/12 ;
   - un redémarrage de la VM donne de nouvelles clés, donc une nouvelle admission (≈ 12 HBAR) ;
   - le script surveille, et la page `/status` (spec S4 § 4) l'affiche.

## 4. Phala

- **L'image système : dstack 0.6.6, de production, forcée par `--image dstack-0.6.6`.**
  - Le 1/12, Phala proposait 0.6.6, 0.6.5, 0.6.4, 0.5.15, 0.5.14 et 0.5.12 ; la 0.5.15 existe aussi en « dev » et en « nvidia » (VERIFIED, recherche A3 § 4).
  - **Depuis le 2/12, Phala propose aussi dstack 0.6.7**, et `phala deploy` sans `--image` prend la plus récente (VERIFIED, VERIFS-2 § 5.3). Une machine en 0.6.7 et une autre en 0.6.6 n'ont pas les mêmes mesures : `osAllowed` refuserait l'une des deux.
  - **La règle :** toujours écrire `--image dstack-0.6.6`. Ou bien passer **toute l'équipe** en 0.6.7, et relever ses mesures au test S3 (décision de JB au test S3).
  - Ce que change la 0.6.7 (VERIFIED, notes de version, VERIFS-2 § 5.3) : les variables d'environnement absentes d'`allowed_envs` sont refusées ; le RTMR3 des applications qui ont des clés du KMS change (un nouvel événement `app-epoch`) ; `secure_time` est actif par défaut ; un nouveau fournisseur de clés, `tdx-seal`, sans KMS.
  - Noter la version exacte au test S3.
- **Aucun accès SSH : la règle I14, reformulée le 2/12** :
  - **pourquoi :** un accès SSH permet d'entrer dans la VM pour déboguer ; la preuve d'Intel ne prouverait alors pas que personne n'est entré ;
  - **les anciennes images « dev » (dstack 0.5.x)** sont refusées par `osAllowed` et `allowImage`, avec un test (spec S1 § 1). **Leçon d'ArcHive :** le 9/11, nos VM tournaient sur `dstack-dev-0.5.12` (VERIFIED, `../../research/JOURNAL.md`, entrée du 9/11) ;
  - **sur dstack 0.6, il n'y a plus d'image « dev »** : le SSH viendrait d'un **conteneur `dev-box`** ajouté au compose. Ce n'est donc pas la liste des images système qui l'arrête, mais **la liste des empreintes permises par rôle** : le compose exact est dans l'empreinte, un `dev-box` la change, et `admit` refuse (COMPUTED, VERIFS-2 § 5.3) ;
  - **le test :** le compose construit ne contient aucun service `privileged: true`, `pid: host`, `network_mode: host` ni `uts: host` (§ 3 et § 5) ;
  - **la réponse n° 13 du 2e tour**, « *Could your operator SSH in?* » (VERIFS-2 § 5.3) : « *No. On dstack 0.6, Phala's debug mode adds an SSH container to the app. That changes the app's fingerprint, and our Hedera registry admits only the exact compose we built, which has no such container and keeps its logs inside (`public_logs: false`). Older "dev" system images are refused too.* »
- **Les journaux des conteneurs : privés** (VERIFIED, VERIFS-2 § 5.1 ; le point « À VÉRIFIER » du 1/12 est levé) :
  - ils sont **publics par défaut** ;
  - `"public_logs": false` et `"public_sysinfo": false` dans le compose (§ 1) ; `"public_tcbinfo": true` reste ;
  - le réglage est **mesuré** : il fait partie du compose dont l'empreinte est dans la preuve. On peut donc **prouver** que les journaux restent dedans ;
  - dans le tableau de bord, changer ce réglage (« *Public Logs* ») **redémarre la machine** ; quand il est fermé, les demandes de journaux par l'API, les SDK ou la CLI échouent avec `ERR-17-006` ;
  - la console série de la machine n'est pas concernée : rien de secret n'y est écrit.
- **Pour déboguer** (OPINION, VERIFS-2 § 5.2) : une machine **à part**, **jamais admise sur Hedera**, avec ses journaux visibles ; supprimée dès qu'elle ne sert plus. Ou un journal volontaire, sans donnée privée, envoyé par la porte (le seul code qui a le réseau).
- **Les tailles et les prix** (VERIFIED, recherche A3 § 4) :
  - tdx.small (1 vCPU, 2 Go) : 0,058 $/h, pour la passerelle ;
  - tdx.medium (2 vCPU, 4 Go) : 0,116 $/h ; tdx.large : 0,232 $/h ; tdx.xlarge : 0,464 $/h ;
  - au-dessus de tdx.small pour `video-cut` (test S3) ;
  - le disque : 0,000139 $ par Go et par heure, **même VM arrêtée** ; une tdx.small avec 20 Go ≈ 1,46 $ par jour (COMPUTED). **Supprimer les VM, pas seulement les arrêter.**
- **Le compte** (corrigé le 2/12, VERIFIED, VERIFS-2 § 6.2) :
  - **la carte n'est pas obligatoire** : on peut recharger le solde (par carte, en crypto ou par virement). Le 1/12, le dossier disait le contraire ;
  - **mais sans carte, les VM s'arrêtent quand le solde tombe à 0 $** : une VM pourrait s'arrêter pendant le jugement. **Garder la carte, ou recharger large** (OPINION) ;
  - le crédit de bienvenue n'est proposé qu'avec une carte, et son montant n'est pas public (le tableau de bord l'affiche avant qu'on le prenne) ;
  - **les quotas d'un nouvel espace** : 8 VM, 16 vCPU, 32 Go de mémoire et 160 Go de disque au plus. Au-delà, l'erreur « *No available nodes found* ». On demande plus à cloud@phala.network ;
  - **demander une hausse du quota dès mercredi soir** : le délai de réponse est inconnu (CRITIQUE I13, OPINION). En cas d'erreur, on arrête d'abord les VM de débogage ;
  - les VM ordinaires sont **facturées à la minute** ;
  - **quel espace utiliser est une décision de JB** : l'ancien a la carte, mais 4 VM d'ArcHive arrêtées y occupent peut-être des places (dans les 8) ; les supprimer est irréversible [À VÉRIFIER par JB dans le tableau de bord].
- **Les secrets** (clé d'API du fournisseur) : par les variables chiffrées de Phala, **jamais** dans l'image ni dans git.
- **Les VM à faire tourner :**
  - passerelle ;
  - `video-cut` ;
  - la compétence du créateur extérieur (elle peut partager la machine de `video-cut` comme deuxième rôle, si l'empreinte le permet ; sinon une 2e VM) ;
  - hôte de la flotte ;
  - vérificateur (route C ou essais sans réseau).
  - **Soit 4 à 5 VM** pendant 8 jours : ≈ 60 $ en tdx.small (COMPUTED : 5 × 8 × 1,46 $), plus la taille au-dessus pour `video-cut` et la VM du test S3. **≈ 80 $ prévus** (ESTIMATED).
  - **À cinq, au même moment** (ESTIMATED, CRITIQUE I13) : 5 à 7 VM avec les machines de test (test S3) et de débogage (jamais admises). Plus, peut-être, les 4 VM arrêtées d'ArcHive, si c'est le même espace. Le quota de 8 VM et 16 vCPU tient, mais de peu : supprimer les VM de débogage dès qu'elles ne servent plus.
  - **Le vendeur de données** (P1, spec S6 § 2 ter) tourne dans l'hôte de la flotte ou dans sa propre machine admise : à décider par [prénom 5] et JB.

## 5. Les tests

| Test | Attendu |
|---|---|
| REPORTDATA | il correspond aux clés servies (lu dans `stack.data.report_data`) |
| Une requête chiffrée pour une autre clé | refus |
| Une fausse preuve du fournisseur, ou une preuve expirée | refus (I2) |
| 10 requêtes sur un paquet | 1 achat du paquet sur HashScan, 10 reçus valides, 10 lignes dans `ledger-<passerelle>` (I9) |
| Le jeton de crédit d'un autre payeur | refus |
| Avant l'admission | aucun appel payant accepté |
| `/v1/messages` | les mêmes reçus et les mêmes limites que `/v1/chat/completions` |
| Une image système « dev » (0.5.x) | `allowImage` et `admit` refusés (I14) |
| **Le compose construit, et le `dev-box`** | aucun service `privileged: true`, `pid: host`, `network_mode: host` ni `uts: host` ; un compose qui en contient un n'est jamais permis (I14) |
| **Les journaux** | le compose construit porte `public_logs: false` et `public_sysinfo: false` ; une demande de journaux à Phala échoue (`ERR-17-006`) |
| **L'image système** | la preuve de la VM porte les mesures de dstack 0.6.6, pas celles de la 0.6.7 proposée par défaut |
| Le registre | une ligne « coût hors chaîne » déclarée, marquée comme telle |
| Le compte de la machine | complété par la création de `ledger-<agent>` ; ensuite, il paie le partage |
| **L'identité ERC-8004** | un `agentId` lu sur le registre ; son `agentWallet` égale le compte de la machine (son `payTo`) |
| **(P1) Le verdict « *tee-attestation* »** | une ligne `ValidationResponse` faite par `EnclaveRegistry` sur HashScan (spec S1 § 1) |
