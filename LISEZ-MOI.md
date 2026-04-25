# Journal infini — synchronisation et déploiement

Ce projet utilise **Firebase Realtime Database** pour synchroniser le carnet entre plusieurs appareils. Les données sont aussi enregistrées **en local** dans le navigateur (par identifiant de journal dans l’URL).

## 1. Créer un projet Firebase (gratuit)

1. Va sur [https://console.firebase.google.com](https://console.firebase.google.com) et connecte-toi avec un compte Google.
2. Clique sur **Ajouter un projet** (ou **Créer un projet**), donne un nom, accepte les conditions si demandé, puis crée le projet (tu peux désactiver Google Analytics si tu n’en as pas besoin).

## 2. Activer Realtime Database

1. Dans la console Firebase, menu **Build** → **Realtime Database**.
2. Clique sur **Créer une base de données**.
3. Choisis une région proche de toi, puis pour les tests choisis souvent le **mode test** (lecture/écriture ouvertes pendant 30 jours) **ou** configure des règles personnalisées (voir plus bas).

## 3. Récupérer la configuration Web

1. Menu **Paramètres du projet** (icône engrenage) → onglet **Général**.
2. Descends jusqu’à **Tes applications** → clique sur l’icône **Web** `</>` pour ajouter une application web.
3. Donne un nom à l’app, enregistre : Firebase affiche un objet `firebaseConfig` avec `apiKey`, `authDomain`, `databaseURL`, `projectId`, etc.
4. Copie ces valeurs dans le fichier **`firebase-config.js`** du projet (remplace les chaînes vides).

> **Important :** `databaseURL` ressemble à `https://xxxx.firebaseio.com` ou `https://xxxx-default-rtdb.europe-west1.firebasedatabase.app`. Sans cette URL, la base temps réel ne fonctionnera pas.

## 4. Règles de sécurité (tests)

Pour un usage personnel rapide, tu peux restreindre l’accès à une branche tout en gardant des URL de journal difficiles à deviner. Pour un **prototype local uniquement**, des règles très ouvertes peuvent ressembler à :

```json
{
  "rules": {
    "journalData": {
      "$journalId": {
        ".read": true,
        ".write": true
      }
    }
  }
}
```

Toute personne qui connaît l’URL complète avec `?journal=...` pourrait lire ou modifier ce carnet. Pour un vrai usage public, il faudrait ajouter **Firebase Authentication** et adapter les règles.

## 5. Fichiers importants

| Fichier | Rôle |
|--------|------|
| `firebase-config.js` | Clés du projet Firebase (à remplir). |
| `journal-sync.js` | Connexion RTDB, paramètre `journal` dans l’URL, statut, partage, présence « en cours d’édition ». |
| `sketch.js` | Logique du canvas, fusion **last write wins** avec horodatages, sauvegarde locale + envoi vers Firebase. |

## 6. Pourquoi héberger le site (téléphone + ordinateur)

En **file://** ou sur **`localhost`**, ton téléphone sur le réseau mobile ne voit pas ton PC. Il te faut une **URL HTTPS** commune, par exemple :

- **Firebase Hosting** (même écosystème que la base),
- **Netlify** (glisser-déposer ou Git).

Les deux offres gratuites suffisent pour un usage personnel modéré.

### Option A — Firebase Hosting

1. Installe les outils : `npm install -g firebase-tools` (Node.js requis).
2. Dans le dossier du projet : `firebase login` puis `firebase init hosting`.
3. Indique le dossier public (souvent `.` ou `public` selon ta structure ; pour ce repo, la racine contient `index.html`).
4. `firebase deploy` : la console affiche une URL du type `https://ton-projet.web.app`.

### Option B — Netlify

1. Crée un compte sur [https://www.netlify.com](https://www.netlify.com).
2. **Add new site** → **Deploy manually** (ou relie un dépôt Git).
3. Glisse-dépose le dossier du projet (avec `index.html`, `sketch.js`, `style.css`, `firebase-config.js`, etc.).
4. Utilise l’URL fournie (ex. `https://ton-site.netlify.app`) sur le téléphone et le PC, avec le **même** `?journal=...`.

## 7. Partage entre appareils

- Ouvre la même adresse avec le même paramètre **`journal`** (ex. `index.html?journal=mon-carnet`).
- Si tu arrives sans paramètre, un identifiant est créé et ajouté à l’URL : utilise **Copier l’URL** ou le bouton **Partager** (QR code).
- Le **mode bureau / mobile** reste **local à chaque appareil** ; le contenu du journal (blocs, photos, caméra, effets) est synchronisé.

## 8. Hors ligne et limites

- Firebase **persiste le cache** côté client : en perte de réseau, l’indicateur passe à l’**orange** ; les données locales restent utilisables et la synch repart au retour du réseau.
- Les **photos en base64** peuvent être lourdes : la couche gratuite a des limites de taille ; pour de gros volumes, envisage **Firebase Storage** plus tard.

En cas de problème, vérifie la console du navigateur (F12), que `databaseURL` est correct, et que les règles Realtime Database autorisent bien les chemins sous `journalData/`.
