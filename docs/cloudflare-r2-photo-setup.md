# Photos privées avec Cloudflare R2 (offre gratuite)

Le projet conserve Google Sheets / Apps Script pour les données généalogiques. Les photos affichées sont servies directement depuis Cloudflare R2 par un Worker.

## Architecture

- **Google Apps Script** continue de valider le code familial et le jeton de session existant.
- Apps Script délivre ensuite un JWT HMAC de 15 minutes pour les photos, uniquement après validation du jeton familial.
- **Cloudflare Worker** vérifie localement la signature et l'expiration du JWT pour chaque requête. Il ne contacte pas Apps Script à chaque photo.
- **Cloudflare R2** stocke uniquement les photos originales privées. Aucun lien public ni URL permanente de téléchargement n'est exposé.
- Le navigateur télécharge jusqu'à 12 photos originales en parallèle et les met en cache dans IndexedDB.

## Quotas gratuits indicatifs (R2 Standard + Workers Free)

R2 inclut chaque mois 10 GB-month de stockage, 1 million d'opérations Class A et 10 millions d'opérations Class B ; le trafic sortant (egress) est gratuit. Workers Free inclut 100 000 requêtes par jour. Ces plafonds sont partagés avec les autres usages du compte Cloudflare. Au-delà, les requêtes peuvent échouer en Free ou une facturation peut s'appliquer si un plan payant est activé. Vérifier les plafonds en vigueur sur les pages officielles avant mise en production.

## 1. Créer le bucket R2

Dans Cloudflare Dashboard > R2 Object Storage :
1. Créer un bucket nommé exactement `mignot-family-photos`.
2. Garder la classe Standard.
3. Ne pas activer l'accès public / r2.dev.
4. Créer un jeton API R2 avec lecture et écriture sur ce bucket.
5. Conserver Account ID, Access Key ID et Secret Access Key pour le script de migration.

Le bucket reste privé. Les utilisateurs n'accèdent qu'au Worker.

## 2. Déployer le Worker

Depuis le dossier `cloudflare-worker` :

```bash
npm install
npx wrangler login
npx wrangler secret put PHOTO_JWT_SECRET
npx wrangler deploy
```

Entrer une longue valeur aléatoire (au moins 32 caractères) à l'invite. Utiliser exactement la même valeur dans Apps Script. Le Worker est déployé sur une URL de type `https://mignot-family-photo-api.<compte>.workers.dev`.

Dans Vercel > Settings > Environment Variables, ajouter :
- `VITE_PHOTO_API_URL` = URL workers.dev ci-dessus (sans slash final).

Si le domaine du site change, mettre à jour `ALLOWED_ORIGIN` dans `cloudflare-worker/wrangler.toml`, puis redéployer.

## 3. Configurer Apps Script

Dans Apps Script > Paramètres du projet > Propriétés du script, ajouter :
- `PHOTO_JWT_SECRET` = la même valeur secrète que celle fournie à `wrangler secret put`.

Le code Apps Script de ce dépôt ajoute l'action `photoAccess`. Copier le fichier `apps-script/Code.gs` dans le projet Apps Script lié au Google Sheet, puis redéployer le déploiement Web avec une nouvelle version. Conserver `FAMILY_ACCESS_CODE` et les autres propriétés existantes.

## 4. Déployer le site

Configurer `VITE_PHOTO_API_URL` dans Vercel puis relancer un déploiement du site. Le site ne doit pas recevoir de clé R2 : seules l'URL Worker et les jetons photo à courte durée de vie sont visibles côté navigateur.

## 5. Migrer les photos depuis un dossier local

La migration ne dépend plus de Google Drive ni d'un compte de service Google Cloud. Place temporairement les photos dans `scripts/photos/` (les sous-dossiers sont également parcourus).

Depuis le dossier `scripts`, installer les dépendances :

```bash
npm install
```

Définir les variables d'environnement Cloudflare :
- `R2_ACCOUNT_ID` : Account ID Cloudflare.
- `R2_ACCESS_KEY_ID` : Access Key ID du jeton R2.
- `R2_SECRET_ACCESS_KEY` : Secret Access Key du jeton R2.
- `R2_BUCKET_NAME=mignot-family-photos`.
- `PHOTO_SOURCE_DIR=./photos` (facultatif, c'est le dossier par défaut).

Le script reconnaît les noms contenant `ID-xxxx`, sélectionne le fichier original le plus récemment modifié pour chaque personne, optimise l'image et transfère uniquement l'original dans R2. Les fichiers suffixés `-thumb` sont ignorés. Les fichiers locaux ne sont jamais modifiés.

Exemples de noms reconnus :
- `ID-1234.jpg` : photo originale.
- `ID-1234-thumb.jpg` : miniature ignorée par cette version.
- `vacances_ID-1234.png` : photo originale.
- `ID-1234/portrait.webp` : non reconnu (l'identifiant doit être dans le nom du fichier).

Lancer la migration :

```bash
npm run migrate:photos
```

Les fichiers JPEG, PNG et WebP sont pris en charge. Les autres formats, les miniatures suffixées `-thumb` et les noms sans identifiant sont ignorés. Si plusieurs originaux existent pour une personne, le fichier le plus récemment modifié est sélectionné.

## 6. Formulaire de photo

Le formulaire conserve le flux actuel : Apps Script enregistre d'abord la photo dans Drive et met à jour le Sheet. Il renvoie l'identifiant de la personne, puis le navigateur envoie uniquement l'image originale optimisée vers le Worker R2. Si le transfert R2 échoue, l'interface indique que la sauvegarde Drive est faite mais que la synchronisation R2 doit être retentée.

## Sécurité et limites

- Le secret HMAC n'est stocké que dans les propriétés Apps Script et les secrets Worker, jamais dans le bundle React.
- Les jetons photo expirent au bout de 15 minutes et sont délivrés seulement après validation du jeton de session Apps Script.
- Les routes Worker exigent un JWT valide pour le manifeste, la lecture et l'écriture.
- Le bucket R2 reste privé.
- Le cache navigateur est vidé à la déconnexion ; il s'agit d'une protection applicative, pas d'un chiffrement du cache sur le disque.
- Le système protège l'accès aux images via l'application, mais un membre autorisé peut toujours enregistrer ou capturer une image qu'il voit.
