# Les tests de faisabilité (jeudi 3/12, de 18 h à minuit, heure de Paris)

> **En une ligne :** sept tests, jeudi soir, décident de l'architecture avant toute vraie construction (les tests S1 à S5, et, depuis le 2/12, **le test S8**, les mods et le panneau, et **le test S9**, les oracles et les places). Le plus important est le **test S2** : est-ce que **le contrat de Hedera peut vérifier la preuve d'Intel lui-même** (route A) ? S'il échoue, on passe à la route B (preuve ZK) ou C (vérification hors chaîne, preuve brute publiée sur HCS et rejouable), **et on le dit**. À minuit, chaque test a son verdict dans `docs/spikes/S<n>.md` du nouveau dépôt, et JB en tient l'index dans `docs/spikes.md`.
>
> **Attention aux noms :** un « **test S1** » (ce fichier : les tests du jeudi) n'est **pas** la « **spec S1** » (le dossier `specs/` : ce que chaque pièce doit faire). Les numéros se ressemblent, mais ce sont deux choses différentes. On écrit donc toujours le mot en entier : « test S4 », « spec S4 ».

- **Date :** 1/12/2026 (mis à jour le 1/12 au soir, après les audits A1 à A5) (mis à jour le 2/12 au soir : équipe à 5, panneau des agents, modèles d'agents, standards). **Règle :** ces tests sont du **code jetable écrit après jeudi 18 h** (dans le nouveau dépôt, dossier `spikes/`). Avant 18 h, on ne prépare que **les comptes et les outils** (aucun code à nous), voir `AVANT-JEUDI.md`.
- **Qui :** à cinq, chaque test a un couloir (`BUILD-PLAN.md` § 3.1) : **A** JB, **B** Florent, **C** [prénom 3], **D** [prénom 4], **E** [prénom 5].
- **Où écrire le verdict** (par défaut, à confirmer par JB ; CRITIQUE § 7.2) : **un fichier par test**, `docs/spikes/S1.md` … `docs/spikes/S9.md`, pour que cinq personnes n'écrivent pas en même temps dans le même fichier ; `docs/spikes.md` devient l'index, écrit par JB à 22 h et à minuit.
- **Les mots du 2/12 :** **mod** : un module de Claude Code qui dessine dans son interface ; **volet** : la zone qu'il ouvre à côté du chat ; **élicitation** : la fenêtre de confirmation qu'un serveur MCP ouvre pendant un appel d'outil ; **oracle** : un service qui écrit le prix du marché sur la chaîne.
- **Liens :**
  - les faits sur Hedera sont dans `HEDERA.md` (recherche du 1/12) ;
  - les vérifications du 1/12 au soir (recherche A3, en lecture seule) sont dans `research/VERIFS-avant-jeudi-2026-12-01.md`. Elles sont reprises ici avec leur étiquette ;
  - les vérifications du 2/12 (VERIFS-2), le panneau (R-UI), les modèles d'agents (R-TYPES), les standards (R-ERC) et la critique du plan à 5 (CRITIQUE) sont dans `research/` (fichiers datés du 2/12).

---

## Vue d'ensemble

| # | Quoi | Qui | Quand | Boîte de temps |
|---|---|---|---|---|
| Test S1 | Les bases de Hedera : comptes, USDC, **compte creux (avant et après sa 1re transaction)**, transfert à 3 destinataires, **refus par allocation**, HCS ; **le relais de secours** (Validation Cloud) | **C** ([prénom 3]) | **19 h 10 – 20 h 10** | 1 h |
| Test S3 | Une VM Phala neuve (**`--image dstack-0.6.6`**, journaux privés) : preuve avec notre REPORTDATA (`attest()`), ouvrier sans réseau | A (JB) | 18 h 30 – 19 h 45 | 1 h 15 |
| **Test S2** | **La vérification DCAP par un contrat de Hedera** (les 8 étapes d'Automata) | A (JB) | 19 h 10 – 22 h | **≈ 3 h** |
| Test S5 | x402 sur Hedera : payer, partager, délai, **paquets de crédit**, Bazaar, secours | **E** ([prénom 5]) | 20 h – 22 h | 2 h |
| Test S4, 1re moitié | Le fournisseur du modèle (RedPill) : appel, preuve `/v1/aci/attestation` vérifiée par `@phala/aci-verifier`, outils, requête de 100 Ko | B (Florent) | **20 h – 20 h 45** | 45 min |
| Test S4, 2e moitié | **OpenCode (1.19.6 et 2.x) et Claude Code** branchés sur RedPill ; la fenêtre de confirmation dans OpenCode | **D** ([prénom 4]) | **20 h 30 – 21 h 45** | 1 h 15 |
| **Test S8** (nouveau) | **Les mods et le panneau** : `claude plugin test` sur les 6 machines ; le volet (à droite dans le terminal ; à gauche dans l'application de bureau ?) ; l'élicitation avec un champ ; OpenCode 2 ; le format des liens HashScan ; le nom du serveur MCP du module | **D** ([prénom 4]) | **19 h 10 – 20 h 30** | 1 h 20 |
| **Test S9** (nouveau) | **Les oracles et les places** : Chainlink et Supra lus en `eth_call` ; les cotations de SaucerSwap V1 et V2 ; l'écart du pool contre le marché ; l'âge maximal d'un prix | **C** ([prénom 3]) | **20 h 10 – 22 h** | 1 h 50 |
| Test S7 | Le coffre **par allocation, à deux jetons** (générique si JB l'a validé), le rôle `guardian`, les lectures ; un contrat qui se reprogramme (`scheduleCall`) ; une identité ERC-8004, **la lecture des trois registres ERC-8004 et le verdict de validation** | **C, de jour** (vendredi 14 h 15 – 19 h), puis l'agent de nuit **N2-A** (les cas restants) | vendredi, puis **nuit 2** ; lecture **samedi 8 h 30** | — |
| Test S6 | Claude Code avec de vrais appels d'outils (si le test S4 n'a pas suffi) | D | samedi 12 h – 14 h | 2 h |
| Test S0 | L'état du réseau de test de Hedera (v0.79.3 ; une v0.80 probable en décembre) | A (JB) | **mercredi** (fait le 2/12 par VERIFS-2), puis vendredi, dimanche, le 7 et le 10/12, sans code | 10 min |

**Pourquoi ces heures, à cinq** (PLAN § 4.2) : de 18 h à 19 h, chacun installe et clone, Florent met le site « hello » en ligne, et E écoute la cérémonie ; la **sync n° 1** a lieu à 19 h. Les tests commencent donc à 19 h 10. Le test S4 est coupé en deux : RedPill pour Florent, les agents de code pour D. À deux, Florent avait jusqu'à 7 h de tâches pour 6 h disponibles (COMPUTED, audit A1) ; à cinq, les tests S1 et S5 et la 2e moitié du test S4 passent à C, E et D. Le partage complet du temps est dans `TASKS.md` § 1, tranche 0.

---

## Test S1 — Les bases de Hedera (C, [prénom 3], 19 h 10 – 20 h 10)

**Le but :** savoir faire, en script, tout ce dont le produit a besoin côté argent et journaux.

**Les étapes :**
1. **Les comptes** : plateforme, opérateur, créateur de test.
   - Ils sont créés **avant jeudi 18 h** sur le portail, si le portail le permet (aucun code, `AVANT-JEUDI.md`) ; sinon, au début de ce test, par script depuis un compte du portail (on ne sait pas combien de comptes le portail permet par personne). Chacun des 5 a aussi son propre compte du portail ; **ses paiements comptent comme « nôtres »**, jamais comme externes.
   - Ce sont des comptes du réseau de test à clé ECDSA (secp256k1).
   - Un compte créé sur le portail de Hedera reçoit **1 000 HBAR** et a des associations automatiques illimitées (VERIFIED, recherche A3).
   - L'USDC de test vient du robinet de Circle, demandé **à la main** avec l'identifiant `0.0.x` : ce robinet refuse les adresses 0x… pour Hedera, et il a un captcha, donc aucun script ne peut l'appeler (VERIFIED, recherche A3).
2. **Le compte « creux »** (un compte créé par un simple envoi vers une adresse EVM neuve : il a un numéro, mais sa clé n'est pas encore enregistrée) :
   - on envoie un peu d'HBAR et d'USDC à une adresse EVM neuve ; le compte est créé tout seul ;
   - il reçoit l'USDC sans « association » manuelle (l'association est l'accord qu'un compte doit donner sur Hedera pour détenir un jeton). C'est déjà observé : le compte creux `0.0.11654658` a reçu 6 USDC sans aucune association (COMPUTED, recherche A3) ;
   - **l'essai avant :** un paiement d'USDC signé par le compte creux, mais dont les frais sont payés par un autre compte, comme le fait un facilitateur x402. **Attendu : refusé.** Un compte creux ne peut rien envoyer avant d'avoir payé lui-même une transaction (VERIFIED, doc de Hedera, 1/12). Noter le code exact ;
   - **la 1re transaction :** le compte creux paie lui-même une transaction (1 tinybar vers lui-même). Elle le complète. Si Hedera refuse un envoi de soi à soi, envoyer 1 tinybar au compte de la plateforme [À VÉRIFIER, ce test] ;
   - **l'essai après :** le même paiement. **Attendu : accepté.**
   - C'est exactement le parcours d'`init` : sans cette 1re transaction, le premier paiement x402 d'un utilisateur extérieur échouerait.
3. **Un transfert d'USDC à trois destinataires** dans une seule transaction : 85 % au créateur, 10 % à l'opérateur, 5 % à la plateforme, **signé par un compte « machine »** (c'est ce que fera la porte de chaque compétence après chaque paiement x402, qui, lui, ne va qu'à un seul destinataire).
4. **Le refus par le réseau** (le garde-fou le plus dur, recherche § 5.1) :
   - une allocation HIP-336 de 1 USDC (le droit, donné par un compte à un autre, de dépenser une somme à sa place) à un compte « agent » ;
   - un retrait de 0,5 accepté, puis un de 2 **refusé par Hedera** ;
   - **le code est vérifié d'avance** : `AMOUNT_EXCEEDS_ALLOWANCE` (n° 293) ; sans allocation, ce serait `SPENDER_DOES_NOT_HAVE_ALLOWANCE` (n° 292) (VERIFIED, code du nœud de Hedera, recherche A3). Le test le mesure et garde le lien HashScan ;
   - par une transaction native, **celui qui dépense doit aussi payer les frais** (VERIFIED) : le compte « agent » a donc besoin d'un peu d'HBAR ;
   - par un contrat (le coffre, test S7), HashScan montrera `CONTRACT_REVERT_EXECUTED` en haut, et le code d'allocation dans l'enregistrement « enfant ».
5. **HCS :**
   - un fil (« topic ») avec une clé d'écriture ;
   - un message ;
   - sa lecture par l'API REST du mirror node ;
   - le délai entre l'envoi et la lecture.
6. **Le relais JSON-RPC de secours** (VERIFIED le 2/12, VERIFS-2 § 1 ; le compte est créé par JB mercredi ou jeudi) :
   - Hashio, le relais public de Hedera, est gratuit mais « *for development and testing purposes only* » ;
   - **le secours à prendre : Validation Cloud** : une offre gratuite **sans carte**, le réseau de test de Hedera, 50 millions d'unités par mois (≈ 1,25 million d'`eth_call`, COMPUTED), **120 requêtes par seconde pour toute l'équipe** ; adresse `https://testnet.hedera.validationcloud.io/v1/<clé>` ;
   - ensuite **QuickNode** (un mois d'essai, sans carte, 15 requêtes par seconde) ; en dernier recours, sans inscription, `https://296.rpc.thirdweb.com` ;
   - **la mesure :** un `eth_chainId` (attendu : `0x128`, soit 296) et un `eth_blockNumber` sur chaque relais, comparés à Hashio ;
   - **la clé est dans l'adresse** : elle reste côté serveur (l'indexeur, le faucet, `demo-runner`, l'hôte de la flotte ; jamais le pont, le module ni le site, qui gardent Hashio puis thirdweb), jamais dans le site public ni dans le paquet npm ; « *verify it yourself* » garde Hashio ;
   - l'ordre de bascule dans le réglage : Hashio → Validation Cloud → QuickNode → thirdweb.

**Réussi si :**
- le lien HashScan montre un seul transfert avec trois destinataires ;
- le retrait au-delà de l'allocation est refusé, avec son code d'erreur ;
- le compte creux est refusé avant sa 1re transaction, et payé après ;
- le message HCS est lu en moins de 10 s ;
- le relais de secours répond avec le bon numéro de chaîne.

**Sinon :**
- compte creux : si le compte complété ne paie toujours pas, association et complétion à la main dans `init` (un aller-retour de plus) ;
- partage en deux transactions (à dire) ;
- lecture HCS par interrogation toutes les 3 s ;
- relais de secours : QuickNode, puis thirdweb ; pas notre propre relais ce week-end (il demande un compte opérateur qui paie, VERIFS-2 § 1.3).

## Test S3 — Une VM Phala neuve (A, JB, 18 h 30 – 19 h 45)

**Le but :** obtenir une preuve d'Intel qui contient **nos** clés, et vérifier qu'un conteneur peut vraiment tourner sans réseau.

**Les étapes :**
1. Un compose minimal, avec le SDK dstack **public** (`@phala/dstack-sdk` 0.6.0) et une image de base publique :
   - le service `kit-probe` tire une clé, demande la preuve avec **`client.attest(reportData)`**, où `reportData = sha256(clé)`, et sert `/attestation` (VERIFIED, dépôt `Dstack-TEE/dstack`, recherche A3) :
     - `reportData` fait de 1 à 64 octets, en `Buffer` ou `Uint8Array`, **jamais une chaîne** ;
     - la preuve TDX brute est dans `platform.data.quote`, le journal dans `platform.data.event_log`, nos octets dans `stack.data.report_data` ;
     - l'ancien `getQuote` est obsolète : le client par défaut du SDK 0.6.0 ne l'a plus ;
     - en v1, `getKey` donne d'autres clés qu'en v0 ;
     - le conteneur atteint l'agent de dstack par `/var/run/dstack.sock` (à monter) ;
   - un second service `worker` en `network_mode: none` partage un volume avec le premier. Phala n'écrit rien sur ce point : c'est probablement accepté, puisque c'est du Docker standard (ESTIMATED). C'est ce que le test mesure.
2. Le déployer sur Phala Cloud, **toujours avec `phala deploy --image dstack-0.6.6`** : Phala propose **dstack 0.6.7 depuis le 2/12**, et la CLI prend la plus récente image de production quand on ne précise pas l'image (VERIFIED, VERIFS-2 § 5.3). Une machine en 0.6.7 et une autre en 0.6.6 n'ont pas les mêmes mesures, et la liste `osAllowed` les refuserait. (Ou bien tout le monde passe en 0.6.7, et l'on relève ses mesures ici ; la 0.6.7 refuse les variables d'environnement absentes d'`allowed_envs` et change le RTMR3 des applications avec clés du KMS.) Noter :
   - l'image système : **dstack 0.6.6, l'image de production** (proposée par Phala depuis le 20/11, VERIFIED). La condition « au moins 0.5.15 ou 0.6.5 » (le conseil de Phala après les incidents de novembre, recherche § 9.3) est remplie ;
   - **jamais une image « dev »** : elle permet d'entrer en SSH dans la machine, et la preuve ne prouverait plus que personne n'est entré (leçon d'ArcHive, 9/11). `allowImage` refusera leur empreinte (invariant I14) ;
   - **mais dstack 0.6 n'a plus d'image « dev »** (VERIFIED le 2/12, VERIFS-2 § 5.3) : le SSH vient d'un conteneur **`dev-box`** que `phala deploy --dev-os` ajoute au compose ; il partage le PID, le réseau et l'UTS de la machine. Il change donc **l'empreinte du compose**, et **c'est la liste des empreintes permises par rôle (le compose exact) qui le refuse**. I14 reste utile contre les anciennes images « dev » (0.5.x). **Ajouter un test** : le compose construit ne contient aucun service `privileged: true`, `pid: host`, `network_mode: host` ni `uts: host` (les quatre marques du `dev-box`) ;
   - la taille et son prix horaire (VERIFIED, recherche A3) :
     - `tdx.small` (1 vCPU, 2 Go) : 0,058 $/h, soit ≈ 1,46 $ par jour avec 20 Go de disque ;
     - `tdx.medium` : 0,116 $/h (la taille au-dessus, pour la vidéo) ;
     - `tdx.large` : 0,232 $/h ; `tdx.xlarge` : 0,464 $/h ;
   - le disque se paie 0,000139 $ par Go et par heure, **même VM arrêtée** : on **supprime** les VM de test, on ne se contente pas de les arrêter ; les VM sont facturées **à la minute** (VERIFIED, VERIFS-2 § 6.2) ;
   - **le compte Phala** (VERIFIED le 2/12, VERIFS-2 § 6.2) : la carte n'est **pas** obligatoire (on peut recharger le solde), mais **sans carte, les VM s'arrêtent quand le solde tombe à 0** : JB garde la carte, ou recharge large ; un espace neuf a au plus **8 VM, 16 vCPU, 32 Go de mémoire et 160 Go de disque** (au-delà, « *No available nodes found* » ; une hausse se demande à cloud@phala.network) ;
   - le temps de démarrage ;
   - **le FMSPC** de la machine (lu dans la preuve), pour le test S2 ;
   - **les journaux des conteneurs : publics par défaut** (VERIFIED le 2/12, VERIFS-2 § 5) : chez dstack comme dans la CLI de Phala (`--public-logs` vaut `true`). **On les ferme** par `"public_logs": false` et `"public_sysinfo": false` dans le compose (ou `phala deploy --no-public-logs --no-public-sysinfo`) ; **on garde `public_tcbinfo: true`** (c'est la preuve, utile au juge). **Ce réglage est mesuré dans l'empreinte du compose**, donc prouvable : la page « *verify it yourself* » peut l'afficher. **Rien de secret sur la console série**, que Phala lit quand même. Pour déboguer, une machine à part, jamais admise.
3. Depuis `worker` :
   - un `curl https://example.com` doit **échouer** ;
   - l'écriture dans le volume partagé doit **réussir**.
4. Récupérer la preuve et le journal d'événements, et calculer l'empreinte attendue (MRTD, RTMR0 à 3, hash du compose).

**Réussi si :**
- la preuve contient notre REPORTDATA ;
- le `curl` échoue depuis `worker` ;
- le volume est partagé ;
- l'empreinte calculée égale l'empreinte mesurée ;
- l'image système est bien la 0.6.6, et le compose dit `"public_logs": false` ;
- le test des quatre marques du `dev-box` passe sur le compose construit.

**Sinon (réseau) :** un seul conteneur, et ffmpeg lancé par un utilisateur sans réseau (espace de noms réseau vide) ; ou la promesse réduite à « *no network access granted to creator code* », avec la preuve dans le compose.

## Test S2 — La vérification DCAP sur Hedera (A, JB, 19 h 10 – 22 h, le test qui décide)

> **Le lien avec le verdict ERC-8004 (2/12, P1) :** en route A, c'est `EnclaveRegistry`, un contrat qui a vérifié la preuve d'Intel, qui pourra répondre aux demandes de validation d'ERC-8004 (« *tee-attestation* », test S7). En route C, le validateur est notre vérificateur, et on le dit.

**Le but :** savoir si `EnclaveRegistry` peut vérifier une preuve Intel TDX **dans le contrat**, sur Hedera.

**Préparé mercredi, sans une ligne de notre code** (`AVANT-JEUDI.md`) : les deux dépôts publics d'Automata, clonés aux versions épinglées **hors du futur dépôt**, et leurs outils en Rust compilés. OPINION : ce sont des bibliothèques publiques, permises en Classic. Le test n'a que 3 h : on ne compile rien jeudi soir.

**Les étapes :**
1. Partir des dépôts **publics** d'Automata, aux versions épinglées, cités dans `docs/how-its-made.md` (VERIFIED, recherche A3) :
   - `automata-network/automata-on-chain-pccs` **v1.1.0** (le PCCS : le registre, sur la chaîne, des données d'Intel) ;
   - `automata-network/automata-dcap-attestation` **v1.2.0** (le vérificateur).
2. Les déployer sur le réseau de test de Hedera, par le relais JSON-RPC (Hashio) et Foundry. Le script `script/new-network.sh` du PCCS contient des chemins en dur : on suit donc **ses 8 étapes à la main** (VERIFIED, script lu le 1/12) :
   1. `forge build` dans le PCCS ;
   2. `make deploy-helpers RPC_URL=…` (avec `FmspcTcbHelperV2`) ;
   3. `make deploy-dao` ;
   4. `script/automata/versioned/deploy_versioned.sh tcb-eval` ;
   5. `deploy_versioned.sh versioned $TCB_EVAL` ;
   6. `deploy_versioned.sh storage-v2`, puis `deploy_versioned.sh fmspc-v2 $TCB_EVAL` ;
   7. les rôles : `config_versioned.sh` (tcb-eval, versioned, fmspc-v2) avec l'adresse `ATTESTER` ;
   8. dans le dépôt du vérificateur :
      - copier `deployment/296.json` dans `evm/lib/automata-on-chain-pccs/deployment/` ;
      - lancer `rust-crates/scripts/update_pccs_deployment.sh --local 296` ;
      - puis, dans `evm/` : `make deploy-router`, `make setup-router`, `forge script forge-script/DeployRouter.s.sol:DeployRouter --sig "updateVersionedDaoConfig(uint32)" $TCB_EVAL`, `make deploy-attestation`, `make deploy-all-verifiers`, puis `make config-verifier QUOTE_VERIFIER_VERSION=3`, puis `=4` et `=5`.

   **Les variables :**
   - `RPC_URL` (Hashio) ;
   - **`CHAIN_ID=296`** (l'id de chaîne EVM du réseau de test, COMPUTED par `eth_chainId`, recherche A3) ;
   - **`TCB_EVAL=20`** (le numéro d'évaluation actuel d'Intel pour nos deux FMSPC, COMPUTED) ;
   - `ATTESTER` ;
   - la clé du compte déployeur (`PRIVATE_KEY` ou un « keystore » de `cast`), **jamais affichée**.

   **Le P-256** (la courbe des signatures d'Intel ; Hedera n'a pas de précompilé pour elle) est détecté tout seul : les scripts essaient `0x100`, puis le **vérificateur de daimo déjà déployé** (`0xc2b78104907F722DABAc4C69f826a522B2754De4`, ≈ 411 500 gaz, VERIFIED). Le test passe par `cast call` : il faut `--ffi` et `RPC_URL`.

   Noter :
   - la taille de chaque contrat (24 Ko au plus) ;
   - le gaz de chaque déploiement ;
   - les éventuels refus propres à Hedera.
3. Charger les données d'Intel (le « collatéral » : certificats, listes de révocation, TCB, identité du QE) dans le PCCS :
   - **l'outil officiel** : `automata-dcap-qpl-tool --quote_hex <preuve> -p <clé> --chain_id=296 --rpc_url=$RPC_URL`, qui ajoute ce qui manque ; le CLI `automata-dcap` dit ce qui manque (`qpl check`) et vérifie la preuve sur la chaîne (`verify onchain`) (VERIFIED, README d'Automata) ;
   - **le FMSPC** (l'identifiant de la famille processeur et plateforme) des machines de Phala est **`20A06F000000` ou `90C06F000000`**. Il dépend du nœud : on prend celui de **la preuve de notre VM** (test S3) (COMPUTED, preuves publiques de Phala, recherche A3) ;
   - **la validité :** les données d'Intel prises le 1/12 valent **jusqu'au 31/12** (la CA racine jusqu'au 26/02/2027). Chargées jeudi, elles tiendront au-delà du 10/12 : **le risque d'expiration est levé** (COMPUTED, recherche A3). On note quand même la date ;
   - **le budget en HBAR :** ≈ 100 à 250 HBAR de test pour toute la mise en place (ESTIMATED). **Un compte créé sur le portail reçoit 1 000 HBAR** (VERIFIED, recherche A3) : un seul suffit, et le robinet web n'est qu'un complément.
4. Vérifier d'abord une **preuve d'exemple publique** du dépôt d'Automata (on n'attend pas le test S3), puis **la preuve fraîche du test S3**.
5. Mesurer :
   - le gaz de la vérification, contre la limite par transaction de Hedera (15 M, `HEDERA.md`) ;
   - le passage de la preuve (≈ 5 à 8 Ko) dans une transaction « jumbo », que Hedera accepte jusqu'à 128 Ko de données d'appel (VERIFIED, docs de Hedera et HIP-1086, recherche du 1/12) ;
   - le coût en HBAR.

**Réussi si :** la vérification de la preuve fraîche réussit dans une transaction, sous la limite de gaz. **Route A.**

**Sinon :**
- **Route B** (preuve ZK de la vérification DCAP, vérifiée sur Hedera par un vérificateur Groth16) : seulement si un prouveur public marche en moins d'une heure de mise en place. Probablement non en 72 h (OPINION).
- **Route C** :
  - notre **vérificateur** (un service, idéalement dans une enclave lui aussi) vérifie la preuve hors chaîne avec la bibliothèque DCAP publique ;
  - il publie **la preuve brute et son verdict sur HCS** (rejouable par tous) ;
  - `EnclaveRegistry` admet la clé sur sa signature ;
  - **on le dit** : « *the machine check runs off-chain today; anyone can replay it from HCS; on-chain verification is blocked by [raison mesurée]* ». L'accroche reste, la règle devient « *verified and public on Hedera* ».

**Le piège à éviter :** passer la nuit sur le test S2. **À 22 h, on tranche** (et on l'écrit à minuit dans `docs/spikes.md`).

## Test S5 — x402 sur Hedera (E, [prénom 5], 20 h – 22 h)

**Le but :** payer à l'appel en USDC sur Hedera, avec le partage, en un temps compatible avec un agent de code ; et vendre l'IA par **paquets de crédit**.

**Ce qu'on sait déjà (VERIFIED, recherche A3) :**
- **Les limites de Blocky402 testnet :** 100 requêtes par minute et par adresse IP, rafale de 10, puis erreur 429.
  - Un paiement coûte deux appels (`/verify`, puis `/settle`), et tous les appels de notre passerelle partent de la même adresse.
  - Donc **≈ 50 appels payés par minute au plus pour toute la passerelle** (COMPUTED).
  - Un agent de code fait plusieurs requêtes par minute : **les paquets de crédit sont nécessaires**.
- **Le Bazaar** (l'annuaire x402 des services payants) :
  - on y figure en déclarant **`extensions.bazaar`** (`info` et `schema`) dans notre réponse 402 ;
  - le facilitateur nous inscrit quand il voit passer un paiement qui porte cette extension ;
  - l'annuaire de Blocky402 testnet n'avait que 2 entrées le 1/12 : nous serions la 3e.
- **Les secours sans clé**, sur le réseau de test : **x402.org** (`https://x402.org/facilitator`) et **Launa** (`https://testnet.facilitator.launa.dev`).

**Les étapes :**
1. Un petit serveur qui répond 402 avec les conditions de paiement du schéma Hedera de x402 (`HEDERA.md`), **avec l'extension `bazaar`** dès cette première route payante.
2. Un client qui signe le paiement et le rejoue, depuis un compte **tout juste complété** (après sa 1re transaction, test S1, étape 2) : c'est le cas d'un nouvel utilisateur d'`init`.
3. Le facilitateur :
   - **Blocky402** (public), d'abord ;
   - s'il tombe ou limite : **x402.org** ou **Launa** (sans clé) ;
   - en dernier recours, le nôtre, avec les bibliothèques publiques (`@x402/hedera`), seulement si les trois tombent. Il n'est pas testé jeudi sauf dans ce cas.
   - Le partage ne passe **pas** par x402 : un seul `payTo` (VERIFIED).
4. **Le paquet de crédit :** `POST /v1/credits` à prix fixe, payé en x402, puis 10 requêtes sur ce crédit, **sans nouveau transfert**. Nos tarifs de la démo : DeepSeek V4.1 Flash par défaut, 0,15 USDC les 10 requêtes ; GLM-5.3 à 0,50 USDC les 10 (option). L'achat d'un paquet compte comme un appel pour le plafond du portefeuille local (0,20 USDC par appel).
5. Mesurer le délai : de la requête à la réponse, et jusqu'au règlement visible sur HashScan.
6. Après le premier paiement, regarder `/discovery/resources` de Blocky402 : notre route y est-elle ? On ne sait pas si l'inscription a lieu dès `/verify` ou seulement après `/settle` [À VÉRIFIER, ce test].

**Réussi si :**
- un appel payé est réglé en moins de 5 s ;
- le paiement arrive sur le compte de la machine, et le transfert de partage qui suit a trois destinataires ;
- un paquet acheté donne 10 requêtes, avec un seul transfert sur HashScan ;
- le compte tout juste complété paie.

**Décisions :**
- **compétences et agents** : x402 à l'appel ;
- **IA de l'agent de code** : **un paquet de crédit acheté en x402** (`POST /v1/credits`, prix fixe), puis des requêtes sur ce crédit ; x402 à chaque appel pour un agent sans crédit. L'ancienne « session prépayée » (un simple transfert, puis un crédit tenu par la passerelle) est **abandonnée** : ce n'est plus du x402, on perdrait le facilitateur qui paie les frais et le bonus « *pays for its own data via x402* » ;
- **facilitateur** : Blocky402, x402.org, Launa ou le nôtre.

## Test S4 — Le fournisseur du modèle, OpenCode et Claude Code (deux moitiés, 20 h – 21 h 45)

**Le but :** choisir le GPU confidentiel, vérifier qu'on peut **prouver** le second maillon, et savoir si OpenCode **et** Claude Code marchent dessus.

**Qui :**
- **Florent (B)** fait les étapes 1 à 4 (RedPill), de 20 h à 20 h 45 ;
- **[prénom 4] (D)** fait les étapes 5 et 6 (OpenCode et Claude Code), de 20 h 30 à 21 h 45, juste après son test S8.
- La clé de RedPill est créée mercredi et rangée dans le coffre de secrets, **dans les collections des couloirs B et D** : les deux moitiés peuvent tourner en même temps.

**Les étapes :**
1. La clé d'API RedPill, créée mercredi, avec un budget (secours : NEAR AI Cloud, seulement ses modèles marqués `owned_by: nearai`, les autres ne sont pas en enclave). Au plus 300 requêtes par minute par espace de travail ; budget atteint : erreur `402 insufficient_quota` (VERIFIED, recherche A3).
2. Un appel compatible OpenAI avec un modèle de code qui sait les outils (VERIFIED, liste de RedPill du 1/12 ; prix par million de jetons, entrée puis sortie) :
   - `deepseek/deepseek-v4.1-flash-1017` (0,30 $ / 1,20 $) : **le modèle par défaut** de la démo ;
   - `z-ai/glm-5.3` (1,40 $ / 4,40 $, contexte 1 M) : en option ;
   - `z-ai/glm-5.3-flash` (0,15 $ / 0,50 $) : le moins cher avec les outils.
3. **La preuve**, le rapport `aci/1` (preuve Intel TDX, preuve NVIDIA, clés de signature et TLS, commit du code de la passerelle de RedPill) (VERIFIED, docs de Phala et npm, recherche A3) :
   - la route canonique : `GET https://api.redpill.ai/v1/aci/attestation?nonce=<64 caractères hexadécimaux>`, sans clé ;
   - la vérifier avec l'outil officiel **`@phala/aci-verifier`** 0.11.1 :
     - `connectAci()` vérifie le rapport et **épingle la connexion TLS** sur la clé prouvée ;
     - `verifyReceipt()` vérifie chaque reçu ;
   - `/v1/attestation/report?model=` n'est plus qu'un ancien alias, mais c'est lui qui donne la preuve NVIDIA **par modèle** : n'utiliser qu'un modèle dont le rapport porte sa propre preuve, et noter quel fournisseur le sert ;
   - dans la route canonique, c'est la passerelle de RedPill qui vérifie le GPU : le reçu porte `upstream.verified.result = verified`, et l'option de requête `"provider": {"aci_verified": true}` l'exige ;
   - une version `gateway-stable-2026-12-01` de cette passerelle est sortie le 1/12 : l'empreinte peut changer pendant le hackathon, mais les changements sont annoncés au moins 3 jours avant ;
   - noter ce qui se vérifie **vraiment**.
4. Tester les appels d'outils natifs (`tools`), et une requête de 100 Ko.
5. **OpenCode, selon sa version** (correction du 2/12, VERIFIED par R-UI § 2.3, https://opencode.ai/docs/migrate-v1) : le format que la recherche A3 appelait « le nouveau format d'OpenCode 1.19.6 » est **celui d'OpenCode 2**. OpenCode 1.19.6 reste la dernière version sur npm (`opencode-ai`) ; la v2 s'installe par son propre installateur, **qui remplace la v1** (la tester sur une 2e machine, un 2e utilisateur ou un conteneur). La doc prévient : « *V1 and V2 use the same configuration locations, so do not point V1 at files after converting them to native V2-only shapes.* »
   - **en 2.x** : un fournisseur `providers.<id> = {name, env, package: "@opencode/ai/providers/openai-compatible", settings: {baseURL}, models}` ; un serveur MCP local `mcp.servers.<nom> = {type: "local", command: [...], environment}` ;
   - **en 1.x** : l'ancien format, `provider` (avec `options.baseURL`), et `mcp` avec le nom du serveur directement dessous ; le guide OpenCode de Phala l'utilise encore ;
   - `init` lira `opencode --version` et écrira le bon format : **[À VÉRIFIER ici] sur les deux versions** ;
   - une tâche, sur chacune des deux versions ;
   - **la fenêtre de confirmation dans OpenCode** (VERIFIED par CRITIQUE I4, https://github.com/anomalyco/opencode/issues/63463) : OpenCode 2 **accepte tout seul** une élicitation dont le formulaire n'a aucun champ (« *OpenCode replies `accept` with `{}` itself and never shows the message* ») ; le bogue est ouvert depuis le 12/11/2026, et son correctif n'est pas fusionné. Avec un petit serveur MCP jetable, vérifier qu'une élicitation **avec un champ obligatoire** (taper un montant, ou cocher « *I confirm* », non coché par défaut) s'affiche et attend l'humain, **en 2.x et en 1.19.6** (1.19.6 : [À VÉRIFIER]) ; **une fenêtre vide ou refusée ne doit rien dépenser**.
6. **Claude Code**, par le guide officiel de RedPill (VERIFIED, recherche A3) :
   - `ANTHROPIC_BASE_URL=https://api.redpill.ai` (sans `/v1`) ;
   - `ANTHROPIC_AUTH_TOKEN=<clé>`, et `ANTHROPIC_API_KEY` vide ;
   - `ANTHROPIC_MODEL=z-ai/glm-5.3` ;
   - `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1` ; en cas d'erreur 400, `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1` ;
   - 3 tâches (lire, modifier, lancer les tests) ;
   - pour `init`, les commandes sans fenêtre interactive (mises à jour le 2/12, VERIFIED par R-UI § 1.4) : **le module en une commande**, `claude plugin install <nom> --marketplace <org>/<nom>` (Claude Code 2.1.292 ou plus ; portée `user` par défaut) ; sinon `claude plugin marketplace add <org>/<nom>`, puis `claude plugin install <nom>@<place> --scope user`. **`claude mcp add` n'est plus utilisé** : le module porte le serveur MCP, sinon les outils seraient là deux fois ;
   - les mods se chargent aussi derrière une passerelle (`ANTHROPIC_BASE_URL` et `ANTHROPIC_AUTH_TOKEN`) depuis Claude Code 2.1.290 (VERIFIED par R-UI § 1.3) : le vérifier ici, avec les variables de RedPill.
   - Les outils sur `/v1/messages` sont **probables**, mais pas écrits en toutes lettres (ESTIMATED) : c'est ce que ce test mesure.

**Réussi si :**
- la réponse arrive ;
- la preuve du GPU se vérifie (avec `@phala/aci-verifier`) ;
- les outils natifs marchent ;
- OpenCode fait sa tâche, en 1.19.6 et en 2.x, chacun avec son format ;
- la fenêtre de confirmation avec un champ obligatoire s'affiche dans OpenCode, et une fenêtre vide ou refusée ne dépense rien ;
- Claude Code réussit 2 tâches sur 3 avec de vrais appels d'outils, en moins de 2 min chacune (sinon, test S6 samedi avec `claude-code-router`).

**Sinon :**
- outils émulés en texte (comme dans ArcHive) ;
- si la preuve ne se vérifie pas, le bandeau affiche « *GPU link: not verified* », jamais « 0 ».

## Test S8 — Les mods et le panneau (D, [prénom 4], 19 h 10 – 20 h 30 ; nouveau le 2/12)

**Le but :** savoir, avant la nuit 1, si le module Claude Code et son volet marchent là où l'équipe, le tournage et le juge les utiliseront ; et trancher le côté du volet. Le code de ce test est **un mod jetable**, écrit après 18 h, dans `spikes/`.

**Ce qu'on sait déjà (VERIFIED le 2/12 ; R-UI § 1 et § 6.4, CRITIQUE § 4 et § 5) :**
- **les mods sont publics et activés par défaut** : « *Mods are on by default. In the terminal, use Claude Code v2.1.287 or later* » ; dans l'application de bureau, à partir de la 2.1.286 ;
- **leur interface est en « *EARLY ACCESS* »** (« *this surface may change between releases without notice* ») : la 2.1.333 a ajouté `wait` à `$.ui.open`, la 2.1.334 `placement: "full"` ;
- **la version du juge** : la voie « *stable* » est **2.1.331**, la dernière **2.1.334** (`npm view @anthropic-ai/claude-code dist-tags`, 2/12) ; la stable a « environ une semaine » : elle peut changer pendant le week-end ;
- **dans le terminal, le volet est à droite**, en plein écran seulement, 45 % de la largeur au plus ; **la gauche y est impossible** (aucune option de `$.ui.open` ne choisit le côté) ; en mode classique, il se met au-dessus de la saisie ; ouvert par le mod tout seul, il lui faut 144 colonnes (110 après une 1re ouverture par l'utilisateur) ;
- **dans l'onglet Code de l'application de bureau**, les volets se déplacent à la souris (« *Drag a pane by its tab… to reposition it* ») ; **celui d'un mod : [À VÉRIFIER, ce test]** ;
- dans VS Code (2.1.299 ou plus), il se met à côté du chat si le panneau fait 800 pixels ou plus ;
- **les mods ne tournent pas dans le chat ordinaire de l'application Claude**, ni avec `claude -p`, ni sur le téléphone ;
- `$.mcp.call` appelle notre MCP **sans question de permission** ; Claude Code affiche les élicitations (« *an interactive dialog in the terminal* ») ; mais un crochet `Elicitation` de l'utilisateur peut y répondre seul : on ne dit donc jamais « *only a human can answer* » ;
- `claude plugin test` répond « *no hooks module to load* » quand les mods peuvent se charger, et « *the rollout switch served off* » quand Anthropic les a coupés.

**Les étapes :**
1. **Sur les 6 machines** (les 5 de l'équipe et celle du tournage) : `claude --version`, puis `claude plugin test` dans un **dossier vide** ; chacun colle la réponse dans le salon. Un compte d'entreprise ou une machine gérée peut bloquer les mods (`allowManagedModsOnly`, `strictKnownMarketplaces`) : le noter.
2. **La version :** sur la machine de D et sur celle du tournage, régler `DISABLE_AUTOUPDATER` à `"1"` dans le réglage `env` (chacun chez soi, CRITIQUE I6), pour que la version ne bouge pas pendant le week-end ; tester le mod jetable sur **2.1.331 (stable) et 2.1.334 (dernière)**.
3. **Le volet, sa place :**
   - dans le terminal en plein écran (`/tui fullscreen`) : il s'ouvre **à droite** ; d'abord par la commande, puis par le mod tout seul (144 colonnes) ;
   - **dans l'onglet Code de l'application de bureau** : glisser d'abord un volet intégré (Terminal ou Changes) à gauche du chat ; puis le volet du mod. **Peut-il aller à gauche ?** Si oui, l'acte 3 peut se filmer là, volet à gauche (décision de JB et Florent à minuit) ;
   - dans VS Code : à côté du chat, à 800 pixels ou plus.
4. **L'élicitation, avec un champ :** le mod jetable appelle par `$.mcp.call` un outil d'un petit MCP jetable ; l'outil ouvre une élicitation **avec au moins un champ obligatoire** (taper un montant, ou cocher « *I confirm* », non coché par défaut). **S'affiche-t-elle ?** Sinon, le repli est `$.ui.ask` (la fenêtre de question de Claude Code). Une fenêtre refusée ne dépense rien.
5. **OpenCode 2** (avec la 2e moitié du test S4) : la même élicitation avec un champ s'affiche-t-elle ? (OpenCode 2 accepte tout seul une élicitation **sans** champ : bogue 63463.) Si le temps reste : OpenCode 2 a-t-il bien une section de barre latérale (`sidebar.content`) et un volet de session (`session.panel`), pour le greffon en P2 ?
6. **Les liens HashScan :** le format sans `@` (l'identifiant de transaction avec des tirets, `0.0.x-sss-nnn`, ou l'horodatage de consensus ; VERIFIED par VERIFS-2 § 6.3) s'ouvre-t-il depuis le volet, dans l'application de bureau et dans VS Code (qui n'acceptent que `https:`, sans `@`) ?
7. **Le nom du serveur MCP du module**, vu par `$.mcp.call` : `plugin:<nom>:<serveur>` d'après la doc ; le noter tel qu'il apparaît.

**Réussi si :**
- `claude plugin test` répond « *no hooks module to load* » au moins sur la machine de D et sur celle du tournage ;
- le volet s'ouvre à droite dans le terminal en plein écran, sur la stable et sur la dernière ;
- l'élicitation avec un champ s'affiche pour un appel lancé par le mod ;
- un lien HashScan sans `@` s'ouvre.

**Sinon :**
- mods coupés sur une machine : celle-là ne sert pas à développer le module ; D garde une machine où ils se chargent ; les outils `fleet_*` dans le chat restent partout ;
- l'élicitation ne s'affiche pas pour un appel du mod : `$.ui.ask` dans le mod (la confirmation n'est alors plus dans le MCP : le dire), ou le bouton d'une dépense remplit seulement la saisie (`$.prompt.fill`), et c'est l'appel de Claude qui ouvre la fenêtre du MCP (spec S7 § 10.2 ; à trancher par D et JB à minuit) ;
- le volet ne s'affiche nulle part : la version allégée (la bande, `/<nom>`, les notifications) et la page de l'agent sur le site ;
- **la gauche, au sens littéral :** la page web de l'agent ouverte à gauche de l'écran, et Claude à droite (deux fenêtres côte à côte).

**Ce que ce test ne remplace pas :** les tests du module sur 4 surfaces (`claude plugin test`, tâche P.6), vendredi, et les essais de la nuit 2 (N2-D).

## Test S9 — Les oracles et les places (C, [prénom 3], 20 h 10 – 22 h ; nouveau le 2/12)

**Le but :** régler Smart DCA+ et la Sentinelle sur des prix vrais : lire **Chainlink et Supra**, mesurer leur âge et leur écart ; mesurer l'écart entre SaucerSwap V1 et V2 ; mesurer l'écart du pool contre le marché. Tout en **lecture seule** (`eth_call`), sans transaction.

**Ce qu'on sait déjà (VERIFIED ou COMPUTED le 2/12, en lecture seule, par R-TYPES § 3 et CRITIQUE § 4) :**
- **Chainlink HBAR/USD** : `0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a`, fonction `latestRoundData`, 8 décimales ; 0,05042615 $ à 19 h 56 UTC ; ce jour-là, des mises à jour espacées de 5 min à 1 h 26 ;
- **Supra** : push `0x6Cd59830AAD978446e6cc7f6cc173aF7656Fb917` (toutes les heures, écart de 5 %, d'après sa doc), fonction `getSvalue` ; pull `0x6bf7b21145Cbd7BB0b9916E6eB24EDA8A675D7C0` ; **la paire 432** = 0,050095 $ à 18 h 45 UTC : c'est le HBAR, puisque le prix concorde avec Chainlink, mais **son nom est [À VÉRIFIER]** ; les paires BTC (0) et ETH (1) sont figées depuis juin 2026 ;
- **Pyth** répond 401 sans clé : on ne s'en sert pas ;
- **SaucerSwap V2** : SwapRouter `0.0.1414040`, QuoterV2 `0.0.1390002` ; le pool n° 91 (`0.0.9283328`, USDC `0.0.5449` / WHBAR `0.0.15058`, frais de 0,3 %) donnait 2,345544 USDC de test pour 1 HBAR à 18 h 56 UTC ;
- **SaucerSwap V1** : RouterV3 `0.0.19264`, Factory `0.0.9959` ;
- **l'écart entre V1 et V2** : pour acheter du HBAR avec de l'USDC, V2 donnait ≈ 7,4 % de plus que V1 (après ses frais) ; pour vendre du HBAR, V1 donnait ≈ 7,4 % de plus ;
- **le piège ×47** : le pool cote le HBAR ≈ 47 fois au-dessus du vrai prix ; un garde « le pool contre l'oracle » refuserait tout ;
- le carnet d'ordres de SaucerSwap V3 répondait 503 sur le réseau de test.

**Les étapes :**
1. Lire Chainlink et Supra (paire 432) en `eth_call`, plusieurs fois pendant le test : le prix, l'heure de la dernière mise à jour, **l'âge**, et **l'écart entre les deux** ;
2. Chercher le nom de la paire 432 dans la liste officielle des paires de Supra ;
3. Coter 1 USDC de test en HBAR sur V2 (`quoteExactInput` du QuoterV2) et sur V1 ; noter l'écart, à l'achat et à la vente ;
4. Mesurer le prix du pool contre le marché : le ×47 a-t-il bougé ?
5. Relancer l'API de test du carnet d'ordres de V3 ;
6. **En déduire les seuils** de Smart DCA+ et de la Sentinelle : l'âge maximal d'un prix (le flux de test a eu des trous d'≈ 1 h 30 ; 3 h proposées par R-TYPES), l'écart maximal entre oracles (3 % pour Smart DCA+, 5 % pour la Sentinelle, proposés par R-TYPES) ;
7. Noter l'écart V1/V2 du jour : le geste « *bought on V2, 7 % more HBAR than V1 would have given* » ne se dit que s'il est encore vrai dimanche.

**Réussi si :**
- les deux oracles se lisent, avec leur âge et leur écart ;
- les deux places se cotent, avec leur écart ;
- les seuils sont écrits dans le verdict.

**Sinon :**
- Supra muet ou figé : Smart DCA+ ne lit que Chainlink, avec un âge maximal, et l'on retire la phrase « deux oracles » ; la Sentinelle surveille l'âge de Chainlink ;
- Chainlink plus vieux que l'âge maximal : aucun achat (la règle « rien en cas de doute »), et on le dit ;
- V1 et V2 cotent pareil : le choix de la place reste, sans le geste des 7 % ;
- tout bloque : Smart DCA de base (une décision d'IA suffit au prix « *Smartest DeFi Agent* »).

## Test S7 — Le coffre, l'USDC (HTS) dans un contrat, le réveil et l'identité (C de jour vendredi, puis l'agent de nuit N2-A ; lecture samedi 8 h 30)

**Le but :** que `AgentVault` puisse tirer, verser et refuser de l'USDC de Hedera **sans jamais le garder** ; qu'un contrat sache se reprogrammer ; qu'un agent ait une identité ; **que le verdict de la machine aille dans le registre de validation d'ERC-8004** (P1).

**Quand et comment (mis à jour le 2/12, PLAN § 4.4 et § 4.5) :** le coffre est écrit la nuit 1 (N1-A), avec les autres contrats. **Il est déployé et testé de jour, vendredi de 14 h 15 à 19 h, par C** ([prénom 3]), avec un compte déployeur dédié (jamais la clé de la plateforme). **L'agent de nuit N2-A fait les cas restants** la nuit 2 (dont le flux de validation ERC-8004 et `scheduleCall`), avec le compte « déployeur de nuit » (50 HBAR au plus, jamais la clé de la plateforme).

**Ce qu'on sait déjà (VERIFIED, code du nœud de Hedera, recherche A3) :**
- un contrat peut faire `transferFrom(propriétaire, destinataire, montant)` de l'USDC grâce à une allocation HIP-336 donnée **au contrat** ;
- au-delà de l'allocation : `AMOUNT_EXCEEDS_ALLOWANCE` ; sans allocation : `SPENDER_DOES_NOT_HAVE_ALLOWANCE` ; destinataire non associé : `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT` ;
- la route est confirmée par la doc et par le code : le test la mesure.

**Les étapes :**
1. Un coffre minimal, **sans dépôt ni retrait** : l'argent reste sur le compte du propriétaire, et le coffre ne fait que tirer dans des allocations.
   - **Deux jetons, deux allocations** du propriétaire au coffre :
     - l'USDC de Circle (`0.0.429274`) pour `pay` et `topUp` ;
     - l'USDC de SaucerSwap (`0.0.5449`) pour `swap`.
   - Des **plafonds par jeton**.
   - **Les associations :** le coffre s'associe à `0.0.5449` (il le détient un instant pendant `swap`) ; le propriétaire est associé au WHBAR `0.0.15058` (ce que rend `swap`).
   - Dans chaque jeton, un `transferFrom(propriétaire, destinataire permis, 0,01)` : **accepté**.
   - Une demande de **200 USDC** (en USDC de SaucerSwap, celui de l'échange, recherche A5) : **refusée par le coffre**, `CONTRACT_REVERT_EXECUTED` sur HashScan.
   - Une demande qui dépasse l'**allocation** : `CONTRACT_REVERT_EXECUTED` en haut, et `AMOUNT_EXCEEDS_ALLOWANCE` dans l'enregistrement enfant.
   - L'allocation remise à **0** par le propriétaire : un `transferFrom` de 0,01 **échoue** (refus du réseau). C'est l'invariant I8 : le propriétaire coupe tout, sans le coffre ni l'enclave.
   - **Si la version générique est retenue** (décision de JB et de [prénom 3] jeudi à 23 h ; spec S1 § 4, « proposé ») : le rôle **`guardian`** met le coffre en pause (**accepté**), mais ne peut ni relancer (`unpause`) ni dépenser (**refusés** : règle I17) ; les **deux routeurs** de SaucerSwap (V2 `0.0.1414040`, V1 `0.0.19264`) sont des destinataires permis ; les **lectures** à la façon d'ERC-8511 (`policyOf`, `isStopped`) répondent ; la raison d'un refus se lit sur la transaction annulée (HashScan) et dans le journal ; **si la vente est gardée** (P2), une allocation de WHBAR au coffre, puis un échange sur V1.
   - **Aucun appel ne se fie à `permit` ni à EIP-3009** : l'USDC de Hedera ne les a pas, et ces appels renvoient une réponse vide **sans erreur** (VERIFIED par R-ERC).
2. Les liens HashScan de chaque cas (sans `@`), collés dans `docs/spikes/S7.md`.
3. Un contrat qui **se reprogramme** par `scheduleCall` (exemple public `hss-schedule-sc-calls` de `hedera-dev/hedera-code-snippets`).
4. Une identité d'agent dans le registre **ERC-8004** du réseau de test (`0x8004A818BFB912233c491871b3d84c89A494BD9e`).
5. **Les trois registres ERC-8004 sont des proxys modifiables** (leur propriétaire peut remplacer leur code pendant l'événement ; R-ERC § 3.8). **Un appel de lecture à chacun**, et le relevé de leur adresse d'implémentation (la case standard d'ERC-1967), à comparer à celle du 2/12 (VERIFIED à 19 h 54 UTC par CRITIQUE I14, sur Hashio) :

   | Registre | Adresse | Implémentation le 2/12 |
   |---|---|---|
   | identité | `0x8004A818BFB912233c491871b3d84c89A494BD9e` | `0x7274e874ca62410a93bd8bf61c69d8045e399c02` |
   | réputation | `0x8004B663056A597Dffe9eCcC1965A193B7388713` | `0x16e0fa7f7c56b9a767e34b192b51f921be31da34` |
   | validation | `0x8004Cb1BF31DAf7788923b405b754f57acEB4272` | `0xdb31f5d9167f8ebc8b30fbbf814c4d297c2d7f99` |

   On relit ces adresses à chaque point de contrôle. **Si l'une change :** on garde l'identité, et l'on retire la phrase sur la validation.
6. **(P1, nuit 2, N2-A) Le verdict de la machine dans le registre de validation d'ERC-8004** (R-ERC § 3.1, point 3) : l'agent appelle `validationRequest(…)` sur le registre de validation (`0x8004Cb1B…4272`, déjà utilisé sur le réseau de test : 11 demandes et 11 réponses le 2/12, VERIFIED par R-ERC), en nommant `EnclaveRegistry` comme validateur, avec son `agentId`, un lien vers sa preuve sur le fil `machines` et le hash de cette preuve ; puis une fonction d'`EnclaveRegistry` répond `validationResponse(…, 100, …, "tdx-dcap")` **seulement si la clé de l'agent est admise au moment de l'appel**. En route C, le validateur est notre vérificateur, et on le dit.

**Réussi si :**
- chaque cas se voit sur HashScan, dans les deux jetons : le refus marqué comme annulé, l'allocation à 0 refusée par le réseau ;
- (version générique) le `guardian` met en pause, mais ne relance ni ne dépense ;
- une exécution programmée est visible ;
- un `agentId` est obtenu ;
- les trois adresses d'implémentation sont relevées ;
- (P1) une ligne `ValidationResponse` est visible sur HashScan, faite **par un contrat**.

**Sinon :**
- l'allocation seule, donnée à la clé de l'agent : le réseau refuse au-delà (`AMOUNT_EXCEEDS_ALLOWANCE`), mais sans plafond par jour ni liste de destinataires (spec S1 § 4) ;
- ou un coffre « en HBAR », plus simple (moins beau : l'USDC est le dollar du thème).

## Test S6 — Claude Code vers un modèle ouvert (D, [prénom 4], samedi 12 h – 14 h)

**Le but :** décider si Claude Code passe sur l'IA privée (tranche 7), si le test S4 n'a pas suffi.

**Les étapes :**
1. `claude-code-router` ou LiteLLM, publics, vers le fournisseur **directement** (sans notre enclave). Les variables de RedPill sont au test S4, étape 6.
2. Trois tâches sur un dépôt public : lire, modifier, lancer les tests.
3. Puis à travers notre passerelle (elle sert aussi `/v1/messages`, avec les mêmes reçus et les mêmes limites).

**Réussi si :** 2 tâches sur 3 avec de vrais appels d'outils, en moins de 2 min chacune.

**Sinon :** Claude Code garde son modèle et reçoit **seulement la boutique par MCP** ; le compteur montre honnêtement que le code part chez Anthropic.

## Test S0 — L'état du réseau de test de Hedera (JB, mercredi, puis vendredi, dimanche, le 7 et le 10/12 ; 10 min, sans code)

- **Où :** `https://status.hedera.com/api/v2/scheduled-maintenances/upcoming.json` (et la page https://status.hedera.com).
- **Ce qu'on sait le 1/12 au soir (VERIFIED, recherche A3) :**
  - le réseau de test est en **v0.79.3** depuis le 1/12 (mise à jour de 18 h à 18 h 40 UTC) ; le réseau principal est en v0.79.4 ;
  - **la v0.79 n'a pas été annulée** : le réseau de test l'a reçue en novembre (les fenêtres du 4 et du 6/11 sont marquées « *completed* ») ;
  - aucune maintenance n'est annoncée du 2 au 10/12 ; aucun incident sur le réseau de test depuis août 2025 ;
  - **une v0.80 est probable en décembre** : le réseau de préversion est déjà en v0.80.0-rc.4 (ESTIMATED). D'habitude, la fenêtre dure ≈ 40 min, vers 18 h UTC (19 h à Paris) ;
  - aucune remise à zéro du réseau de test n'est annoncée pour 2026 (une source tierce, Fireblocks, dit « aucune prévue » ; Hedera annonce 2 à 4 semaines avant, VERIFIED par la recherche du 1/12).
- **Relu le 2/12 à 19 h 28 UTC (VERIFIED, VERIFS-2 § 6.1) : le relevé du mercredi est fait.**
  - rien d'annoncé sur le réseau de test jusqu'au 10/12 ; aucune maintenance en cours ;
  - la seule entrée nouvelle concerne le **réseau principal** : le nœud 26, le 16/12 de 8 h à 14 h UTC, après la finale ;
  - le mirror node du réseau de test est en v0.167.1 ; tout le réseau de test est « *operational* ».
- **Quand relire :** vendredi, dimanche, puis le 7 et le 10/12 (avant le 2e tour et avant la cérémonie).
- **À noter :** toute mise à jour prévue entre le 3 et le 10/12 (le site doit vivre jusqu'à la cérémonie). S'il y en a une, prévoir une vérification de la démo juste après.

---

## La décision de minuit (à écrire dans `docs/spikes.md`)

| Question | Choix possibles | Décidé par |
|---|---|---|
| Qui vérifie la machine ? | A contrat Hedera · B ZK · C hors chaîne + HCS | test S2 (**tranché à 22 h**) |
| Comment paie l'agent de code ? | paquet de crédit acheté en x402 · x402 à chaque appel (agent sans crédit) | test S5 |
| Qui facilite x402 ? | Blocky402 · x402.org · Launa · notre facilitateur | test S5 |
| Le partage est-il atomique ? | un transfert à 3 · deux transactions | tests S1 et S5 |
| Un nouveau portefeuille paie-t-il après sa 1re transaction ? | oui (`init` le complète) · complétion à la main | test S1 |
| Quel fournisseur de modèle, quel modèle ? | RedPill (DeepSeek V4.1 Flash par défaut, GLM-5.3 en option) · NEAR AI · autre | test S4 |
| La preuve du GPU se vérifie-t-elle ? | oui (`@phala/aci-verifier`) · « *GPU link: not verified* » | test S4 |
| Outils natifs ou émulés ? | natifs · texte | test S4 |
| Claude Code sur l'IA privée ? | oui dès jeudi · test S6 samedi · seulement la boutique par MCP | test S4 |
| Taille de VM de la compétence vidéo | `tdx.small` · `tdx.medium` | test S3 |
| L'ouvrier sans réseau est-il réel ? | `network_mode: none` · espace de noms vide · promesse réduite | test S3 |
| Quelle image système ? | **dstack 0.6.6 pour tous** (`--image dstack-0.6.6`) · tout le monde en 0.6.7, mesures relevées | test S3 |
| Les journaux restent-ils dans la machine ? | `public_logs: false` mesuré dans l'empreinte · à corriger | test S3 |
| Le relais JSON-RPC de secours répond-il ? | Validation Cloud · QuickNode · thirdweb | test S1 |
| **Les mods se chargent-ils sur les 6 machines ?** | oui · non sur certaines (lesquelles) | test S8 |
| **Le volet : à droite (terminal), ou à gauche (application de bureau) ?** | à droite dans le terminal (par défaut) · à gauche dans l'onglet Code de l'application de bureau · la page web à gauche de l'écran | test S8 ; décidé par JB et Florent |
| **La confirmation s'affiche-t-elle pour un appel du mod ?** | élicitation avec un champ · `$.ui.ask` | test S8 |
| **OpenCode : quelle version pour la démo, quel format ?** | 1.19.6 (ancien format) · 2.x (`providers`, `mcp.servers`) ; la fenêtre avec un champ s'affiche-t-elle ? | tests S4 et S8 |
| **L'âge et l'écart maximaux des oracles** | par exemple 3 h et 3 % (Smart DCA+), 5 % (Sentinelle) | test S9 |
| **L'écart du jour entre V1 et V2** | le geste des ≈ 7 % se garde · se retire | test S9 |
| **Le format des liens HashScan** | l'identifiant avec des tirets · l'horodatage | test S8 |

**Plus tard :** le test S7 (le coffre à deux jetons, ou générique) se lit **samedi à 8 h 30** : coffre complet, allocation seule, ou coffre en HBAR ; et les adresses d'implémentation des registres ERC-8004.
