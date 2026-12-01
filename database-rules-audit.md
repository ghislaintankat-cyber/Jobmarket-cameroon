# Audit des règles Firebase Realtime Database — JobMarket Cameroon

Date : 2026-11-10 (repère : build 20261124c, 5.45 en attente de feu vert)
Portée : ce qui est **vérifiable depuis le workspace**. L'état RÉEL de la base en ligne
n'est pas lisible depuis ici : tout ce qui figure dans « À faire côté console » reste à exécuter par toi.

## 1. Ce qui existe localement (et ce que ça vaut)

Fichier trouvé (unique) : `appel-natif-reconstruction/labo-firebase/database.rules.json` (710 o, 2026-11-30 sur disque).

Contenu = **2 chemins seulement** :

| Chemin | Couverture |
|---|---|
| `chats/$threadId` | read/write : participant (meta.participants ou threadId contient l'uid) + admin |
| `notificationTokens_v2/$uid` | owner-only + validation du token |

⇒ **~50 autres chemins ne sont couverts par AUCUNE règle locale.** Si la base en ligne
mire ce fichier (ou est en « mode test » / règles par défaut), ces chemins sont
**lisibles et/ou modifiables par n'importe quel utilisateur (voire anonyme)** :
`profiles`, `profiles_contact` (coordonnées GPS non floutées + WhatsApp),
`jobs`, `job_contacts`, `userInboxes`, `errorLogs`, `reports`, `payments_by_user`,
`verifications`, `followers`, `profileViews`, `dailyStats`, et tout l'univers Shalom Square
(`market_*`).

## 2. Ce qui est livré ici

`qa/database.rules.proposed.json` — proposition de jeu complet :

- 46 chemins racine, syntaxe RTDB Rules standard (testée : JSON valide).
- Principes : **auth obligatoire partout** (l'app utilise des sessions anonymes, donc OK),
  **propriétaire écrit ses données** (`$uid === auth.uid` ou `newData.child('user'|'sellerUid'|'buyerUid') === auth.uid`),
  **admins via `root.child('admins')`** (comme les 2 règles existantes),
  **création sans écrasement** (`!data.exists()`) pour les files d'attente (reports, errorLogs, reviews, logs d'appels),
  **aucune suppression par les clients** hors parcours propriétaire explicite,
  + les 2 règles existantes reprises **à l'identique** (`chats`, `notificationTokens_v2`).
- `.info` volontairement absent (réservé par Firebase).

### Points NON vérifiés (honnêteté)

1. **`payments_by_user`** : l'app ne fait que LIRE ce nœud ; la création est faite côté Worker NotchPay.
   La règle proposée autorise la création par le propriétaire (`auth.uid === $uid`), ce qui ne casse rien
   si le Worker utilise l'Admin SDK (les règles sont contournées) ; **si ton Worker écrit via REST
   authentifié avec l'idToken utilisateur, ça fonctionne aussi** ; si ton Worker écrit via REST
   **sans auth**, il faudra `create: auth != null` (choix actuel) — vérifie.
2. **`market_*`** : règles alignées sur les usages vus dans shalom-square.html (shops par uid,
   commandes/offres via buyerUid/sellerUid, chats/inboxes façon `chats`). Les **vues**
   d'annonce (`views`) utilisent des transactions depuis n'importe quel utilisateur
   → écriture `auth != null` sans restriction de champ (comportement actuel de l'app).
3. **`reviews`** : le Worker `jobmarket-submit-review` fait la vérification métier ; la règle
   se contente d'**interdire update/delete** côté client et d'exiger auth. Si tu veux un
   verrouillage fort : garde côté Worker une vérification `workConfirmed` (voir ci-dessous).
4. **`userInboxes` / `market_inboxes` / `userThreads` / `market_threads`** : les **pairs**
   écrivent dans l'inbox du destinataire (c'est le design de l'app) → écriture ouverte aux
   comptes connectés, lecture restreinte au propriétaire.
5. **`jobs`** : mise à jour réservée au propriétaire/admin. Si une fonction tierce (Worker, cron)
   écrit sur `jobs`, elle doit passer par l'Admin SDK ou tu devras élargir.
6. **Amorçage admins** : personne ne peut écrire `admins/<soi-même>` avec ce jeu ; la première
   entrée se pose **à la console** (Realtime Database → `admins/<uid>` = `true`).

## 3. À faire côté console (toi uniquement)

1. Console Firebase → Realtime Database → Règles → **exporte/colle l'existant** dans un fichier
   daté (`rules-AAAAMMDD-hhmm.json`) AVANT toute chose. (C'est LUI la référence, pas le local.)
2. Applique `qa/database.rules.proposed.json` **sur une base de test** (ou un projet Firebase « staging »),
   relis chaque fonction terrain pendant 24–48 h :
   publication d'annonce, contact WhatsApp (job_contacts), avis, PRO/paiement, boost, messages,
   appel, Shalom Square (annonce, offre, commande, chat), notifications push.
3. Surveille `errorLogs` : tout « PERMISSION_DENIED » y atterrit automatiquement (l'app loggue
   déjà les refus) — c'est ton canary.
4. Ensuite seulement, applique en prod avec horodatage (`rules-YYYYMMDD-HHmm-valide.json`).

## 4. Verrouiller les avis côté Worker (recommandé)

Le dossier `worker-direct/` ne contient pas les sources des Workers ; tu possèdes
`jobmarket-submit-review.ghislaintankat.workers.dev` (déployé). Pour exiger la mission
confirmée côté serveur, ajoute dans le Worker (après vérification de l'idToken, avant l'écriture) :

```js
const snap = await admin.database().ref('job_contacts/' + contactKey).get();
if (!snap.exists()) return json({ success: false, error: 'unknown_contact' }, 404);
if (!snap.val().workConfirmed) return json({ success: false, error: 'mission_not_confirmed' }, 409);
if (snap.val().contactUid !== callerUid) return json({ success: false, error: 'forbidden' }, 403);
```

(`callerUid` = uid décodé du `idToken` déjà vérifié par ton Worker.) Sans ça, le verrou
« avis après mission confirmée » n'existe que côté client — suffisant contre l'erreur,
pas contre un contournement volontaire.

## 5. Résumé

- Local = 2 chemins seulement. En ligne = **inconnu** ; suppose le pire tant que tu n'as pas exporté.
- Proposition complète livrée ici, non appliquée (c'est toi qui déploies les règles).
- Aucun déploiement, aucune donnée touchée par cet audit.
