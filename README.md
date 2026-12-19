# Dialog

*Français · [English](README.en.md)*

Application web locale qui vous aide pendant un appel vidéo (Google Meet dans Chrome, sur Mac). Elle écoute la conversation, comprend ce que dit votre interlocuteur et affiche en temps réel les arguments, chiffres et réponses que vous pouvez avancer.

Usages visés : entretiens, négociations, rendez-vous commerciaux, réunions de conformité (RGPD…), médiations, due diligence. Pas de traduction : uniquement des arguments et des informations.

**Priorité absolue : la vitesse.** Deux chemins complémentaires :

| | Quoi | Objectif | Comment |
|---|---|---|---|
| ⚡ **Fiche** | Réponse préparée avant l'appel | < 300 ms après la fin de la phrase | Recherche 100 % locale, en mémoire, à chaque mot reçu (aucun appel réseau) |
| ✦ **IA** | Suggestion de Claude, écrite en direct | 1er mot < 1,5 s | Claude Haiku 5.5, cache du dossier réchauffé, requête lancée avant même la fin confirmée de la phrase |

```
 Chrome (cette page)                       Serveur local Node.js (127.0.0.1:3000)                 Services
 ───────────────────                       ─────────────────────────────────────                 ────────
 Micro ──────► « Moi » ─┐  PCM 16 kHz,     ┌─► Transcription « Moi » ──────────────┐   WebSocket   Deepgram Flux
 Onglet Meet ► « Eux » ─┴─ trames 80 ms ──►│   Transcription « Eux » ──┬───────────┼─────────────► (ou Whisper local)
   (AudioWorklet)          1 WebSocket     │                           │           │
                                           │   chaque mot ─► Fiches (mots-clés + sens, local, ~20 ms)
                                           │   fin de tour ─► Claude Haiku (prompt en cache) ───────► API Anthropic
 Cartes ◄──────────── fiches + jetons IA ◄─┘   transcription 2-3 min + résumé glissant       HTTPS keep-alive + SSE
```

---

## Démarrage rapide

- **Prérequis :** un Mac avec Google Chrome et Node.js 20.12 ou plus récent (installateur gratuit sur [nodejs.org](https://nodejs.org)).
- **Installer :** sur [github.com/Gillesoponopono/dialog-app](https://github.com/Gillesoponopono/dialog-app), cliquez sur **Code › Download ZIP**, puis ouvrez le fichier téléchargé pour le dézipper (ou clonez le dépôt : `git clone https://github.com/Gillesoponopono/dialog-app.git`). Ouvrez le Terminal, allez dans le dossier (`cd ~/Downloads/dialog-app-main`, ou là où il se trouve), puis lancez `npm install`.
- **Ajouter vos clés :** lancez `cp .env.example .env`, ouvrez `.env` et collez votre propre clé Deepgram (200 $ de crédit gratuit sur [console.deepgram.com](https://console.deepgram.com)) et votre clé Anthropic ([platform.claude.com](https://platform.claude.com)). Vous pouvez sauter cette étape et essayer quand même la démo en **Test mode**.
- **Lancer :** lancez `npm run dev`. Dialog s'ouvre dans Chrome sur http://localhost:3000.
- **Pendant un appel :** rejoignez votre Google Meet dans Chrome, puis dans Dialog choisissez un **Topic** et votre **Role** et cliquez sur **Start call**. Choisissez l'onglet Meet et cochez **« Partager aussi l'audio de l'onglet »**. Les détails sont plus bas.
- **Mettre à jour :** quand Dialog affiche « New version available », arrêtez-le (<kbd>Ctrl</kbd>+<kbd>C</kbd> dans le Terminal), lancez `npm run update`, puis `npm start`. Vos sujets, documents, clés et réglages sont gardés.

---

## 1. Installation

Prérequis : macOS, **Google Chrome**, **Node.js 20.12 ou plus récent** (de préférence la version Apple Silicon, voir [Dépannage](#9-dépannage)).

```bash
npm install
```

```bash
cp .env.example .env
```

Puis ouvrez `.env` et collez vos deux clés (voir ci-dessous). Le fichier `.env` reste sur votre machine, n'est lu que par le serveur local et n'est jamais envoyé au navigateur.

Lancement :

```bash
npm run dev
```

Chrome s'ouvre sur `http://localhost:3000`.

### Mettre à jour

Au démarrage, Dialog regarde si une nouvelle version est en ligne et l'annonce à gauche de l'image (« New version available », avec les nouveautés), ainsi que dans le Terminal. Pour l'installer, arrêtez Dialog (<kbd>Ctrl</kbd>+<kbd>C</kbd>), puis :

```bash
npm run update
```

```bash
npm start
```

`npm run update` marche avec une copie téléchargée en ZIP comme avec un clone git. Il remplace les fichiers de Dialog et efface ceux qui n'existent plus, sans toucher à vos données : `.env`, `themes/`, `sessions/`, `models/`, `prep/.cache/`. Les fichiers du thème de démo (`prep/`) que vous avez modifiés sont gardés tels quels. Si les dépendances ont changé, il lance `npm install`.

> Sans aucune clé, l'application démarre quand même : le **mode test** rejoue la démo avec un moteur de transcription simulé, et les fiches fonctionnent. Il faut la clé Anthropic pour les suggestions IA et la clé Deepgram (ou Whisper local) pour un vrai appel.

### Créer la clé Deepgram (transcription)

1. Créez un compte sur [console.deepgram.com](https://console.deepgram.com) (200 $ de crédit offert, sans carte bancaire à ce jour).
2. Menu **API Keys** → **Create a New API Key** → rôle *Member* suffit.
3. Copiez la clé dans `.env` : `DEEPGRAM_API_KEY=...`

### Créer la clé Anthropic (suggestions IA)

1. Connectez-vous sur [platform.claude.com](https://platform.claude.com) et ajoutez un moyen de paiement (**Billing**).
2. **API keys** → **Create key**.
3. Copiez la clé dans `.env` : `ANTHROPIC_API_KEY=...`

---

## 2. Préparer un appel

### Thèmes de travail : un sujet, ses dossiers, connectés une seule fois

Un **thème** est un sujet de conversation qui revient : « Entretien » (avec le dossier Dropbox des CV), « RGPD » (avec le dossier Drive du registre)… Vous le connectez une fois, puis vous le choisissez avant chaque appel : Dialog charge alors ses documents, ses notes internes, votre rôle, ses fiches et ses noms propres.

1. Cliquez sur le bouton **Topic**, en haut à gauche de l'image de Meet (ou touche `T`). La liste des sujets (« topics ») s'affiche, le plus récemment utilisé en premier.
2. **+ New topic** : donnez un nom (« Entretien »), puis **+ Add**, comme dans l'app Claude :
   - **Add files** ou **Add a folder** ouvre la fenêtre du Finder : choisissez un ou plusieurs fichiers ou dossiers, sur votre Mac ou dans Dropbox ou Google Drive (barre latérale du Finder, si leur app est installée) ;
   - **Paste a shared link** : un lien Dropbox ou Google Drive, sans leur app.

   Ajoutez si vous voulez des **notes internes** (votre société, l'interlocuteur, l'objectif, les points clés, vos marges de manœuvre : elles s'affichent à gauche pendant l'appel et Claude les lit ; jusqu'à 100 000 mots) et des noms propres à bien reconnaître. **Enregistrer et choisir** lit les documents et choisit le thème.
3. Le lendemain, pour une nouvelle conversation « Entretien », cliquez simplement sur **Entretien** dans la liste : rien à reconnecter. La dernière copie des documents s'ouvre aussitôt, et les dossiers sont retéléchargés en arrière-plan ; s'ils ont changé, le thème se met à jour tout seul (après l'appel s'il y en a un en cours). Le bouton ⟳ force le retéléchargement.

- Le sujet choisi est affiché sur le bouton **Topic** et dans la fenêtre « Before you start » (bouton **Change**). Dialog rouvre le dernier sujet choisi au démarrage.
- Pendant un appel, le sujet ne peut pas changer : arrêtez l'appel d'abord.
- **Votre rôle** : bouton **Role**, sous le bouton **Topic** (ou touche `R`). Choisissez qui vous êtes dans l'appel : **Recruiter**, **Candidate**, **Founder (fundraising)**, **Investor (VC)**, **Sales**, **Buyer**, ou **Other** (décrit en une phrase). Ajoutez si besoin des précisions (« je recrute un développeur senior pour l'équipe paiement », « je lève 3 M€ en seed »). Claude adapte alors les réponses à dire et les questions à poser : un recruteur reçoit des questions pour évaluer le candidat, un fondateur des réponses chiffrées et des questions sur le fonds, etc. Le rôle est retenu pour chaque thème (`themes/.roles.json`) et rappelé dans la fenêtre « Avant de commencer ». Il se change hors appel. « Non précisé » : Claude déduit le rôle des notes internes du thème.
- Un dossier est relu chaque fois que vous choisissez le thème : un document ajouté dans le dossier Dropbox ou Drive est pris en compte à l'appel suivant (le bouton **⟳** le relit tout de suite).
- **Enregistrer ou choisir un sujet ne fait pas attendre** : la fenêtre se ferme tout de suite et les documents sont lus en arrière-plan (plusieurs à la fois). Le bouton **Topic** affiche « Loading… » jusque-là, puis un message donne le résultat (documents, jetons, avertissements). La première fois, un gros dossier Drive peut prendre quelques minutes : Google Drive télécharge les fichiers « en ligne seulement », et le texte de chaque PDF est extrait une fois puis gardé (`prep/.cache/textes`) ; les fois suivantes prennent quelques secondes.
- **Avertissements** (à gauche de l'image) : les deux premiers sont affichés, les autres repliés sous « N more warnings ».
- **Les longs documents deviennent des éléments clés.** Un document de plus de ~8 000 jetons (long PDF, cahier des charges, comptes annuels…) est lu une fois par Claude, qui en extrait les éléments clés : chiffres, dates, parties, engagements, clauses, risques. Pendant l'appel, Claude reçoit ces éléments clés à la place du texte complet, plus, à chaque question, les 2 ou 3 passages du texte complet les plus proches de ce qui vient d'être dit (recherche locale, quelques millisecondes) : un détail absent des éléments clés peut donc quand même remonter. Le bouton **Topic** affiche « Summarizing 3/15 » la première fois. Les éléments clés sont gardés dans `prep/.cache/syntheses/` et refaits seulement si le document change. Dans « Internal notes », ces documents portent l'étiquette **key points** ; en ouvrir un montre ses éléments clés au-dessus du texte complet. Mesuré sur un vrai sujet : 19 documents, ~437 000 jetons envoyés à chaque question avant, ~50 000 à 60 000 après (11 longs documents résumés, environ 0,06 $ une seule fois avec Haiku).
- **Les notes internes longues aussi.** Claude reçoit toujours en entier les 20 000 premiers caractères de vos notes (environ 3 500 mots) : mettez-y l'essentiel. Au-delà, le texte complet devient en plus un document « Internal notes », avec ses éléments clés et ses passages. Ses éléments clés sont refaits chaque fois que vous modifiez ces notes (environ 0,03 $ pour 100 000 mots, estimation).
- **Edit** change le nom, les documents (✕ retire un document du thème sans rien effacer), les notes internes ou les noms propres. **🗑** supprime le thème : il part dans `themes/.corbeille/` (récupérable) et les dossiers Dropbox ou Drive ne sont pas touchés.
- Chaque thème est rangé dans `themes/<nom>/` (ignoré par git) : `theme.json` (nom et liens), `contexte.md` (notes internes), `termes.txt`, et, si vous les ajoutez, `arguments.yaml` (fiches) et `dossier/` (documents déposés à la main). Les commandes ci-dessous prennent `-- --theme <nom>` pour travailler sur un thème : `npm run dossier -- --theme entretien`, `npm run prep -- --theme entretien` (brouillon de fiches pour ce thème).
- **Fiches instantanées d'un sujet** : bouton **Cards** du sujet, puis **Generate cards**. Claude Opus 5.5 lit les documents et le contexte du thème et rédige 10 à 15 fiches (objection ou question probable, réponse à dire, faits sourcés) : 1 à 3 minutes, de 0,10 $ (petit dossier : 13 fiches en 45 s mesurées) à quelques dizaines de centimes pour un gros dossier ; l'estimation s'affiche avant de lancer. La génération tourne en arrière-plan ; vous pouvez continuer à utiliser Dialog. **Relisez les fiches** dans ce même panneau et retirez celles qui sont fausses ou inutiles. **Régénérer** remplace les fiches (l'ancien fichier est gardé en `arguments.<date>.bak.yaml`). Sans fiches, un thème fonctionne avec les suggestions IA seules (environ 1 s au lieu de < 300 ms).

### Le thème de démonstration (`prep/`)

Le dossier `prep/` est le thème « Démo Solvéo » (exemple fictif complet : négociation d'un contrat SaaS « Solvéo » avec la foncière « Hexalis »), qui va avec l'enregistrement du mode test. Il se modifie directement dans ses fichiers :

| Fichier | Rôle |
|---|---|
| `prep/dossier/` | Vos documents, sous-dossiers compris : **PDF, Word, Excel, PowerPoint**, texte (`.md`, `.txt`, `.csv`). Convertis en texte automatiquement et mis dans le prompt de Claude. |
| `prep/liens.txt` | Dossiers à récupérer automatiquement : liens **Dropbox** ou **Google Drive**, ou dossier de votre Mac (voir plus bas). |
| `prep/contexte.md` | Qui vous êtes, qui est en face, l'objectif, vos marges de manœuvre (facultatif mais très utile). |
| `prep/termes.txt` | Noms propres et sigles à bien reconnaître (envoyés à Deepgram). |
| `prep/arguments.yaml` | La banque de fiches (le chemin rapide). |

**Étapes :**

1. Pour le thème de démo, remplacez le contenu de `prep/dossier/` par vos documents (ou indiquez-les dans `prep/liens.txt`), et adaptez `prep/contexte.md` et `prep/termes.txt`. Vérifiez ce que Claude lira :
   ```bash
   npm run dossier
   ```
   La commande liste chaque document avec sa taille en jetons et signale les fichiers ignorés (format non pris en charge, PDF scanné sans texte, fichier protégé par mot de passe). `npm run dossier -- --texte` montre aussi le début du texte extrait.
2. Générez un brouillon de fiches avec un modèle puissant (Claude Opus 5.5, 1 à 3 minutes, ~0,30 $) :
   ```bash
   npm run prep
   ```
   Si `prep/arguments.yaml` existe déjà, le brouillon est écrit dans `prep/arguments.draft.yaml` (ajoutez `-- --force` pour écraser).
3. **Relisez et corrigez chaque fiche à la main** : réponses, chiffres, sources. Format :
   ```yaml
   - id: prix-trop-eleve
     declencheurs:              # formulations types de l'objection (phrases parlées + mots-clés)
       - "c'est trop cher"
       - "hors budget"
     reponse: "Ce que je dis, en 1 à 3 phrases."
     faits:
       - texte: "Retour sur investissement en 4 mois"
         source: 02-etude-roi-pilote.md
     source: 02-etude-roi-pilote.md
   ```
4. Calculez les embeddings une fois pour toutes, et vérifiez la recherche :
   ```bash
   npm run embed
   ```
   Pour tester une phrase précise : `npm run embed -- "votre tarif dépasse notre budget"`. (Le serveur recalcule aussi les embeddings tout seul si la banque a changé.)

### Formats lus

| Format | Ce qui est extrait |
|---|---|
| PDF | Le texte (un PDF scanné, sans texte sélectionnable, est signalé et ignoré) |
| Word `.docx` | Paragraphes, listes à puces, tableaux (cellules séparées par « \| »), notes de bas de page. Les révisions supprimées sont ignorées. |
| Excel `.xlsx` | Une section par feuille, une ligne par rangée, valeurs telles qu'affichées : dates (09/12/2026), pourcentages (21 %), résultats des formules. Feuilles masquées signalées. |
| PowerPoint `.pptx` | Une section par diapositive, tableaux compris, avec les notes de l'orateur |
| Anciens `.doc`, `.rtf`, `.odt` | Convertis par l'outil `textutil` de macOS |
| Texte `.md`, `.txt`, `.csv` | Tel quel |
| Google Docs, Sheets, Slides (`.gdoc`, `.gsheet`, `.gslides` d'un dossier Google Drive synchronisé) | Lus dans une copie Word / Excel / PowerPoint que Dialog télécharge chez Google (voir plus bas) |

Non pris en charge (signalés au démarrage) : anciens `.xls` / `.ppt` (réenregistrez-les en `.xlsx` / `.pptx`), fichiers Pages, Numbers et Keynote (Fichier > Exporter en Word, Excel, PowerPoint ou PDF), fichiers protégés par mot de passe, images. Les conversions sont mises en cache (`prep/.cache/textes`) et refaites seulement si le fichier change.

### Récupérer un dossier depuis Dropbox ou Google Drive

Le plus simple : **+ Add** dans le formulaire du sujet (ci-dessus). Pour le thème de démo, ajoutez une ligne par dossier dans `prep/liens.txt`. Quand un thème est choisi, ses documents sont retéléchargés (en arrière-plan s'il en existe déjà une copie) : vous travaillez dans Dropbox ou Drive, Dialog prend la dernière version. `npm run prep` et `npm run dossier` retéléchargent toujours. Sans réseau, la dernière copie téléchargée sert (un avertissement l'indique).

```
# Lien partagé (dossier ou fichier ; Google Docs, Sheets et Slides compris)
https://www.dropbox.com/scl/fo/xxxxxxxx/yyyyyyyy?rlkey=zzzz&dl=0
https://drive.google.com/drive/folders/xxxxxxxxxxxxxxxx

# Dossier de votre Mac synchronisé par l'app Dropbox ou Google Drive (lu sur place)
~/Library/CloudStorage/Dropbox/Clients/Hexalis
```

- **Lien partagé** : le dossier doit être partagé en « Toute personne disposant du lien » (Dropbox : *Partager > Copier le lien* ; Drive : *Partager > Accès général > Tous les utilisateurs disposant du lien*). Les Google Docs, Sheets et Slides sont exportés en Word, Excel et PowerPoint puis lus comme tels. Limites : 300 documents, 4 niveaux de sous-dossiers, 300 Mo par lien. **Quiconque obtient le lien peut lire les documents.**
- **Dossier synchronisé (recommandé, surtout pour un dossier confidentiel)** : si l'app Dropbox ou Google Drive est installée, vos dossiers sont dans `~/Library/CloudStorage/` et apparaissent dans la fenêtre du Finder de **+ Ajouter**. Rien n'est rendu public, et le dossier est toujours à jour. Un dossier de plus de 300 documents est refusé : choisissez un sous-dossier. La première fois, macOS peut demander d'autoriser l'app qui lance Dialog (Terminal, Claude…) à lire ces dossiers. Dans Google Drive, les Google Docs, Sheets et Slides apparaissent comme des raccourcis `.gdoc` / `.gsheet` / `.gslides`, qui ne contiennent que l'adresse du document. Dialog en télécharge une copie (Word, Excel ou PowerPoint) et la lit :
  - **document partagé en « Tous les utilisateurs disposant du lien »** : téléchargé directement au chargement du sujet ;
  - **document privé** (le cas courant dans un Drive d'entreprise) : les avertissements affichent « 🔒 N private Google files » et un bouton **Get from Google**. Dialog ouvre l'export de chaque document dans Chrome, où votre compte Google est déjà connecté (le compte du Drive synchronisé est choisi) ; Chrome télécharge les fichiers (les onglets se ferment seuls), Dialog les déplace de vos Téléchargements vers sa copie et relit le sujet. Si Google demande de vous connecter, faites-le dans l'onglet qui s'ouvre. Dialog attend jusqu'à 3 minutes ; si Chrome demande où enregistrer chaque fichier, choisissez Téléchargements.
  - La copie est gardée dans `prep/.cache/google/`. Quand le document change dans Google Drive, l'ancienne copie reste lue et le bouton revient pour télécharger la nouvelle version.
- Les documents récupérés portent le nom du dossier en préfixe (ex. `Hexalis/tarifs.xlsx`). C'est ce nom que Claude cite comme source, et que les fiches doivent utiliser dans `source`.

---

## 3. Utilisation avec Google Meet

1. Rejoignez la réunion Google Meet dans Chrome.
2. Lancez `npm run dev`. Dialog peut rester un onglet de la même fenêtre que Meet : pendant l'appel, il affiche l'image de Meet (voir plus bas). Si vous allez dans l'onglet Meet, revenez ensuite sur Dialog : un onglet en arrière-plan n'est pas redessiné.
3. Choisissez le **sujet** de la conversation (bouton **Topic**, en haut au centre à gauche de l'image de Meet, ou `T`).
4. Cliquez sur **Start call** (en haut au centre, à droite de l'image de Meet) : un rappel s'affiche (vérifiez que la transcription de l'appel est autorisée et que les participants sont informés si la loi ou les règles de la réunion l'exigent). Cochez **Save the call** avant si vous voulez garder la transcription.
5. Chrome demande le **micro** (« Me »), puis l'onglet à partager : choisissez l'**onglet Google Meet** et cochez **« Partager aussi l'audio de l'onglet »** (« Also share tab audio » en anglais ; « Them »).
6. L'indicateur passe à **● Listening** et les deux vumètres bougent. Dialog reste devant (Chrome ne bascule pas sur l'onglet Meet).

Conseil : utilisez un **casque**. Sans casque, votre micro capte aussi la voix de l'interlocuteur.

L'interface est en anglais. Les réponses et les questions proposées sont dans la langue de l'interlocuteur.

**Lecture de l'écran**, en trois colonnes :

- **Au centre, tout en haut : l'image de l'onglet Meet**, en direct, au plus près de la caméra (rien au-dessus). À sa gauche, sur fond sombre, les réglages : sujet, rôle, état de l'écoute, niveaux Me / Them, moteurs utilisés. À sa droite, les commandes de l'appel : **Start call**, **Test mode** (rejouer un enregistrement), **Pause**, **Stop**, la case **Save the call** et le bouton **Download transcript**. C'est une image seule : pour parler, couper le micro ou écrire dans le chat, allez dans l'onglet Meet. `M` la masque ou la réaffiche. Elle reste dans la page : elle n'est envoyée ni au serveur, ni à Deepgram, ni à Anthropic.
- **Juste dessous : la réponse à dire**, en une phrase (la dernière suggestion : **Card** instantanée, ou **AI** qui s'écrit en direct).
- **Puis le fil des réponses et commentaires de l'appel**, présenté comme la transcription : une ligne par suggestion, avec *ce qu'il dit* en italique puis la réponse complète ; la plus récente en bas. Une suggestion interrompue (l'interlocuteur a repris la parole) est grisée puis remplacée.
- **En bas, en petit : la transcription** (Them en orange, Me en bleu ardoise, le texte en italique est provisoire).
- **À gauche, « Internal notes »** : en haut, les faits à citer pour les dernières réponses, avec leur source ; dessous, les notes du sujet (bouton **Edit**) et la liste des documents lus. **Cliquez sur un document pour lire son texte** dans la colonne (élargie le temps de la lecture) ; **← Notes** ou `Échap` pour revenir.
- **À droite, « Questions to ask »** : la question proposée avec chaque suggestion, la plus récente en haut. **Elle se coche toute seule quand vous la posez** (Dialog compare ce que vous dites aux mots de la question, même reformulée ou en deux morceaux) ; vous pouvez aussi cocher ou décocher à la main. Une question déjà listée n'est pas répétée.
- **En bas à droite, une petite fenêtre** toujours visible :
  - **Call cost** en dollars (Claude + transcription), avec le nombre de jetons et de requêtes Claude. Survolez le montant pour le détail.
  - **AI latency** : le temps entre la fin de la phrase de l'interlocuteur et le 1er mot de la dernière suggestion, en vert sous l'objectif de 1,5 s, en orange jusqu'à 2,5 s, en rouge au-delà. Dessous, la médiane de l'appel et celle des fiches.
  - Un clic dessus (ou `D`) ouvre le détail des latences et des jetons.
- **À la fin d'un appel enregistré**, un encadré indique le dossier où il est rangé (`sessions/<date>/`) avec un bouton **Open folder** qui l'ouvre dans le Finder.
- **Download transcript** (à droite de l'image, sous *Save the call*) : télécharge la transcription complète de l'appel dans un fichier texte (`dialog-transcript-<date>-<heure>.txt`, dans les téléchargements de Chrome), avec la date, le sujet, votre rôle et une ligne horodatée par prise de parole (*Me* / *Them*). Il s'ouvre dans Word ou Pages, et Google Docs l'importe (*Fichier › Ouvrir › Importer*). Le bouton s'allume à la fin de l'appel, marche même sans *Save the call*, et reste disponible jusqu'à l'appel suivant (ou au rechargement de la page).

Quand l'interlocuteur dit une banalité, rien ne s'affiche. Si l'information n'est pas dans le dossier, l'IA le dit. Dans une fenêtre plus étroite, les questions, les notes et le coût s'empilent à droite ; sur un téléphone, tout passe en une colonne.

**Raccourcis clavier :**

| Touche | Action |
|---|---|
| `Espace` | Pause / reprise de l'écoute (rien n'est envoyé ni facturé en pause) |
| `X` | Effacer la réponse, le fil des réponses et leurs faits (les questions à poser restent) |
| `F` | Plein écran |
| `T` | Choisir le sujet de la conversation (hors appel) |
| `R` | Choisir votre rôle dans l'appel (hors appel) |
| `D` | Détail des latences et des jetons (au-dessus de la petite fenêtre en bas à droite) |
| `M` | Masquer / réafficher l'image de Meet |
| `Échap` | Fermer le document ouvert dans « Internal notes » |

**Autre disposition, sans Dialog en plein écran** : faites glisser l'onglet Meet hors de la fenêtre pour en faire une fenêtre, puis *Fenêtre › Déplacer et redimensionner › Haut* pour Dialog et *Bas* pour Meet (raccourcis `Fn` `Ctrl` `↑` / `↓`). Ou, dans Meet, *⋮ › Picture-in-picture* : une petite fenêtre Meet, avec ses boutons, reste au-dessus de Dialog.

---

## 4. Mode test et mesure des latences

**Dans l'interface** : bouton **Test mode** → choisissez l'enregistrement `demo` (dialogue fictif à deux voix, 87 s) ou votre propre fichier audio. Il est injecté exactement comme l'audio de l'onglet Meet (même chemin de capture), et vous l'entendez. Appuyez sur `D` pour voir les latences de chaque intervention et les médianes.

Le même panneau `D` affiche, pour l'appel en cours (depuis « Start call ») :
- les jetons Claude : lus en cache, envoyés à froid, écrits en cache, générés, et le nombre de requêtes ;
- le coût estimé : Claude, plus la transcription (minutes d'audio envoyées × tarif Deepgram), et le total.

Pour la dernière intervention, il indique aussi ses jetons. Les tarifs sont réglables dans `.env` (`AI_PRICE_*`, `DEEPGRAM_PRICE_*`). Une requête annulée en cours de route compte ses jetons d'entrée exacts, mais ses jetons générés sont estimés (signalés par « ≈ »). `npm run bench` affiche le même compteur à la fin du rejeu.

**Sans navigateur** (rejeu en temps réel dans le serveur, tableau détaillé à la fin, détail JSON dans `sessions/`) :

```bash
npm run bench
```

Options : `-- --engine flux|nova|whisper|mock`, `--no-ai`, `--no-speculative` (pour comparer), `--verbose`, `--name <enregistrement>`. Les autres réglages se passent par variable d'environnement, ex. `FLUX_EAGER_EOT_THRESHOLD=0.5 npm run bench`. Coût d'une mesure : environ 3 centimes (Deepgram + Claude).

Régénérer l'audio de démo (voix de synthèse macOS) : `npm run demo:audio`. Pour vos propres enregistrements, déposez `samples/<nom>-eux.wav` (et éventuellement `<nom>-moi.wav`).

**Comment c'est mesuré.** L'instant de référence est la fin réelle de la parole de l'interlocuteur (fin du dernier mot, mesurée sur l'audio). Le navigateur renvoie au serveur l'instant où la carte est effectivement peinte à l'écran. Serveur et navigateur partagent la même horloge (même machine).
- *Fiche* : souvent **négative**, car la fiche s'affiche pendant que l'interlocuteur parle encore.
- *IA* : 1er mot affiché − fin de la phrase, décomposé en *fin de tour* (délai de la transcription pour être sûre que la phrase est finie) + *1er jeton Claude*.

---

## 5. Mode Whisper local (confidentiel)

Pour que **rien ne quitte la machine pour la transcription** (seules les requêtes IA partent chez Anthropic ; mettez `AI_ENABLED=false` pour tout garder en local, avec les fiches seules) :

```bash
npm run whisper:setup
```

Le script installe whisper.cpp avec Homebrew (accéléré Metal sur Apple Silicon) et télécharge le modèle `large-v3-turbo-q5_0` (~550 Mo ; `npm run whisper:setup -- small-q5_1` pour un modèle plus léger). Puis dans `.env` :

```
STT_ENGINE=whisper
WHISPER_MODEL=models/ggml-large-v3-turbo-q5_0.bin
```

Le serveur lance `whisper-server` lui-même. Whisper n'étant pas un moteur de streaming, la parole est découpée par un détecteur de voix local : décodage provisoire toutes les ~0,9 s pendant la parole, décodage anticipé après 250 ms de silence, fin de tour après 550 ms (on réutilise le décodage anticipé si l'interlocuteur n'a pas repris). Comptez 0,3 à 0,8 s de plus que Deepgram selon le modèle et le Mac.

---

## 6. Latences : choix techniques

Chaque choix est guidé par le temps entre la fin de la phrase de l'interlocuteur et l'affichage.

| Étape | Choix | Pourquoi (latence) |
|---|---|---|
| Capture | AudioWorklet, contexte audio à 16 kHz, trames de **80 ms** en PCM brut | Fil audio temps réel (jamais ralenti) ; 80 ms = taille recommandée par Deepgram pour Flux ; pas d'encodage Opus/WebM ni de tampon MediaRecorder |
| Deux flux séparés | Micro = « Moi », onglet = « Eux » | Qui parle est connu immédiatement, sans diarisation (qui ajoute du délai et des erreurs) |
| Transport | Un seul WebSocket navigateur ↔ serveur, sans compression | Pas d'aller-retour HTTP, pas de coût de compression |
| Transcription | **Deepgram Flux multilingue** (`flux-general-multi`, FR/EN… détection automatique) | Modèle conversationnel avec **détection de fin de tour intégrée (~260 ms annoncés)**, plus fiable et plus rapide qu'un simple seuil de silence ; connexion ouverte dès le démarrage, audio mis en tampon pendant la poignée de main |
| Lancement anticipé de Claude | Dès **250 ms de silence** mesurés localement (si la transcription couvre toute la parole), ou dès la « fin probable » de Flux (`EagerEndOfTurn`, seuil 0,3), Claude est lancé **en spéculatif** : rien n'est affiché tant que ce n'est pas confirmé | Le temps de réponse de Claude se chevauche avec la détection de fin de tour : **−0,8 s mesuré** (2,00 s → 1,13-1,27 s de médiane) |
| Affichage | La suggestion apparaît à la fin de tour confirmée par Flux, **ou dès 700 ms de silence** si elle est prête ; si l'interlocuteur reprend, elle est annulée (`AbortController`) et marquée « interrompue » | La confirmation de Flux peut prendre plus d'une seconde : on n'attend pas au-delà du raisonnable |
| Fiches | Recherche à **chaque résultat intermédiaire**, mots-clés + embeddings locaux (MiniLM multilingue quantifié, ONNX), déclencheurs pré-encodés | Aucun appel réseau ; ~20 ms ; la fiche est souvent affichée avant la fin de la phrase |
| Modèle | **Claude Haiku 5.5**, réflexion désactivée, effort `low`, sortie ≤ 400 jetons au format ligne à ligne | Le modèle le plus rapide ; pas de phase de réflexion avant le premier mot ; un format ligne à ligne s'affiche dès le premier mot (le JSON obligerait à attendre) |
| Cache | Consignes + dossier + fiches dans le prompt système, **mis en cache** et **réchauffé** (`max_tokens: 0`) à l'ouverture de la page et au démarrage, entretenu pendant les silences > 4 min | Le premier appel lit le cache au lieu de traiter tout le dossier ; la connexion HTTPS reste ouverte (pas de poignée de main TLS sur le chemin critique) |
| Contexte envoyé | 2,5 dernières minutes de transcription + résumé glissant (calculé en tâche de fond) | Requêtes courtes : peu de jetons « à froid » à chaque fois |
| Banalités | Filtre local (« d'accord », « merci »…) puis consigne « RIEN » détectée dès le 1er jeton | Pas d'appel inutile, rien d'affiché pour les politesses |
| Reprise de parole | `AbortController` : la requête en cours est annulée, une nouvelle part à la fin de la phrase suivante, avec le nouveau contexte | Pas de suggestion périmée |

Note : l'API Messages d'Anthropic fonctionne en HTTP + flux SSE (il n'existe pas de WebSocket côté Anthropic). Le serveur garde la connexion chaude et relaie chaque jeton au navigateur par le WebSocket local.

Testé puis écarté : envoyer deux requêtes Claude identiques en parallèle et garder la plus rapide (`AI_HEDGE=2`). Mesuré : les deux requêtes ont presque toujours le même temps de réponse (570/607 ms, 929/930 ms, 924/924 ms…), donc aucun gain. L'option reste disponible, désactivée.

### Latences mesurées

Mesures du 13 novembre 2026, Mac M3 Pro (Node Intel sous Rosetta, donc embeddings en WebAssembly), rejeu de l'enregistrement `demo` : 9 interventions de l'interlocuteur, dont 6 objections couvertes par une fiche, une question absente du dossier, une politesse et un « d'accord ».

**Mesures réelles (Deepgram Flux multilingue + Claude Haiku 5.5)**, rejeu en temps réel avec `npm run bench`. Chaque ligne ajoute un réglage à la précédente :

| Configuration | IA : 1er mot, médiane | IA : p95 |
|---|---|---|
| Sans spéculation (Claude lancé à la fin de tour confirmée) | 2,00 s | 2,44 s |
| Spéculation sur la « fin probable » de Flux (seuil 0,5) | 1,48 s | 1,69 s |
| + seuil « fin probable » abaissé à 0,3 | 1,28 s | 1,75 s |
| **+ lancement sur 250 ms de silence local et affichage dès 700 ms (configuration finale, 3 passages)** | **1,13 à 1,27 s** | **1,43 à 1,89 s** |

- **Objectif IA (< 1,5 s)** : atteint en médiane. La traîne (1 suggestion sur 7 environ) dépasse encore, à cause de la variabilité de Claude lui-même.
- **Décomposition (configuration finale)** : la requête part ~300 ms après la fin de la parole, et le premier jeton de Claude arrive ~800 ms plus tard (médiane ; entre 550 et 1 400 ms selon les requêtes).
- **Plancher côté Claude, mesuré depuis cette connexion** : ~770 ms pour le prompt de Dialog (cache lu), ~980 ms pour un prompt minuscule sans cache. Il ne reste rien de significatif à gagner côté Claude.
- **Fin de tour de Flux** : ~0,9 s en médiane sur cette voix de synthèse (Deepgram annonce ~260 ms sur une voix naturelle). C'est pourquoi le lancement ne l'attend pas.
- **Fiches (objectif < 300 ms)** : atteint. Elles s'affichent avant la fin de la phrase (médiane −0,30 à −0,42 s), et au pire 36 ms après. Recherche locale : ~20 ms. Sur 6 objections couvertes, 5 sont trouvées : la 6e (« nos données… ») a été mal transcrite.
- **Mesure dans Chrome de bout en bout** (capture AudioWorklet → serveur → carte peinte, transcription simulée) : 6 fiches sur 6, médiane −1,41 s.

**À savoir sur ces chiffres :**

- **Voix de synthèse.** La démo utilise une voix de synthèse macOS que Flux reconnaît parfois mal (« Kelvio » → « quelqu'un lui », « vingt et un pour cent » → « maltes et un beau sang »). Claude a quand même retrouvé l'intention grâce au dossier. Une vraie voix sera probablement mieux reconnue et sa fin de tour détectée plus vite, mais ce n'est pas encore mesuré.
- **Variations d'un passage à l'autre.** Le service varie de quelques minutes à l'autre (premier jeton Claude médian de 730 à 890 ms selon le passage) : les écarts de moins de ~150 ms entre configurations ne sont pas significatifs.

---

## 7. Coût par heure d'appel

Tarifs consultés le 13 novembre 2026 (Deepgram : tarifs promotionnels à l'usage ; Anthropic : grille officielle). Les deux flux sont facturés à la durée d'audio envoyée, silences compris.

| Poste | Hypothèse | Coût / heure |
|---|---|---|
| Deepgram Flux multilingue, 2 flux (Moi + Eux) | 0,0078 $/min × 120 min | **0,94 $** |
| … ou Eux seul (`TRANSCRIBE_MOI=false`) | 0,0078 $/min × 60 min | 0,47 $ |
| … ou Nova-3 multilingue, 2 flux (`STT_ENGINE=nova`) | 0,0058 $/min × 120 min | 0,70 $ |
| Claude Haiku 5.5, suggestions | ~300 requêtes/h (une intervention toutes les 20 s, ~2 requêtes chacune avec la spéculation) × ~0,0003 $ (mesuré : ~8 700 jetons lus en cache à 0,01 $/M, ~500 à froid à 0,10 $/M, ~330 générés à 0,50 $/M) | **~0,09 $** |
| Claude, résumés glissants + entretien du cache | ~20 résumés/h | < 0,01 $ |
| **Total (Flux 2 flux + Haiku)** | dossier d'exemple (~8 700 jetons) | **≈ 1,05 $ / h** |
| Total avec un gros dossier (50 000 jetons) | lecture du cache ≈ 0,0005 $/requête | ≈ 1,15 $ / h |
| Total en mode Whisper local | Claude seul | ≈ 0,10 à 0,20 $ / h |
| Les 6 mesures réelles de `npm run bench` faites pour ce README | 6 × 87 s de démo | ≈ 0,20 $ au total |
| Préparation (`npm run prep`, Opus 5.5) | une fois par appel | ≈ 0,20 à 0,40 $ |

Attention : au-delà de 100 000 jetons de prompt, Haiku 5.5 est facturé 5 fois plus cher (le serveur vous prévient au démarrage si le dossier approche ce seuil). Les longs documents sont remplacés par leurs éléments clés (section 2) pour rester bien en dessous. Rédiger les éléments clés coûte environ 0,005 $ par long document, une seule fois (un document de plus de 90 000 jetons est lu en plusieurs parties : aucune requête ne dépasse ce seuil).

---

## 8. Confidentialité

- Les transcriptions restent **en mémoire uniquement**. Rien n'est écrit sur disque, sauf si vous cochez **Save the call** (ou `SAVE_SESSIONS=true`) : la transcription, les suggestions et les latences vont alors dans `sessions/<date>/`, et Dialog indique ce dossier à la fin de l'appel. **Download transcript** fabrique le fichier dans la page même : la transcription n'est envoyée nulle part.
- Le serveur n'écoute que sur `127.0.0.1` et refuse les connexions WebSocket venant d'autres sites que la page locale.
- Les clés API restent dans `.env`, côté serveur.
- L'image de l'onglet Meet est seulement affichée dans la page de Dialog : elle ne quitte pas le Mac.
- Si vous présentez votre écran entier dans Meet, les participants voient Dialog : présentez plutôt un onglet ou une fenêtre précise.
- Ce qui sort de la machine : les polices de la page (Archivo, Spline Sans, IBM Plex Mono), chargées depuis Google Fonts à l'ouverture (sans réseau, les polices du système les remplacent) ; l'audio vers Deepgram (sauf mode Whisper) ; pour chaque suggestion, la transcription récente vers Anthropic, ainsi que le dossier (mis en cache chez Anthropic pour 5 minutes) ; et, une fois par long document, son texte complet vers Anthropic pour en extraire les éléments clés (gardés dans `prep/.cache/syntheses/`, ignoré par git ; `DIGESTS=false` désactive cela). Enfin, au démarrage puis toutes les 6 heures, Dialog lit le numéro de la dernière version sur GitHub (`raw.githubusercontent.com`) : rien n'est envoyé, `UPDATE_CHECK=false` désactive cela.
- Google Docs d'un dossier Drive synchronisé : une copie Word / Excel / PowerPoint dans `prep/.cache/google/` (ignoré par git). **Get from Google** ne fait qu'ouvrir l'adresse d'export de Google dans votre Chrome : votre compte et votre mot de passe restent dans Chrome.
- Documents récupérés par lien : copiés dans `prep/.cache/liens/` (ignoré par git), effacés quand plus aucun thème n'utilise le lien. Les thèmes (`themes/`, avec leurs liens et leur contexte) sont aussi ignorés par git, et seule la page locale de Dialog peut les lire ou les modifier. Un lien partagé « Toute personne disposant du lien » peut être lu par quiconque l'obtient : pour un dossier confidentiel, préférez le dossier synchronisé sur votre Mac.
- Rappel affiché à chaque démarrage : vérifiez que l'enregistrement ou la transcription de l'appel est autorisé, et que les participants en sont informés si la loi ou les règles de la réunion l'exigent.

---

## 9. Dépannage

- **« Aucun son partagé »** : dans la fenêtre de partage de Chrome, choisissez l'onglet (pas une fenêtre ni l'écran) et cochez « Partager aussi l'audio de l'onglet ».
- **Votre Node est la version Intel (x86_64, via Rosetta)** : vérifiez avec `node -p process.arch` (`x64` sur un Mac Apple Silicon = Rosetta). Tout fonctionne, mais plus lentement : en particulier la recherche par le sens passe en WebAssembly (~20 ms au lieu de ~5-10 ms). Pour installer Node natif : `brew install node`, puis vérifiez que `/opt/homebrew/bin` passe avant `/usr/local/bin` dans votre `PATH`. Ensuite, supprimez `node_modules` et relancez `npm install` (certains modules sont compilés pour une architecture donnée).
- **Les fiches se déclenchent trop ou pas assez** : ajustez `CARD_THRESHOLD` (0,55 par défaut) et enrichissez les `declencheurs` (phrases parlées variées). `npm run embed -- "phrase"` montre le score.
- **Pas de suggestion IA** : regardez les avertissements en haut de la page (clé manquante ou refusée). La ligne « ✦ » indique si le cache est chaud.
- **« Dialog is not running »** (ou « Server disconnected ») : le serveur s'est arrêté, le plus souvent parce que son terminal a été fermé. Gardez la page ouverte et relancez `npm start` dans le dossier de Dialog : la page se reconnecte seule, et un formulaire de sujet resté ouvert garde vos modifications.
- **Port occupé** : si c'est Dialog déjà lancé depuis ce dossier (dans un autre terminal), `npm run dev` l'arrête et le remplace automatiquement, ce qui sert aussi à recharger les documents après une modification de `prep/`. Si c'est un autre programme, mettez `PORT=3001` dans `.env`.
- **Un document n'est pas pris en compte** : `npm run dossier` dit pourquoi (format, PDF scanné, mot de passe, lien non public). Après avoir ajouté des documents, rechoisissez le thème (ou **⟳**) : ses dossiers sont relus.
- **Lien Google « non public »** : dans Drive, *Partager > Accès général* doit être sur « Tous les utilisateurs disposant du lien ». Pour un lien Dropbox « inaccessible », vérifiez qu'il n'a pas expiré et qu'il n'est pas protégé par mot de passe.

---

## 10. Réglages (`.env`)

| Variable | Défaut | Rôle |
|---|---|---|
| `STT_ENGINE` | `flux` | `flux`, `nova`, `whisper`, `mock` (simulé, pour la démo) |
| `LANGUAGE_HINTS` | `fr,en` | Langues attendues (Flux multilingue détecte la langue seul) |
| `TRANSCRIBE_MOI` | `true` | Transcrire aussi votre micro (contexte pour l'IA) |
| `FLUX_EOT_THRESHOLD` / `FLUX_EAGER_EOT_THRESHOLD` | `0.7` / `0.3` | Seuils de fin de tour confirmée et anticipée |
| `AI_MODEL` | `claude-haiku-5-5` | Modèle des suggestions |
| `AI_THINKING` / `AI_EFFORT` | `off` / `low` | Réflexion et effort (plus = meilleur mais plus lent) |
| `AI_SPECULATIVE` | `true` | Lancer Claude avant la fin de tour confirmée |
| `AI_EARLY_SILENCE_MS` | `250` | Silence local qui déclenche Claude (0 = désactivé) |
| `AI_SHOW_AFTER_SILENCE_MS` | `700` | Silence après lequel une suggestion prête s'affiche sans attendre Flux (0 = attendre) |
| `AI_HEDGE` | `1` | Requêtes parallèles (2 = la plus rapide gagne ; mesuré sans gain) |
| `AI_WINDOW_SECONDS` | `150` | Transcription récente envoyée en clair |
| `PREP_MODEL` | `claude-opus-5-5` | Modèle qui rédige les fiches (`npm run prep`, bouton « Générer les fiches ») |
| `PREP_PRICE_INPUT`, `PREP_PRICE_OUTPUT` | `4`, `20` | Tarif de ce modèle en $ par million de jetons, pour l'estimation affichée avant de générer |
| `DIGESTS` | `true` | Remplacer les longs documents par leurs éléments clés (`false` = texte complet, comme avant) |
| `DIGEST_MIN_TOKENS` | `8000` | Taille (jetons estimés) à partir de laquelle un document est résumé |
| `DIGEST_MODEL` | (`AI_MODEL`) | Modèle qui rédige les éléments clés |
| `DIGEST_PASSAGES` | `3` | Passages du texte complet ajoutés à chaque question (0 = aucun) |
| `CARD_THRESHOLD` | `0.55` | Seuil d'affichage des fiches |
| `SAVE_SESSIONS` | `false` | Sauvegarde dans `sessions/` |
| `UPDATE_CHECK` | `true` | Vérifier au démarrage si une nouvelle version est en ligne (`false` = jamais) |
| `AI_PRICE_INPUT` / `AI_PRICE_CACHE_READ` / `AI_PRICE_CACHE_WRITE` / `AI_PRICE_OUTPUT` | `0.1` / `0.01` / `0.125` / `0.5` | Tarifs Claude ($ par million de jetons) pour le compteur |
| `DEEPGRAM_PRICE_FLUX` / `DEEPGRAM_PRICE_NOVA` | `0.0078` / `0.0058` | Tarifs de transcription ($ par minute et par flux) pour le compteur |

---

## 11. Structure du code

```
src/server/        serveur local (Node.js + TypeScript, lancé par tsx)
  app.ts           HTTP (dont l'API des thèmes), WebSocket, démarrage
  themes.ts        thèmes de travail : stockage, liens, lecture de leurs documents
  active-theme.ts  thème actif : prompt de Claude, fiches et termes remplacés au changement
  prep-cards.ts    génération des fiches par Claude Opus (npm run prep, bouton « Generate cards »)
  card-jobs.ts     génération en arrière-plan depuis l'interface, une à la fois
  picker.ts        fenêtre de choix du Finder (+ Add files / a folder)
  dossier.ts       lecture des documents (PDF, Office, texte) avec cache des conversions
  docs/            lecteur ZIP, conversion Word/Excel/PowerPoint, liens Dropbox/Google Drive
  session.ts       orchestration d'un appel : audio → transcription → fiches / IA, mesures
  stt/             moteurs de transcription derrière une interface commune
                   (deepgram-flux, deepgram-nova, whisper + VAD, mock)
  cards/           banque de fiches, normalisation, embeddings ONNX, recherche hybride
  ai/              Claude (cache, réchauffage, streaming, annulation), prompts, éléments clés des longs documents, recherche de passages
src/client/        page web (TypeScript compilé par esbuild au démarrage)
  worklet.ts       AudioWorklet : PCM 16 kHz, trames de 80 ms
  audio.ts         capture micro + onglet Meet, rejeu de fichiers
  main.ts          interface (anglais), raccourcis, réponse à dire, lecture des documents, coût et latence
  role.ts          choix du rôle de l'utilisateur
  themes.ts        choix, création et modification des thèmes, relecture des fiches
src/shared/        protocole, format des suggestions, normalisation du texte, questions posées (communs aux deux)
scripts/           prep, dossier, embed, bench, demo:audio, whisper:setup, update (mise à jour), release (publication)
prep/              thème de démonstration fictif : dossier, contexte, termes, banque d'arguments
themes/            vos thèmes (créés depuis l'interface, ignorés par git)
samples/           enregistrement de démo à deux voix + script horodaté
tests/             tests unitaires (npm test)
```

Publier une nouvelle version (depuis la copie de développement, une fois `main` à jour sur GitHub) : `npm run release -- "Ce qui change"`. Le contenu de `main` est envoyé au dépôt public en un seul commit par version, sans l'historique de développement, avec un `version.json` (numéro, date, nouveautés) que lisent la vérification au démarrage et `npm run update`. `--dry-run` prépare la version sans rien envoyer.
