# Données de généalogie — Google Sheets + Apps Script

La généalogie est lue directement depuis le Google Sheet par l'application Apps Script liée au classeur. Firebase Realtime Database reste utilisé uniquement pour les salons des mini-jeux.

## Installer l'API Apps Script

1. Ouvrir le Google Sheet de la famille, puis **Extensions > Apps Script**.
2. Copier le contenu de `apps-script/Code.gs` du dépôt dans `Code.gs`.
3. Dans **Paramètres du projet > Propriétés du script**, créer la propriété :
   - Nom : `FAMILY_ACCESS_CODE`
   - Valeur : le code familial. Ne pas le mettre dans le dépôt, dans une variable `VITE_*` ou dans le code JavaScript du site.
4. Déployer l'application Web (ou modifier le déploiement existant) :
   - Exécuter en tant que : **Moi**
   - Qui a accès : **Tout le monde**
   - Après chaque modification du script : déployer une **nouvelle version**.
5. Conserver l'URL `/exec` du déploiement. La valeur par défaut du client utilise l'URL Apps Script déjà configurée dans le projet. Si l'URL change, définir `VITE_GENEALOGY_API_URL` dans les variables d'environnement du site.
6. Vérifier les autorisations demandées par Apps Script (lecture/écriture du classeur et envoi de mail).

## Fonctionnement des accès

- Visiteur : l'API ne renvoie que l'identifiant technique, le prénom et les liens de parenté nécessaires au dessin de l'arbre.
- Code familial valide : Apps Script émet un jeton temporaire (6 heures) et renvoie les fiches complètes. Le jeton reste dans la session du navigateur et n'est pas placé dans l'URL.
- Propositions : l'API exige le jeton familial avant d'accepter un ajout ou une modification. La logique d'écriture dans le Sheet et l'onglet Historique est conservée.
- Les mini-jeux et leurs salons continuent d'utiliser Firebase Realtime Database.

Le code familial doit être suffisamment difficile à deviner. Un code à quatre chiffres offre seulement 10 000 possibilités ; privilégier un code plus long et adapter alors la longueur de saisie dans `src/App.tsx` et la validation associée.

## Données personnelles et CSV

Le site ne doit plus servir de CSV public. Le fichier source a été retiré de `public/` dans cette branche. Attention : une suppression dans un nouveau commit ne supprime pas les anciennes versions du fichier dans l'historique Git, ni les copies ou caches déjà téléchargés. Si le CSV contenait des informations personnelles, il faut aussi envisager de purger l'historique Git et de vérifier les anciennes publications.

## Firebase

Aucune Cloud Function, aucun compte de service ni forfait Blaze ne sont nécessaires pour la généalogie. Conserver les règles Realtime Database nécessaires aux salons de quiz ; ne pas déployer de fonctions Firebase pour cette architecture.
