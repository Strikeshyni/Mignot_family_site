# Mise en place Firebase — généalogie Mignot

## Ce qui est préparé
- Règles RTDB avec refus par défaut ; le nœud `rooms` reste inchangé pour ne pas casser le quiz.
- `publicTree` ne contient que l'identifiant, le prénom, les liens nécessaires au dessin et l'identifiant photo.
- `privateTree` contient les informations complètes et n'est lisible qu'avec le claim `familyReader`.
- Les propositions passent par une fonction serveur, sont mises en attente et journalisées dans `audit`.
- Une fonction planifiée exporte chaque nuit la base entière dans Cloud Storage.

## Étapes à effectuer dans le projet Firebase
1. Dans Firebase Console > Authentication > Sign-in method, activer **Anonymous** uniquement si l'application utilise ensuite un flux d'identité contrôlé. Le flux livré ici utilise un custom token ; aucun compte anonyme n'est nécessaire.
2. Configurer App Check pour l'application Web avant de déployer les fonctions callable qui l'exigent.
3. Définir le secret : `firebase functions:secrets:set FAMILY_ACCESS_CODE` puis saisir le code familial à quatre chiffres dans le terminal (ne pas le mettre dans Git, le code source ou le chat).
4. Déployer les règles et fonctions : `firebase deploy --only database,functions`.
5. Installer les dépendances des fonctions : `cd functions && npm install && npm run build`.
6. Importer les données depuis une copie locale du CSV, jamais depuis le dépôt public :
   - télécharger le fichier CSV dans un dossier privé local ;
   - définir `GOOGLE_APPLICATION_CREDENTIALS` vers un compte de service stocké hors du dépôt ;
   - définir `FIREBASE_DATABASE_URL=https://genealogie-mignot-game-default-rtdb.europe-west1.firebasedatabase.app` ;
   - exécuter `node scripts/import-genealogy.mjs /chemin/prive/famille.csv`.
7. Activer la facturation Blaze si Firebase l'exige pour Cloud Functions, Cloud Scheduler et les sauvegardes Storage. Vérifier les coûts et quotas dans la console.

## Attention avant mise en production
- Le client actuel charge encore le CSV statique et son écran de code est une vérification locale. La bascule complète de l'interface vers `publicTree` / `privateTree` nécessite une seconde étape front-end ; ne supprimez pas le CSV du site avant cette bascule.
- Le CSV actuel du site public contient des informations personnelles. Il faut le retirer du site public et traiter aussi son historique Git avant de considérer ces données comme privées. Ne republiez pas le CSV.
- Le nœud `rooms` reste publiquement lisible et modifiable pour préserver le quiz actuel ; ces règles sont provisoires et permissives.
- Les suggestions sont enregistrées comme propositions en attente ; elles ne modifient pas automatiquement l'arbre. Une validation administrative et un workflow de publication restent à développer.
- Les règles Realtime Database ne protègent pas Cloud Storage. Le bucket de sauvegarde doit rester privé et ses règles IAM doivent être restreintes.
- Les sauvegardes automatiques ne démarrent qu'après déploiement effectif de la fonction planifiée.
