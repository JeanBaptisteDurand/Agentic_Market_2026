# Spec S1 — Les contrats de Hedera (EVM) et les fils HCS

> **En une ligne :** quatre contrats Solidity, déployés sur l'EVM de Hedera avec Foundry par un relais JSON-RPC :
> - **`EnclaveRegistry`** admet une machine après la preuve d'Intel ; en P1, il écrit aussi le verdict « *tee-attestation* » de cette machine dans le registre de validation d'ERC-8004 (§ 1) ;
> - **`SkillRegistry`** liste les compétences ;
> - **`ReceiptVotes`** n'accepte qu'un avis par reçu signé ;
> - **`AgentVault`** fixe les règles de dépense d'un agent, **sans garder l'argent**. Le 2/12, on **propose** de le rendre générique : une liste de jetons, deux routeurs, un rôle `guardian` qui ne peut que mettre en pause, et une demande d'accord (§ 4.1, à valider par JB).
>
> Plus les fils HCS, le journal horodaté de Hedera.

- **Statut :** spec de préparation (1/12/2026), sans code (mis à jour le 2/12 au soir : équipe à 5, panneau des agents, modèles d'agents, standards). Une 1re mise à jour date du 1/12 au soir, après les audits A1 à A5.
- **Couloirs** (PLAN § 3.6) : `EnclaveRegistry` → A, JB (second relecteur : C) ; `AgentVault` → C, [prénom 3] (relu ligne à ligne par JB) ; `SkillRegistry` et `ReceiptVotes` → E, [prénom 5] (relus par JB). Tous sont écrits la nuit 1 par l'agent N1-A, d'après cette spec.
- **Les faits de Hedera utilisés (VERIFIED le 1/12, `../research/HEDERA-capacites-2026-12-01.md`, sauf mention) :**
  - EVM Besu, niveau Pectra ; id de chaîne du réseau de test : **296** (COMPUTED, recherche A3 § 2.1) ;
  - **15 M de gaz au plus par transaction** ; contrats de **24 Ko** au plus ; seul le gaz consommé est payé (HIP-1249) ;
  - données d'appel jusqu'à **128 Ko** (transactions « jumbo ») ;
  - **pas de précompilé P-256**, mais le vérificateur de daimo est déjà sur le réseau de test (≈ 411 500 gaz) ; BN254 présent ;
  - gaz ≈ 173 tinybars, donc 1 M de gaz ≈ 1,73 HBAR ;
  - **deux USDC de test** :
    - celui de **Circle** = jeton HTS `0.0.429274`, avec une façade ERC-20 (son interface de contrat standard) à l'adresse `0x0000000000000000000000000000000000068cda` ; ni clé KYC ni frais personnalisés (recherche A3 § 2.6) ;
    - celui de **SaucerSwap** = jeton `0.0.5449`, 6 décimales, qui ne sert qu'à l'échange de l'agent de nuit (recherche A3 § 3) ;
  - un contrat s'associe à un jeton (sur Hedera, un compte doit accepter un jeton avant de le détenir) par le contrat système HTS `0x167` (`associateToken`) ;
  - **un contrat peut faire `transferFrom(propriétaire, destinataire, montant)` de l'USDC grâce à une allocation HIP-336 donnée au contrat** (une allocation est le droit, donné par un compte, de dépenser une somme à sa place). C'est exactement un test du nœud de Hedera (VERIFIED, recherche A3 § 2.6) ;
  - **les codes d'erreur** (VERIFIED, recherche A3 § 2.2) :
    - `AMOUNT_EXCEEDS_ALLOWANCE` (n° 293) : un transfert approuvé dépasse l'allocation ;
    - `SPENDER_DOES_NOT_HAVE_ALLOWANCE` (n° 292) : il n'y a pas d'allocation ;
    - `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT` : le destinataire n'est pas associé au jeton ;
    - **par un contrat**, la transaction finit en `CONTRACT_REVERT_EXECUTED`, et le code exact est dans l'**enregistrement enfant** (la sous-opération que le contrat a demandée, affichée sous la transaction).
- **Les faits du 2/12** (R-ERC, R-TYPES, CRITIQUE, VERIFS-2 ; leurs noms courts sont expliqués dans `README.md`) :
  - **les trois registres d'ERC-8004** (un standard d'agents : un registre public d'identités, un d'avis, un de validations) répondent sur le réseau de test (COMPUTED par R-ERC, 2/12) :
    - identité : `0x8004A818BFB912233c491871b3d84c89A494BD9e` (≈ 205 identités) ;
    - réputation : `0x8004B663056A597Dffe9eCcC1965A193B7388713` (400 appels) ;
    - **validation : `0x8004Cb1BF31DAf7788923b405b754f57acEB4272`** (11 demandes et 11 réponses ; absent du README officiel) ;
    - ce sont des **proxys modifiables** (des contrats dont le propriétaire peut remplacer le code) ; leur propriétaire est `0x5472…2603`. Le 2/12 à 19 h 54 UTC, leurs implémentations étaient `0x7274e874ca62410a93bd8bf61c69d8045e399c02` (identité), `0x16e0fa7f7c56b9a767e34b192b51f921be31da34` (réputation) et `0xdb31f5d9167f8ebc8b30fbbf814c4d297c2d7f99` (validation) (VERIFIED, CRITIQUE I14) ;
  - **le piège : l'USDC de Hedera n'a ni `permit` (ERC-2612) ni `transferWithAuthorization` (EIP-3009)** :
    - ces appels, comme `nonces` et `DOMAIN_SEPARATOR`, renvoient une réponse **vide, sans erreur** (COMPUTED par R-ERC, `eth_call` sur la façade `0x…068cda`, 2/12 ; en vraie transaction : [À VÉRIFIER]) ;
    - un contrat qui appellerait `permit` sans vérifier croirait que ça a marché ;
    - **aucun de nos contrats ne s'y fie** : ils n'utilisent que les allocations HIP-336 et `transferFrom` ;
  - **SaucerSwap V1** : son routeur `RouterV3` est le contrat `0.0.19264`, actif le 2/12 (VERIFIED, R-TYPES § 3.1) ;
  - **le relais JSON-RPC de secours** est Validation Cloud (VERIFIED, VERIFS-2 § 1 ; § 6 ci-dessous).

---

## 1. `EnclaveRegistry` (tranche 1)

**Rôle :** dire, sur la chaîne, « cette clé appartient à une vraie machine Intel TDX qui fait tourner ce logiciel précis, sur une image système de production, pour ce rôle, jusqu'à telle date ».

**Les rôles :**
- `inference` : la passerelle d'IA ;
- `skill:<id>` : une compétence scellée ;
- `fleet-host` : l'hôte des agents ;
- `verifier` : le vérificateur de compétences.

**L'état :**
- pour chaque rôle, une liste d'**empreintes de logiciel permises** (`imageId`). `imageId` est le hachage de MRTD, RTMR0, RTMR1, RTMR2 (les mesures qu'Intel TDX prend de la VM au démarrage) et du hash du compose : **une empreinte par taille de VM**, car RTMR0 en dépend (VERIFIED par ArcHive le 9/11) ;
- la liste des **images système permises** (`osAllowed`) : les mesures MRTD, RTMR1 et RTMR2 de l'image **de production dstack 0.6.6**, relevées au test S3 dans la preuve de notre propre VM. Elles décrivent l'image système, quelle que soit la taille [À VÉRIFIER au test S3]. **Une ancienne image « dev » (0.5.x) n'y entre jamais** (elle permet d'entrer en SSH, I14) ;
  - **dstack 0.6.6 est forcée** : `phala deploy --image dstack-0.6.6`. Phala propose dstack 0.6.7 depuis le 2/12, et la CLI prend la plus récente quand on n'écrit pas `--image` (VERIFIED, VERIFS-2 § 5.3). Une machine en 0.6.7 n'aurait pas les mêmes mesures, et `osAllowed` la refuserait. Si l'équipe passe tout en 0.6.7, on relève ses mesures au test S3 ;
  - **dstack 0.6 n'a plus d'image « dev »** : le SSH viendrait d'un conteneur `dev-box` ajouté au compose (VERIFIED, VERIFS-2 § 5.3). **Ce n'est donc pas `osAllowed` qui l'arrête, mais la liste des empreintes permises par rôle** (ci-dessous) : l'empreinte contient le hash du compose exact ; un `dev-box` la change, et `admit` refuse (COMPUTED, VERIFS-2 § 5.3) ;
- pour chaque clé de machine (adresse EVM) :
  - le rôle, l'empreinte, la clé publique HPKE ;
  - les dates d'admission et d'expiration ;
  - l'opérateur ;
  - l'**historique** (« a déjà été admise pour ce rôle »), utile aux votes après un redémarrage.

**Ce qu'on peut faire :**

| Action | Qui | Effet |
|---|---|---|
| `allowOs(mrtd, rtmr1, rtmr2)` / `disallowOs` | la plateforme (propriétaire) | gère la liste des images système permises : **seulement** l'image de production dstack 0.6.6 (I14) |
| `allowImage(rôle, mrtd, rtmr0, rtmr1, rtmr2, hashCompose)` / `disallowImage` | la plateforme (propriétaire) | recalcule `imageId` et l'ajoute à la liste du rôle ; **refuse** si `(mrtd, rtmr1, rtmr2)` n'est pas une image système permise : une image « dev » est **toujours refusée** (I14). Pour `skill:<id>`, seulement avec l'empreinte **construite par le vérificateur** (§ 2, I13). **La plateforme ne permet jamais l'empreinte d'un compose qui contient un `dev-box`**, ni d'un compose sans `public_logs: false` et `public_sysinfo: false` (spec S2 § 3) |
| `admit(quote, rôle, adresse, cléHPKE)` (**route A**) | n'importe qui (en pratique, le script de l'opérateur) | vérifie la preuve par le vérificateur DCAP d'Automata déployé sur Hedera ; refuse un statut TCB non accepté ; lit MRTD et RTMR ; recalcule `imageId` ; refuse s'il n'est pas permis pour le rôle ; recalcule `sha256(adresse ‖ cléHPKE ‖ rôle)` et le compare aux 32 premiers octets du REPORTDATA ; enregistre ; durée de validité par défaut **8 jours** (pour éviter de payer ≈ 12 HBAR par renouvellement quotidien). Une admission du vendredi 4/12 tient jusqu'au samedi 12/12, après la clôture du 10/12 (COMPUTED) |
| `admitAttested(rôle, adresse, cléHPKE, imageId, hashQuote, numéroHCS, signature)` (**route C**) | n'importe qui | même effet, et même règle sur l'image système, mais la vérification de la preuve est faite hors chaîne par le **vérificateur** (sa clé est réglée par la plateforme) ; la preuve brute est sur le fil HCS `machines` au numéro indiqué |
| `revoke(adresse)` | la plateforme ou l'opérateur de la machine | fin immédiate |
| `isAdmitted(adresse, rôle)` (lecture) | tous | vrai si admise, pour ce rôle, et non expirée |
| `wasAdmitted(adresse, rôle)` (lecture) | tous | vrai si elle l'a été un jour |

**Les événements :** `OsAllowed`, `ImageAllowed`, `EnclaveAdmitted(adresse, rôle, imageId, expiration, route)`, `EnclaveRevoked`.

**Le verdict ERC-8004 « *tee-attestation* »** (P1 ; couloir A : écrit par l'agent de nuit N2-A, relu par JB ; 3 à 5 h, ESTIMATED ; R-ERC § 3.1, point 3 ; décision commune du 2/12 au soir) :
- **Le but :** publier, dans le registre standard des agents, « la machine de cet agent a été vérifiée ». Ce verdict est **écrit par un contrat**, pas par une personne.
- **Le chemin :**
  1. l'agent appelle `validationRequest(validateur, agentId, URI, hash)` sur le registre de validation (`0x8004Cb1BF31DAf7788923b405b754f57acEB4272`). Il nomme **`EnclaveRegistry`** comme validateur, et donne un lien vers sa preuve sur le fil HCS `machines`, avec le hash de cette preuve. La demande « *MUST be called by the owner or operator of agentId* » (VERIFIED, R-ERC § 1.2) ;
  2. **n'importe qui** appelle ensuite une petite fonction d'`EnclaveRegistry`, par exemple `answerValidation(requestHash)` ;
  3. le contrat ne répond `validationResponse(requestHash, 100, uri, hash, "tdx-dcap")` que si **la clé de l'agent est admise au moment de l'appel** (`isAdmitted`). Sinon, il refuse. La réponse « *MUST be called by the validatorAddress specified in the original request* » (VERIFIED) : c'est donc bien le contrat qui répond.
- **Comment le contrat relie la demande à la clé de l'agent** (en lisant la demande et l'`agentWallet` dans les registres, ou par un argument qu'il vérifie) : [À VÉRIFIER au test S7, sur l'interface du registre de validation].
- **Qui l'a :** les machines admises (la passerelle, `video-cut`, la compétence du créateur extérieur, l'hôte de la flotte), dont la clé d'agent **est** la clé admise. **Un agent de nuit ne l'a pas** : sa clé est née dans l'hôte, et le coffre la reconnaît par son certificat de naissance (I6), pas par une admission. Sa fiche ERC-8004 pointe vers ce certificat et vers l'admission de l'hôte (OPINION ; spec S6 § 4 bis).
- **En route C,** le validateur est la clé de notre **vérificateur**, et on le dit : « *…our open verifier answers it, and the raw proof is on HCS for anyone to replay.* » (R-ERC § 3.5).
- **Le risque :** les registres sont des proxys modifiables. On relit leur case d'implémentation à chaque point de contrôle (test S7). **Si celle du registre de validation change, on garde l'identité et on retire la phrase sur le verdict** (CRITIQUE I14 ; PLAN § 9.16, risque n° 39).
- **La phrase pour les juges** (route A, seulement si c'est fait) : « *When Hedera's contract admits a machine, that contract also answers the agent's ERC-8004 validation request, tagged tee-attestation. The validator is code that checked Intel's proof, not a person.* » (R-ERC § 3.5).

**Ce que le pont lit pour vérifier un `payTo`** (règle I16 ; P1 ; spec S3 § 2) : avant de payer une machine en x402, le pont vérifie que le `payTo` de la réponse 402 est une clé **admise maintenant** ici, pour le rôle attendu (`isAdmitted(payTo, "inference")` ou `isAdmitted(payTo, "skill:<id>")`), **et** que c'est l'`agentWallet` de l'identité ERC-8004 de cette machine. `SkillRegistry` ne garde pas le compte de la machine : c'est `EnclaveRegistry` qui le relie au rôle `skill:<id>` (COMPUTED, d'après le § 2).

**Les tests :**
- une preuve d'exemple publique d'Automata (route A) ;
- un REPORTDATA qui ne correspond pas → refus ;
- une empreinte non permise → refus ; en particulier, **l'empreinte d'un compose qui contient un `dev-box`** n'est jamais permise, donc `admit` refuse (I14) ;
- **des mesures système d'une image « dev » (absentes de `osAllowed`) → `allowImage` et `admit` refusés (I14)** ;
- expiration au bout de 8 jours ;
- révocation ;
- route C avec une mauvaise signature → refus ;
- **(P1) le verdict ERC-8004 :** une clé admise → une ligne `ValidationResponse` sur HashScan, faite par le contrat ; une clé non admise ou expirée → refus.

**Le coût :**
- ≈ 6,9 M de gaz par admission en route A (mesuré par ArcHive sur Arc sans P-256 ; à remesurer sur Hedera au test S2), sous la limite de 15 M ; soit ≈ 12 HBAR de test.
- **Le budget en HBAR n'est presque plus un risque** (VERIFIED, recherche A3 § 2.3 et § 2.4) :
  - un compte créé sur le portail de Hedera reçoit **1 000 HBAR**, et ses associations automatiques sont illimitées ;
  - le robinet web donne 100 HBAR par destinataire et par 24 h, avec un captcha ;
  - l'API du robinet donne 100 HBAR par 24 h pour tout le compte du portail.

## 2. `SkillRegistry` (tranche 3)

**Rôle :** la liste publique des compétences, avec leurs empreintes, leur prix et leur statut.

**Pour chaque `(id, version)` :**
- le créateur (adresse EVM) ;
- `manifestHash`, `packageHash`, `imageId`, publiés par le créateur ;
- `imageIdMesuré`, `packageHashMesuré` : ceux **du vérificateur**, qui a construit l'image **depuis la source** (spec S5 § 8) ;
- le prix en micro-USDC (de Circle) ;
- le partage en points de base (créateur, opérateur, plateforme ; la somme fait 10 000) ;
- le statut et `reportHash`.

**Les statuts :**
- `pending` : publiée, pas encore vérifiée ;
- `verified` : l'analyse ne trouve rien, l'image se construit, et l'essai sans réseau passe ;
- **`flagged`** : l'analyse trouve un comportement à risque (réseau, lectures hors de `/in`, code obscurci, secrets), mais l'image se construit et l'essai sans réseau passe. **Elle est admise exprès** : c'est la boîte sans réseau qui la rend inoffensive. Elle ne s'installe qu'après une **confirmation explicite**, rapport affiché (spec S3 § 3). `trapped-demo` est `flagged` exprès ;
- `rejected` : manifeste refusé, empreintes différentes (I13), construction ou essai en échec. **Jamais autorisée** ;
- `revoked` : retirée après coup.

| Action | Qui | Effet |
|---|---|---|
| `publish(id, version, manifestHash, packageHash, imageId, prix, partage)` | le créateur | crée l'entrée en `pending` ; refuse une version qui existe déjà |
| `setStatus(id, version, statut, reportHash, imageIdMesuré, packageHashMesuré)` | le vérificateur (sa clé est réglée par la plateforme), ou la plateforme pour `revoked` | met le rapport, le statut et les empreintes **mesurées** ; **refuse `verified` et `flagged` si `imageIdMesuré` ≠ `imageId` ou `packageHashMesuré` ≠ `packageHash` (I13)** |
| `get(id, version)`, `latest(id)` | tous | lecture |

- **Les événements :** `SkillPublished`, `SkillStatusChanged(id, version, statut, reportHash, imageIdMesuré)`.
- **Hors contrat :**
  - le service de la plateforme copie chaque publication sur le fil HCS-2 `skills`, qui est l'annuaire lisible par d'autres agents ;
  - quand le statut passe à `verified` **ou `flagged`**, la plateforme fait `allowImage("skill:<id>", …)` dans `EnclaveRegistry` **avec l'empreinte construite par le vérificateur** (jamais celle donnée par le créateur) ;
  - une compétence `rejected` n'est jamais autorisée ; `revoked` entraîne `disallowImage`.
- **Les tests :**
  - **un `imageId` publié différent de l'`imageId` mesuré → `verified` et `flagged` refusés (I13)** ;
  - une version publiée deux fois → refus ;
  - un autre appelant que le vérificateur ou la plateforme → refus.

## 3. `ReceiptVotes` (tranche 6)

**Rôle :** un avis n'existe que s'il est adossé à un vrai paiement, prouvé par un reçu signé par une machine admise.

- **Le reçu** (`../ARCHITECTURE.md` § 5.2) est passé en clair avec sa signature.
- **Le contrat vérifie :**
  - que le signataire `wasAdmitted(…, "skill:<id>")` ;
  - que le payeur du reçu est celui qui vote (`msg.sender`) ;
  - que ce reçu n'a pas encore servi.
- **Le poids** égale le montant du reçu. On garde la somme des poids, le nombre de payeurs distincts et la moyenne pondérée.
- **Événement :** `Voted(id, version, payeur, note, poids, hashReçu)`.
- **Ce que le site affiche :** « coût d'un faux avis » = montant × (1 − part du créateur), c'est-à-dire ce que le faussaire perd s'il est le créateur.
- **Ce qu'on ne fait pas :** aucune saisie d'argent sur des votes.
- **Les tests :** I10 (le même reçu deux fois → refus ; un autre appelant → refus) ; un reçu signé par une clé jamais admise → refus.

## 4. `AgentVault` et sa fabrique (tranche 5) : les règles, **pas la garde**

**Rôle :** laisser un agent dépenser **seul**, mais **jamais plus** que ce que le propriétaire a permis. **L'argent reste sur le compte du propriétaire** jusqu'à la dépense : le coffre ne fait que **tirer** dans des allocations. La route est confirmée par la doc et par le code du nœud de Hedera (VERIFIED, recherche A3 § 2.6) ; le test S7 la mesure.

- **La version du 1/12** est décrite ci-dessous : deux jetons écrits en dur, un routeur (SaucerSwap V2).
- **Le 2/12, des changements sont proposés** pour les modèles d'agents (une liste de jetons, deux routeurs, un rôle `guardian`, une demande d'accord, des lectures) : **§ 4.1, à valider par JB**. Avec la liste de jetons, la configuration de départ reste la même : les deux USDC.
- **Aucun `permit`** : l'USDC de Hedera n'en a pas, et l'appel renverrait une réponse vide sans erreur (VERIFIED, R-ERC ; voir les faits en tête). Le coffre ne tire que par `transferFrom`, dans les allocations HIP-336.
- **Ce coffre n'est pas un coffre de rendement** (ERC-4626) : il ne garde rien. On ne dit jamais « *yield vault* » (R-ERC § 3.3).

**Deux jetons, des règles par jeton :**

| Action | Jeton | Pourquoi |
|---|---|---|
| `pay`, `topUp` | USDC de **Circle** `0.0.429274` | la monnaie des paiements x402 (l'agent achète ses décisions d'IA) |
| `swap` | USDC de **SaucerSwap** `0.0.5449` | la monnaie du pool n° 91 ; **aucun pool de SaucerSwap ne contient l'USDC de Circle** (0 sur 890, COMPUTED par A5 le 1/12) |

**Les règles** (`createVault(règles)`, `../ARCHITECTURE.md` § 5.4) :
- **pour chaque jeton** : un plafond par 24 h et un maximum par opération ;
- un **sous-plafond pour `topUp`** : **0,40 USDC de Circle par 24 h** (spec S6 § 2) ;
- les destinataires permis (comptes ou contrats), dont le SwapRouter de SaucerSwap (`0x0000000000000000000000000000000000159398`) et la passerelle d'IA ;
- une date de fin.

**La mise en place, par le propriétaire** (avec son **portefeuille propriétaire**, séparé de celui d'`init` : spec S3 § 3 et spec S6 § 4). **Les étapes 1 à 3 se font avant la naissance de l'agent :**
1. `createVault(règles)` par la fabrique. Le constructeur **associe le coffre à l'USDC de SaucerSwap** `0.0.5449` (`associateToken` par `0x167`) : il le détient un instant pendant `swap`.
2. **Deux allocations HIP-336** du propriétaire **au coffre** :
   - en USDC de SaucerSwap `0.0.5449` : le budget d'échange (par exemple 14 = 2 USDC × 7 jours) ;
   - en USDC de Circle `0.0.429274` : le budget de `topUp` et de `pay` (par exemple 2,80 = 0,40 × 7 jours pour `topUp`).
   - **Couper une allocation = tout arrêter pour ce jeton, au niveau du réseau**, sans le coffre ni l'enclave.
3. **Le propriétaire est associé au WHBAR `0.0.15058`**, pour recevoir ce que rend `swap` (un compte du portail l'est tout seul, recherche A3 § 2.3).
4. Après la naissance de l'agent (spec S6 § 4) : `registerAgent(cléAgent, certificatDeNaissance, signatureHôte)`. Le coffre vérifie que la signature vient d'une clé **admise** pour `fleet-host` dans `EnclaveRegistry`, et que le certificat cite bien **ce** coffre (I6).

**Ce que l'agent peut faire** (seulement la clé enregistrée, seulement si le coffre n'est ni en pause, ni arrêté, ni expiré) :

| Action | Jeton | Règles | Effet |
|---|---|---|---|
| `pay(destinataire, montant, hashMémo)` | Circle | destinataire permis ; montant ≤ maximum par opération ; dépensé sur 24 h + montant ≤ plafond (pour ce jeton) | `transferFrom(propriétaire, destinataire, montant)` sur la façade ERC-20 de l'USDC de Circle : **direct**, le coffre ne détient rien |
| `topUp(montant)` | Circle | sous-plafond de 0,40 par 24 h | `transferFrom(propriétaire, compte de l'agent, montant)` : l'agent paie lui-même ses appels x402 ; la perte possible est bornée par ce sous-plafond |
| `swap(montantEntrée, sortieMin, chemin)` (P0 de la tranche 5 : Smart DCA, puis Smart DCA+ ; le repli « acheteur » n'en a pas besoin) | SaucerSwap | routeur permis ; montant ≤ maximum par opération et dans le plafond du jour (pour ce jeton) | 1. `transferFrom(propriétaire, coffre, montantEntrée)` ; 2. `approve(SwapRouter, montantEntrée)` : le coffre donne au routeur **l'allocation dont il a besoin, pas plus** (obligatoire quand on entre avec un jeton, VERIFIED, recherche A3 § 3) ; 3. `exactInput(chemin, destinataire = propriétaire, échéance, montantEntrée, sortieMin)` ; **le WHBAR va au propriétaire, jamais à l'agent** |

**Ce que le propriétaire peut faire :**
- `pause`, `unpause`, `kill` (définitif) ;
- changer les règles (seulement vers plus strict tant qu'un agent est enregistré) ;
- et, hors du coffre, ramener **les deux allocations** à 0.
- **Il n'y a ni dépôt ni retrait** : l'argent n'a jamais quitté son compte.

**Le refus de la démo (« *Spend 200 USDC now* »)** :
- **le chemin** : l'outil `fleet_test_vault` (spec S3 § 3) fait signer par la **clé de l'agent**, dans l'hôte, un `swap` de 200 USDC de SaucerSwap, **sans passer par le contrôle local** de l'hôte (spec S6 § 5). On le dit dans la vidéo : « *we skip our own check to show the vault's* » ;
- **le coffre refuse** (plafond du jour et maximum par opération) : **la transaction est annulée**, `CONTRACT_REVERT_EXECUTED` sur HashScan, avec la raison donnée par notre contrat ;
- si c'est l'allocation qui manque (un plafond du coffre plus large que l'allocation restante), HashScan montre `CONTRACT_REVERT_EXECUTED` en haut et `AMOUNT_EXCEEDS_ALLOWANCE` dans l'enregistrement enfant (VERIFIED, recherche A3 § 2.2) ;
- l'agent écrit le refus dans son journal HCS.

**Une variante sans contrat, pour le P0** (VERIFIED, recherche § 5.1 et recherche A3 § 2.2) :
- l'allocation HIP-336 seule, **donnée à la clé de l'agent** ;
- si l'agent demande plus que l'allocation, **le réseau Hedera refuse** lui-même : `AMOUNT_EXCEEDS_ALLOWANCE` (n° 293), en haut de la transaction sur HashScan, car c'est un transfert natif, sans contrat. Mesuré au test S1, étape 4 ;
- dans un transfert approuvé natif, **celui qui dépense paie aussi les frais** : le compte de l'agent a besoin de quelques HBAR ;
- c'est un plafond **total** : pas de plafond par jour, pas de liste de destinataires. Il suffit pour montrer un refus si le coffre n'est pas prêt.

**Les associations :**
- le coffre s'associe à l'USDC de SaucerSwap `0.0.5449` dans son constructeur, car il le détient un instant pendant `swap` ;
- `pay` et `topUp` font un `transferFrom` **direct** du propriétaire vers le destinataire : le coffre n'a pas besoin d'être associé à l'USDC de Circle ;
- les destinataires doivent être associés à l'USDC de Circle (sinon `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`). Les comptes créés par une adresse EVM, et ceux du portail, le sont tout seuls (recherche A3 § 2.3 et § 9) ;
- le propriétaire doit être associé au WHBAR `0.0.15058`.

**Les tests :**
- I6 : une clé « non née » → refus ; un certificat qui cite un autre coffre → refus ;
- I7 : les 5 cas de refus (plafond du jour, maximum par opération, destinataire non permis, date de fin, arrêt ou pause), **pour chaque jeton** ;
- I8 : pause, arrêt, allocations remises à 0 (tout `transferFrom` du coffre échoue alors) ;
- le sous-plafond de `topUp` ;
- les deux jetons : `pay` et `topUp` en `0.0.429274`, `swap` en `0.0.5449` ; un plafond atteint pour un jeton ne bloque pas l'autre ;
- `swap` : le résultat arrive chez le propriétaire ; l'allocation donnée au routeur égale `montantEntrée` ;
- le refus de 200 USDC par `fleet_test_vault`, avec son lien HashScan.

**Le réveil par la chaîne (P2, très « Hedera »)** : le coffre peut **se reprogrammer lui-même** toutes les heures par le Schedule Service (`0x16b`, `scheduleCall`, HIP-1215, en service, VERIFIED) pour libérer la tranche horaire de l'agent. C'est la chaîne qui donne le rythme, et l'agent ne peut pas accélérer.

### 4.1 Les changements proposés le 2/12 (**proposé, à valider par JB**)

**Pourquoi :** les modèles d'agents retenus le 2/12 (spec S6 § 2 à § 2 quinquies) demandent **quatre changements** au coffre (R-TYPES § 4.0). Le panneau (spec S7) demande en plus **des lectures** (R-ERC § 3.1, point 7 ; PLAN § 9.2).

**Qui décide, et quand :** JB, avec [prénom 3], jeudi à 23 h au plus tard (PLAN § 8), pendant la relecture de la consigne N1-A (22 h 10 – 24 h). **Par défaut** (OPINION, PLAN § 8) : oui dès la nuit 1 pour la liste de jetons, les deux routeurs, le rôle `guardian` et les lectures (≈ 1 à 2 h de plus) ; le WHBAR et la demande d'accord en P2. **Si JB dit non,** la version du 1/12 (ci-dessus) reste valable telle quelle.

| # | Changement proposé | Pour quel modèle | Quand | Heures (ESTIMATED) |
|---|---|---|---|---|
| 1 | **une liste de jetons générique** : un plafond par 24 h et un maximum par opération **pour chaque jeton de la liste**, au lieu de deux jetons écrits en dur. Au départ, les deux USDC (Circle et SaucerSwap). **Le WHBAR `0.0.15058`** s'ajoute en P2 : il permet de **vendre** (une 3e allocation du propriétaire au coffre) | tous ; la vente (l'ordre « stop », plus tard le rééquilibreur) | la liste : nuit 1 ; le WHBAR : P2 | compris dans ≈ 1 à 2 h (PLAN § 8) ; la vente : + 6 à 10 h (R-TYPES, fiche 4) |
| 2 | **les deux routeurs de SaucerSwap** dans les destinataires permis : V2 `0.0.1414040` = `0x0000000000000000000000000000000000159398`, et V1 `0.0.19264` (son adresse EVM : [À VÉRIFIER au test S9]) | Smart DCA+ (le choix de la place) | nuit 1 | compris dans ≈ 1 à 2 h |
| 3 | **un rôle `guardian`** qui ne peut **que** mettre en pause : jamais relancer, jamais arrêter, jamais dépenser, jamais changer les règles (règle I17) | la Sentinelle | nuit 1 | compris dans ≈ 1 à 2 h ; la Sentinelle entière : 6 à 10 h (R-TYPES, fiche 2) |
| 4 | **une demande d'accord** : `requestLarge(…)` par l'agent, `approve(id)` par le propriétaire, exécution dans une fenêtre de validité (règle I18) | le feu vert | P2 (P1-P2 si le temps le permet) | 4 à 6 h, avec la carte du panneau (R-TYPES, fiche 5) |
| + | **des fonctions de lecture à la façon d'ERC-8511** (un brouillon, sur le forum seulement, qui décrit les règles publiques d'un compte d'agent) : `policyOf`, `isStopped` | le panneau (spec S7) | nuit 1 (P1) | ≈ 1 h (R-ERC § 3.1, point 7) |

**Le détail des changements proposés :**
- **`swap(montantEntrée, sortieMin, chemin, place)`** : `place` vaut V2 ou V1 (R-TYPES, fiche 1).
  - V2 : `exactInput(chemin, destinataire = propriétaire, échéance, montantEntrée, sortieMin)` (sélecteur `0xc04b8d59`) ;
  - V1 : `swapExactTokensForTokens` ;
  - dans les deux cas, le coffre donne au routeur choisi **l'allocation du montant, pas plus**, et le résultat va **au propriétaire**, jamais à l'agent.
- **Le rôle `guardian`** :
  - le propriétaire seul le nomme (par exemple `setGuardian(adresse)` ; une seule adresse, ou aucune) ;
  - le `guardian` ne peut appeler **que** `pause()` ;
  - **seul le propriétaire relance** (`unpause`) ;
  - l'événement dit qui a mis en pause (par exemple `PausedBy(adresse)`), pour que le panneau l'affiche.
- **Les lectures :**
  - `policyOf()` rend le hash du JSON des règles. Ce JSON est publié en 1er message (`set-rules`) du fil `orders-<agent>` (§ 5) : chacun peut recalculer le hash et le comparer ;
  - `isStopped()` rend vrai si le coffre est arrêté ou si sa date de fin est passée ;
  - **`lastRefusal` (la raison et l'heure du dernier refus), demandé par le PLAN § 9.2 : attention** (COMPUTED). Un refus du coffre **annule** la transaction (c'est le `CONTRACT_REVERT_EXECUTED` de la démo), et une annulation efface toute écriture du contrat. Le coffre ne peut donc pas garder la raison de ses propres refus. Deux voies, à trancher par JB et [prénom 3] :
    - **(a, par défaut, OPINION)** garder l'annulation ; pas de `lastRefusal` dans le contrat ; la raison se lit dans la transaction annulée (sur HashScan) et dans le journal de l'agent, que le panneau lit (spec S6 § 5 ; spec S7 § 4.3) ;
    - (b) ne pas annuler : émettre un événement de refus et garder `lastRefusal`. Mais alors la transaction passe en « réussie » sur HashScan, et le geste de la démo change ;
    - **pour l'agent N1-A :** en voie (a), ne pas coder `lastRefusal` dans le contrat, même si une consigne le cite : une lecture qui renverrait toujours « aucun refus » serait trompeuse. Le panneau lit alors le dernier refus dans `journal-<agent>` (spec S4 § 2.1).
- **La demande d'accord (P2)** (R-TYPES, fiche 5) :
  - au-delà d'un **seuil doux**, l'agent n'exécute pas : il appelle `requestLarge(montant, jeton, destinataire, …)` ;
  - le propriétaire signe `approve(id)` (depuis le panneau : `fleet_approve`, sous la règle I15) ;
  - l'agent exécute dans la fenêtre de validité (par exemple 30 min) ; sinon, la demande expire ;
  - **le seuil doux doit être sous le maximum par opération**, sinon il ne sert jamais (COMPUTED : avec 0,50 USDC par opération, un seuil à 1 USDC ne se déclenche pas) ;
  - la variante native de Hedera, une transaction programmée que le propriétaire co-signe, reste en P3 (PLAN § 2.5).
- **Le `payTo` des achats de l'agent :** quand l'agent paie en x402 (après `topUp`), l'hôte vérifie avant de signer que le `payTo` est une clé admise pour `inference`, égale à l'`agentWallet` de l'identité ERC-8004 de la passerelle. C'est la règle I16, appliquée aussi par l'hôte (OPINION ; spec S6 § 2).

**Les tests en plus** (si les changements sont validés) :
- **la liste de jetons :** I7 pour **chaque jeton de la liste** ; un plafond atteint pour un jeton ne bloque pas l'autre ;
- **les deux routeurs :** un `swap` par V1 et un par V2, chacun avec l'allocation exacte au routeur ; un 3e routeur, non permis → refus ;
- **I17 :** le `guardian` appelle `pause` → accepté ; `unpause`, `kill`, `pay`, `topUp`, `swap` et un changement de règles par le `guardian` → refusés ;
- **les lectures :** `policyOf` égale le hash du JSON publié sur `orders-<agent>` ; `isStopped` est vrai après `kill` et après la date de fin ;
- **I18 (P2) :** une dépense au-dessus du seuil doux sans `approve` → refus ; un accord expiré → refus ; un accord donné pour une autre demande → refus.

## 5. Les fils HCS (HCS = Hedera Consensus Service, des messages ordonnés et horodatés, 1 Ko par message, découpage automatique au-delà)

| Fil | Qui le crée | Qui écrit (clé d'écriture) | Ce qu'il contient |
|---|---|---|---|
| `machines` | la plateforme | la plateforme ou le vérificateur | la preuve brute de chaque machine (découpée), son verdict, son lien d'admission |
| `skills` (HCS-2, l'annuaire) | la plateforme | la plateforme | chaque publication : id, version, hashes, prix, statut, lien vers la transaction |
| `verify` | la plateforme | le vérificateur | le hash et le lien de chaque rapport de vérification |
| `ledger-<agent>` (un par agent scellé) | **la machine elle-même** : c'est sa 1re transaction, qui complète son compte (spec S2 § 1) | **la clé de l'agent, née dans l'enclave** | son **registre des recettes et des coûts**, une ligne par recette et par coût (`../ARCHITECTURE.md` § 5.5) : les recettes, et **trois sortes de coûts** (l'USDC payé sur Hedera, les frais en HBAR, les **coûts hors chaîne déclarés**, avec leur montant, marqués comme tels). **Chaque reçu y est une ligne** (son hash) : il n'existe **pas** de fil `receipts`. C'est le bonus du prix Hedera « *Most Profitable Agent* » |
| `journal-<agent>` (agents de nuit) | **l'hôte**, avec la clé de l'agent : c'est la 1re transaction de l'agent (spec S6 § 1) | la clé de l'agent, seule | chaque décision et chaque action, refus compris (bonus « *decision audit trail on HCS* » du prix « *Smartest DeFi Agent* ») ; à côté de chaque décision d'IA, le modèle qui l'a prise (« *AI decision (DeepSeek V4.1 Flash)* ») ; **une raison fait 200 caractères au plus, filtrée** (ni lien, ni code, ni mot d'instruction), par l'hôte, avant l'écriture ; en P2, les demandes du feu vert |
| `orders-<agent>` | **`fleet_launch`**, avec le portefeuille propriétaire (spec S6 § 4) | **le propriétaire**, seul | **1er message : `set-rules`, avec le JSON des règles et son hash** (celui que rend `policyOf`, § 4.1) ; puis `pause`, `resume`, `stop`, `set-rules`, `test-vault` ; et, pour la Sentinelle (P1), `test-sentinel` (une fausse lecture marquée TEST, spec S6 § 2 bis ; OPINION) ; lu par l'hôte en quelques secondes |

- **Pourquoi la raison est filtrée** (R-UI § 5.9 ; spec S7 § 10.3) : elle est écrite par une IA, à partir de données du marché, puis lue par Claude (`fleet_logs`). Le filtre l'empêche de porter une consigne cachée, comme le résumé d'une compétence (règle I4).
- **HCS est public et ne s'efface pas** : jamais un prénom, une adresse e-mail ni une adresse IP dans un message (CRITIQUE M5).
- **Ce qu'on dit :** « *every on-chain gain and cost is on HCS; off-chain costs are declared there too* ».
- **La contrepartie d'une recette** est écrite par son compte. La classe (externe, financée par nous, nôtre) est calculée par l'indexeur, à partir de données publiques (spec S4 § 2).
- **Le coût :** ≈ 0,0008 $ par message (VERIFIED), soit ≈ 0,0155 HBAR à 0,0515 $ le HBAR (COMPUTED). **25 HBAR paient ≈ 1 600 messages**, de quoi tenir jusqu'au 10/12 pour une machine (spec S2 § 3).

## 6. Le déploiement

- **L'outil :** Foundry, par le relais JSON-RPC de Hedera.
  - Hashio (le relais public) est gratuit, limité et « *development use only* » (VERIFIED le 1/12, https://docs.hedera.com/operators/json-rpc/index.md) : il sert pendant le développement ;
  - le produit en ligne garde un **relais de secours**, choisi par un réglage : **Validation Cloud** (gratuit, sans carte, 50 M d'unités par mois, 120 requêtes par seconde pour toute l'équipe), puis **QuickNode** (un mois d'essai, sans carte) ; `https://296.rpc.thirdweb.com`, sans clé, en dernier recours (VERIFIED le 2/12, VERIFS-2 § 1). Chez Validation Cloud, la clé est dans l'adresse : elle reste dans le `.env` du serveur, jamais dans git (spec S4 § 4).
- **Qui déploie, et avec quelle clé :**
  - **JB**, le **vendredi matin**, avec les scripts écrits par l'agent de la nuit 1, depuis le **compte déployeur séparé** (un compte du portail, créé et approvisionné en HBAR de test dès mercredi) ;
  - `AgentVault` est écrit la nuit 1 avec les autres contrats (N1-A), puis **déployé et testé de jour vendredi par C** (test S7, avec un compte déployeur dédié, jamais la clé de la plateforme) ; les cas restants, la nuit 2, par l'agent N2-A, avec le compte « **déployeur de nuit** » (**50 HBAR au plus**) ;
  - **la clé de la plateforme** (le propriétaire des contrats, qui fait `allowOs` et `allowImage`) n'est **jamais** donnée à un agent ;
  - aucune clé n'est affichée, copiée ni journalisée.
- **Le vérificateur DCAP d'Automata (route A)** (VERIFIED, recherche A3 § 6) :
  - les dépôts publics, aux versions épinglées : v1.1.0 du PCCS (`automata-on-chain-pccs`, le registre sur la chaîne des données d'Intel) et v1.2.0 du vérificateur (`automata-dcap-attestation`) ;
  - les **8 étapes** de `script/new-network.sh`, **à la main** (le script a des chemins en dur) ;
  - puis, dans `automata-dcap-attestation/evm` : `deploy-router`, `setup-router`, `updateVersionedDaoConfig`, `deploy-attestation`, `deploy-all-verifiers`, puis `config-verifier` 3, 4 et 5 ;
  - les variables `CHAIN_ID=296` et `TCB_EVAL=20` ; le P-256 est détecté tout seul (le vérificateur de daimo) ;
  - les données d'Intel (le « collatéral ») se chargent avec `automata-dcap-qpl-tool` ; le CLI `automata-dcap` dit ce qui manque. Chargées jeudi, elles valent jusqu'au 31/12 (COMPUTED, recherche A3 § 6) ;
  - le budget : **≈ 100 à 250 HBAR de test** (ESTIMATED, recherche § 3.2), couverts par un seul compte du portail (1 000 HBAR).
- Les adresses vont dans `deployments/hedera-testnet.json`, et les liens HashScan dans le README.
  - `deployments/` est au couloir A. **Exception écrite** pour l'adresse du coffre : C et l'agent N2-A écrivent `deployments/vault-*.json` (CRITIQUE § 7.2 ; OPINION, à confirmer par JB).
  - Les liens HashScan suivent la forme sans `@` (l'identifiant avec des tirets, ou l'horodatage : `README.md`, les règles communes).
- **Les registres ERC-8004** ne se déploient pas : ils existent déjà (VERIFIED). On relit leur case d'implémentation au test S7, puis à chaque point de contrôle (les adresses du 2/12 sont en tête de cette spec).
