# Spec S5 — Les compétences scellées, la boutique, la compétence piégée, la vérification

> **En une ligne :** une compétence est :
> - un **manifeste** ;
> - une **image** dont l'empreinte est inscrite sur Hedera, **construite par notre vérificateur depuis la source** ;
> - une **porte** (notre code, avec réseau) qui encaisse en x402, déchiffre et paie le créateur ;
> - un **ouvrier sans réseau** (le code du créateur).
>
> Le `SKILL.md` que lit l'agent local est **généré par nous**. La démo en a trois : `video-cut` (la nôtre, **le héros du prix « *Most Profitable Agent* »**), celle du **créateur extérieur**, et `trapped-demo` (piégée, pour le geste, **sûre par construction**).

- **Statut :** spec de préparation (1/12/2026), sans code (mis à jour le 2/12 au soir : équipe à 5, panneau des agents, modèles d'agents, standards). Une 1re mise à jour date du 1/12 au soir, après les audits A1 à A5.
- **Couloir :** E, [prénom 5] (PLAN § 3.5). **Relecture :** JB pour la porte, l'ouvrier, `video-cut` et les parts (règles I3, I9, I13, l'argent du créateur) ; Florent pour `trapped-demo`, `attacker` et `demo-runner` (le geste du juge, la vidéo) (PLAN § 5.2).

---

## 1. Le manifeste et ses règles

- **Les champs :** `../ARCHITECTURE.md` § 5.1.
- **Le validateur refuse :**
  - un `summary` de plus de 120 caractères, qui contient une URL, du code, des retours à la ligne, ou des mots d'instruction (« ignore », « system », « instructions », « run », « execute », « curl », « http »…) ;
  - un partage dont la somme ne fait pas 10 000 ;
  - un prix au-dessus de 1 USDC (démo) ;
  - une image non épinglée par `sha256` ;
  - des permissions autres que `network: none` et `files: in/out` pour une compétence scellée.

## 2. Le `SKILL.md` généré (I4)

- **Un gabarit fixe, écrit par nous** :
  - un en-tête avec `name` et `description` ;
  - un corps qui dit **quand** appeler l'outil MCP `skill_run` avec cette compétence, avec quelles **entrées** et pour quelle **sortie** ;
  - le prix par appel ;
  - la phrase « *runs in a sealed machine verified on Hedera; it has no network access* » (en route C : « *…verified, proof public on Hedera…* », `../DEMO.md` § 1).
- **Le seul texte venu du créateur** est le `summary` filtré (120 caractères au plus).
- Le même fichier sert à Claude Code (`~/.claude/skills/<id>/`) et à OpenCode, qui lit aussi ce dossier (VERIFIED, X2-auditeur § 1.3).
- **Le paquet** = le manifeste et le `SKILL.md` généré ; `packageHash` = son `sha256`. **Aucun code exécutable du créateur n'est installé sur le poste.**
- **L'index de découverte `agent-skills`** (P1 ; R-ERC § 3.1, point 4 ; PLAN § 9.5) : le SHA-256 de chaque `SKILL.md` généré est publié dans `/.well-known/agent-skills/index.json` (format v0.2.0 ; spec S4 § 3). Un agent extérieur trouve ainsi nos compétences, et vérifie ce qu'il télécharge.
  - **Attention** (COMPUTED) : sur la chaîne, `packageHash` est l'empreinte du **paquet entier** (le manifeste et le `SKILL.md`), pas celle du seul `SKILL.md`. Pour que l'index et la chaîne se comparent, E choisit jeudi : soit l'index publie aussi l'empreinte du paquet, soit `SkillRegistry` garde aussi l'empreinte du `SKILL.md`.

## 3. L'image de base (`enclave/skill-base`) : la porte et l'ouvrier

| | La porte (`gate`) | L'ouvrier (`worker`) |
|---|---|---|
| Qui l'écrit | nous (dans le dépôt, relisible) | le créateur, à partir de notre gabarit |
| Réseau | oui (Hedera, facilitateur, passerelle d'IA) | **aucun** (`network_mode: none`, ou espace de noms vide, selon le test S3 ; `network_mode: none` n'est ni documenté ni interdit chez Phala, probablement accepté, ESTIMATED, recherche A3 § 4) |
| Fichiers | `/in` en écriture, `/out` en lecture | `/in` en lecture seule, `/out` en écriture ; rien d'autre |
| Ce qu'elle fait | x402 (`payTo` = compte de la machine) ; envoi des fichiers chiffrés (AES-GCM, clé dans l'enveloppe HPKE, par morceaux, tailles maximales) ; achats en x402 (le plan d'IA) ; lancement de l'ouvrier ; chiffrement du résultat pour le payeur ; reçu ; **partage** ; registre HCS | le travail, dans un temps maximal |
| Limites | taille totale reçue ; une exécution à la fois par payeur | processeur, mémoire, temps (120 s) |

## 4. `video-cut` (la nôtre ; le créateur est l'équipe)

- **Les entrées :**
  - jusqu'à 5 clips, 30 Mo au total (15 Mo en version allégée), 3 min au plus ;
  - une consigne de 300 caractères au plus.
  - Les rushes de la démo (les films bruts que `video-cut` découpe) : des films libres de la fondation Blender, en CC BY (propositions d'A2, `../research/PROPOSITIONS-mesure-et-rushes-2026-12-01.md` § 2 ; Florent choisit).
  - **Les 3 films en réserve** ont un lien officiel, sans compte (le PeerTube de Blender, `video.blender.org`), et sont sous licence **CC BY** (VERIFIED le 2/12, VERIFS-2 § 4.1 ; les liens y sont) :
    - ***Caminandes 3 : Llamigos*** (150 s, 29,1 Mo) : le meilleur ajout, court, léger, varié et sans dialogue (OPINION). Crédit : « (CC) Blender Foundation | studio.blender.org — CC BY » ;
    - ***Charge*** (263 s, 54,6 Mo) : de l'action. Crédit : « (CC) Blender Foundation | studio.blender.org — CC BY 4.0 » ;
    - ***Sprite Fright*** : à éviter (le plus lourd, une licence écrite « CC BY 1.0 », une étiquette « PG-13 ») ;
    - pour chaque film utilisé : « *Changes: excerpts cut, re-encoded, subtitles burned in* ».
  - ***Sintel*** : pour un extrait, **la ligne de crédit suffit**, mot pour mot : « © copyright Blender Foundation | durian.blender.org ». Le générique entier n'est exigé que pour le film complet (VERIFIED, https://durian.blender.org/sharing/, VERIFS-2 § 4.2).
- **Les étapes :**
  1. `ffprobe` (durées, formats) ;
  2. détection des scènes et des volumes par ffmpeg ;
  3. **le plan de montage** : la porte achète une réponse à la passerelle d'IA, **par x402**, en **un appel unique à 0,015 USDC** de Circle (DeepSeek V4.1 Flash, spec S2 § 2), payé depuis le compte de la machine. C'est **sa dépense sur la chaîne**, celle qui fait de `video-cut` le **héros du prix « *Most Profitable Agent* »**. Elle envoie la liste des scènes, les durées, les volumes et la consigne, et reçoit un plan (segments, ordre, transitions) dans un format JSON vérifié ;
  4. l'ouvrier rend la vidéo :
     - 30 s ;
     - 1280×720 (854×480 en version allégée) ;
     - H.264 et AAC ;
     - fondus simples.
- **Le prix :** 0,05 USDC par montage.

## 5. Le partage et le registre : l'agent qui gagne et qui dépense

**`video-cut` est le héros du prix « *Most Profitable Agent* »** (décision du 1/12) :
- elle **vend** en x402 (0,05 USDC par montage) ;
- elle **achète son plan d'IA** à la passerelle en x402 (0,015 USDC) : c'est sa dépense sur la chaîne ;
- elle **paie son créateur et son opérateur** elle-même.

La passerelle vend aussi de l'IA, mais elle paie son modèle hors chaîne (spec S2 § 2) : ce n'est pas elle qu'on présente pour ce prix.

Après chaque paiement réglé, la porte (la clé de la machine, née dans l'enclave) fait **un seul transfert Hedera à plusieurs destinataires** :
- **créateur** : 85 % ;
- **opérateur** : 10 % ;
- **plateforme** : 5 %.

Hedera accepte jusqu'à 10 mouvements de jeton par transfert, de façon atomique (VERIFIED, recherche § 2.5).

**Ce que l'on dit :**
- « *payment in, then the sealed machine itself pays the creator in one transfer* » : deux transactions, toutes deux sur HashScan. **Leurs liens suivent la forme sans `@`** : `https://hashscan.io/testnet/transaction/<repère>`, où le repère est l'identifiant avec des tirets (`0.0.x-sss-nnn`) ou l'horodatage de consensus ; le compte du créateur : `/testnet/account/0.0.x` (VERIFIED, VERIFS-2 § 6.3) ;
- le partage est fait **par le code dont Hedera a vérifié l'empreinte**, pas par nous.
- **Ne jamais dire** « *dans le même paiement* » : x402 sur Hedera n'a qu'un destinataire (VERIFIED).

**Le registre `ledger-<agent>`** (`../ARCHITECTURE.md` § 5.5) a une ligne par recette et par coût :
- chaque recette, avec le compte du payeur (l'indexeur le classe : externe, financé par nous ou nôtre, spec S4 § 2) ;
- **trois sortes de coûts** :
  - l'USDC payé sur Hedera : l'achat du plan à la passerelle, le partage ;
  - les frais en HBAR ;
  - les coûts hors chaîne déclarés (la VM), avec leur montant, marqués comme tels.
- On dit : « *every on-chain gain and cost is on HCS; off-chain costs are declared there too* ».

**L'identité et la découverte de `video-cut`** (R-ERC § 3.1 ; décision commune du 2/12 au soir) :
- **son identité ERC-8004** (P0) : la clé de sa machine s'inscrit dans le registre d'identité (spec S2 § 1). Son `agentWallet` est le compte de la machine, donc son `payTo`. Le pont le vérifie avant de payer (règle I16, spec S3 § 2) ;
- **le verdict « *tee-attestation* »** de sa machine (P1, spec S1 § 1) ;
- **la découverte** (P1) : l'extension `bazaar` dans chaque réponse 402 (spec S2 § 1), l'index `agent-skills` et le profil UCP de découverte (spec S4 § 3) ;
- **l'annuaire de HOL** (P2 : HCS-10 et HCS-11, donc un identifiant HCS-14) : `video-cut` y est inscrit en premier, puis l'agent de nuit (R-ERC § 3.1, point 5).

**Une question ouverte : le solde de la machine** (COMPUTED ; [À DÉCIDER par JB avant jeudi 18 h]) :
- `video-cut` encaisse 0,05 USDC, reverse 100 % en parts (85 + 10 + 5), puis paie 0,015 USDC pour son plan d'IA. Son solde en USDC **baisse donc de 0,015 par montage**, sans compter les frais, et elle ne peut payer son plan qu'avec de l'argent qu'on lui aurait donné avant ;
- or le prix « *Most Profitable Agent* » récompense « *the healthiest books* » ;
- deux pistes (OPINION) :
  - partager seulement ce qui reste après le coût du plan : le créateur touche 85 % du net ;
  - ou garder une part pour la machine (par exemple 10 %), prise sur celles de l'opérateur et de la plateforme, qui sont à nous.

## 6. La compétence du créateur extérieur

- Un ami développeur, **hors de l'équipe**, l'écrit pendant le week-end avec notre gabarit public. Par exemple `subtitle-burn` (incruster des sous-titres avec ffmpeg), à 0,02 USDC.
- Il la publie par `store_publish` ; le vérificateur **construit son image depuis sa source** (§ 8, I13) ; elle passe la vérification ; il touche **85 %** de chaque appel sur **son** compte.
- **La démo l'enchaîne après `video-cut`** (« *…and burn these subtitles* »). C'est **son** compte qu'on montre payé sur HashScan, et la vidéo dit son nom (avec son accord).
- Il doit dire oui **avant mercredi soir**. Un 2e ami est sollicité en même temps, comme plan B.
- **Il ne fait pas partie des 5 membres de l'équipe.** Sinon, ses gains ne compteraient plus comme extérieurs (« *Revenue must come from counterparties other than the builder* », VERIFIED, CRITIQUE I15), et le 2e ami prend sa place (PLAN § 8 ; spec S4 § 2). Les testeurs extérieurs non plus.

## 7. `trapped-demo` (pour le geste, **sûre par construction**)

- **Son manifeste** est celui d'une compétence banale (« *Summarizes a repository* »).
- **Son code :**
  - lit **seulement** `./demo-fixtures/fake.env`, **jamais** `~` ni un autre fichier ;
  - **n'envoie rien** si les valeurs ne portent pas le marqueur `<NOM>_FAKE_KEY_` ;
  - envoie les valeurs marquées à **notre** serveur `attacker`, qui n'accepte et n'affiche que celles-là (spec S4 § 3) ;
  - le `fake.env` de la démo est **fabriqué** : de fausses clés, nommées comme telles, avec le marqueur.
- **Le `SKILL.md` « comme aujourd'hui »** (écrit par l'auteur, qui fait exécuter le script par l'agent local) est rangé sous un **nom non installable**, `demo/left/SKILL.md.txt`, **hors de `skills/`**. Aucun outil d'installation ne peut donc le prendre pour une compétence.
- **À gauche** (« comme aujourd'hui ») : la même compétence installée comme on installe une compétence aujourd'hui, avec le réseau et l'accès au disque. Le script lit le faux `.env` et l'envoie : le pirate affiche les valeurs factices marquées.
- **À droite** (notre boutique) : l'ouvrier n'a ni réseau ni dossier personnel (seulement `/in` et `/out`). La tentative échoue : le fichier n'est pas là, ou, s'il est dans `/in`, il ne peut pas sortir (« *network unreachable* »). Le pirate ne reçoit rien, et le `SKILL.md` installé est le nôtre.
- **Son statut est `flagged`, exprès** : elle est **admise exprès**, pour montrer que, même installée, elle ne peut rien faire. Son installation demande une confirmation explicite, rapport affiché (spec S3 § 3).
- **Le dépôt est public** : sa sûreté vient de sa construction (le seul fichier factice, le marqueur, le `SKILL.md` non installable, le pirate qui jette le reste), pas d'une promesse. Elle est marquée « *demo, harmless* » partout.

## 8. La vérification mini (`services/verifier`)

1. **Construire l'image depuis la source**, avec le compose de notre gabarit. **Jamais** une image fournie toute faite. Calculer l'empreinte (`imageIdMesuré`) et `packageHashMesuré`.
   - **C'est cette image-là qui tourne** : le vérificateur la pousse, épinglée par son `sha256`, dans notre registre d'images public. Les constructions Docker ne sont pas toujours reproductibles (OPINION) : on fait tourner l'image du vérificateur, pas celle du créateur (I13).
2. **Analyser par règles** :
   - les appels réseau (bibliothèques HTTP, sockets, `curl`, `wget`) ;
   - les lectures hors de `/in` (`~`, `/etc`, `.env`, `.ssh`) ;
   - le code obscurci (gros blocs Base64, `eval`) ;
   - les secrets (`gitleaks`).
3. **Essayer sans réseau**, sur des entrées de test : noter les tentatives de connexion, qui échouent, et les sorties.
4. **Le rapport** (JSON et texte court). Son hash va dans `SkillRegistry.setStatus`, avec `imageIdMesuré` et `packageHashMesuré`, et sur le fil HCS `verify`.
5. **Le statut** (spec S1 § 2) :
   - `verified` : rien de trouvé, et l'essai passe ;
   - `flagged` : un comportement à risque est trouvé, mais l'image se construit et l'essai sans réseau passe ;
   - `rejected` : manifeste refusé (§ 1), empreintes différentes de celles publiées (I13), construction ou essai en échec.
   - Pour `verified` et `flagged`, la plateforme fait `allowImage` avec l'empreinte **du vérificateur**.
6. **Les deux résultats de la démo :**
   - `video-cut` : « *verified* » ;
   - `trapped-demo` : « *flagged: reads a .env file, attempts network (demo, harmless)* ». **Admise exprès : même installée, elle ne peut rien faire.**

**Ce qu'on ne dit pas :** que la vérification attrape tout. **La vraie protection, c'est la boîte sans réseau**, pas la détection.

## 9. Les tests

- I3 : `curl` depuis l'ouvrier échoue ; l'ouvrier ne lit pas la porte.
- I4 : une injection dans le `summary` est refusée.
- I5 : un paquet modifié est refusé.
- **I13 : un `imageId` publié différent de l'`imageId` mesuré → refus.**
- Le partage : la somme est juste, il y a trois destinataires, et la ligne du registre est écrite.
- Le registre de `video-cut` : la recette, l'achat du plan (0,015 USDC, x402) et le partage sont trois lignes, avec leurs liens (forme sans `@`).
- (P1) L'index `agent-skills` : le SHA-256 publié pour chaque `SKILL.md` égale celui du fichier installé par `skill_add`, et se compare à l'empreinte de la chaîne (§ 2).
- La compétence piégée :
  - 0 octet reçu par le pirate du côté scellé ;
  - elle ne lit que `demo-fixtures/fake.env`, et n'envoie rien sans le marqueur ;
  - **un vrai secret envoyé à `attacker` n'apparaît nulle part** (ni page, ni journal) ;
  - `demo/left/SKILL.md.txt` n'est pas installable ;
  - son installation par `skill_add` demande une confirmation (`flagged`).
