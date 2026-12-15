# Outils

Savoir qui a quel outil, où il est rangé et dans quel état. Application web installable sur
téléphone (PWA), utilisable hors réseau, avec une interface d'administration pour l'ordinateur.

> État : preuve de concept, testée de bout en bout dans un navigateur (voir « Tests »). Pas encore
> essayée sur de vrais téléphones ni en conditions réelles d'atelier.

## Ce que fait l'application

Sur téléphone, pour les techniciens :

- scanner le QR d'un outil (ou saisir son mini-code), puis **Je prends** ou **Je range** en un geste ;
- reprendre un outil au nom d'un collègue, ou ranger l'outil d'un collègue (avec confirmation) ;
- chercher un outil par nom, lieu, catégorie, statut ou détenteur ; voir **Mes outils** ;
- signaler un changement de statut (bon état, en révision, hors service…), commenter (émojis compris) ;
- demander un transfert vers un autre site, avec une date et une remarque ; sur la fiche, le bouton de
  transfert reste rouge tant que l'outil n'est pas arrivé ;
- déposer un outil sur un autre lieu en scannant le QR de ce lieu ;
- consulter tout le catalogue et agir **sans réseau** : les gestes partent dès que le réseau revient.
- installer l'application sur l'écran d'accueil : elle le propose d'elle-même tant que ce n'est pas fait.

Pour les admins, sur ordinateur comme sur téléphone (les tableaux y deviennent des listes) :

- fiches outils : création, duplication (une fiche par objet physique), photo, archivage ;
- étiquettes QR à imprimer, pour les outils comme pour les lieux ;
- utilisateurs : invitation par mail, ou validation des demandes de compte faites par les personnes
  elles-mêmes ; dans les deux cas, chacun choisit son mot de passe par un lien reçu à son adresse ;
- lieux et catégories en arborescence, statuts configurables (avec ou sans alerte mail) ;
- transferts sur un calendrier : demandé → validé → en route → arrivé ;
- destinataires des alertes mail, par type d'alerte et par site.

## Démarrer en local

Il faut Node.js 24 ou plus récent.

```bash
npm install
cp .env.example .env        # régler au minimum ADMIN_EMAIL et ADMIN_PASSWORD ; SEED_DEMO=1 pour des données d'exemple
npm run build               # compile l'interface dans dist/web
npm start                   # http://localhost:8787
```

Pour développer, lancer le serveur et l'interface dans deux terminaux :

```bash
PUBLIC_URL=http://localhost:5173 npm run dev:server   # API sur :8787, relancée à chaque modification
npm run dev:web                                       # interface sur http://localhost:5173
```

Sans `SMTP_URL`, aucun mail ne part : ils sont consultables dans **Administration › Mails**, liens
d'invitation compris.

## Tests

```bash
npm test            # règles métier, services, synchro hors-ligne (lanceur intégré à Node, aucune dépendance)
npm run typecheck   # types du serveur, de l'interface et des tests
npm run test:e2e    # parcours utilisateurs dans un navigateur (Playwright) ; `npx playwright install chromium` la première fois
```

Les tests Playwright suivent les parcours réels : demander un compte et être validé, prendre
plusieurs outils à la suite depuis le scanner, ranger ou reprendre l'outil d'un collègue, signaler
une panne, demander un transfert et le suivre jusqu'à l'arrivée, déposer des outils sur un autre
site, travailler sans réseau puis resynchroniser (conflit compris), et côté admin : fiches avec
photo, duplication, étiquettes, utilisateurs, statuts, destinataires d'alerte, calendrier des
transferts. Le scan est testé avec une fausse caméra qui filme un vrai QR.

Les tests unitaires tournent sur une base SQLite en mémoire et branchent le moteur de synchro du
téléphone directement sur les services du serveur : coupures réseau, réponses perdues, conflits
entre deux téléphones et horloges déréglées y sont rejoués.

## Déployer

L'application est un seul conteneur, avec un volume pour la base et les photos. Un second
conteneur, `cloudflared`, lui donne son adresse HTTPS publique par un tunnel Cloudflare.

```bash
cp .env.example .env    # PUBLIC_URL, TRUST_PROXY=cloudflare, CLOUDFLARE_TUNNEL_TOKEN, ADMIN_EMAIL, ADMIN_PASSWORD
docker compose --profile prod up -d --build
```

Points d'attention :

- **HTTPS obligatoire.** La caméra et le mode hors-ligne ne fonctionnent que sur une adresse en
  `https://` (ou `localhost`).
- **Tunnel Cloudflare authentifié par jeton.** Créer un tunnel dans le tableau de bord Cloudflare
  Zero Trust, y déclarer le nom public de `PUBLIC_URL` avec comme service `http://outils:8787`,
  puis copier le jeton du tunnel dans `CLOUDFLARE_TUNNEL_TOKEN`. Pour un tunnel créé en ligne de
  commande (`cloudflared tunnel create`, puis `route dns` et `token`), ce service est déjà réglé
  par `TUNNEL_URL` dans `docker-compose.yaml`. Aucun port n'est ouvert sur la
  machine, et le jeton reste dans `.env`, qui n'est pas versionné. Hors Docker, le même tunnel se
  lance avec `TUNNEL_TOKEN=… cloudflared tunnel --no-autoupdate run`, le service étant alors
  `http://localhost:8787`.
- **Sans tunnel.** `docker compose up -d --build`, sans le profil `prod`, ne démarre que
  l'application, joignable sur `http://localhost:8787` : à placer derrière son propre proxy HTTPS,
  avec `TRUST_PROXY=forwarded`.
- **`PUBLIC_URL` est imprimée dans chaque QR.** Elle doit être définitive avant d'imprimer les
  vraies étiquettes. Le scanner de l'application, lui, ne lit que le code : une étiquette imprimée
  avec une ancienne adresse y reste lisible.
- **Sauvegarde.** Tout est dans le volume : `outils.sqlite` (plus ses fichiers `-wal` et `-shm`) et
  le dossier `media/`. Pour une copie cohérente à chaud :
  `sqlite3 /data/outils.sqlite ".backup '/sauvegardes/outils.sqlite'"`.

Toutes les options sont décrites dans [`.env.example`](.env.example).

## Comment c'est construit

```
src/shared/   Types de l'API et règles métier pures, utilisées à l'identique par le serveur et le téléphone
src/server/   Serveur : SQLite intégré à Node, services (un fichier par domaine), routes HTTP (Hono)
src/web/      Interface React (Vite, Mantine), moteur de synchro, traductions fr / en / nl
tests/unit/   Tests du socle        tests/e2e/   Parcours Playwright
seed/         Données de démo
```

Trois choix structurent le reste :

1. **Un journal d'événements unique.** Chaque geste (pris, rangé, déposé, statut, transfert,
   commentaire) est une ligne datée et signée. L'historique des détenteurs, des lieux et des
   statuts en découle, sans tables séparées.
2. **Le téléphone lit toujours son état local.** Il garde le dernier catalogue reçu et une file
   d'attente de gestes. Un geste s'affiche tout de suite, puis part vers le serveur ; chaque geste
   porte un identifiant unique, donc un renvoi après coupure ne le rejoue jamais. Les mêmes règles
   (`src/shared/rules.ts`) tournent des deux côtés, et c'est le serveur qui tranche : un geste fait
   hors réseau et dépassé entre-temps par celui d'un collègue est refusé et signalé.
3. **Un QR est une adresse courte et opaque** (`https://…/t/AB2C` pour un outil, `/l/…` pour un
   lieu). L'appareil photo du téléphone ouvre directement la fiche ; l'étiquette n'imprime que le
   nom et le mini-code, qui se tape à la main si le QR est abîmé.

Le serveur tourne directement depuis ses sources TypeScript (Node 24 sait les exécuter), sans étape
de compilation. La base est le SQLite intégré à Node (`node:sqlite`) : aucune dépendance native.

Plusieurs bibliothèques de l'interface (Mantine, Vite, React Router, FullCalendar, Hono) sont
volontairement une version majeure en retrait de la dernière parue : le code a été écrit et testé
contre celles-ci. Les monter est un chantier à part.

## Licence

[PolyForm Noncommercial 1.0.0](LICENSE.md) : usage, modification et partage libres pour tout usage
non commercial.
