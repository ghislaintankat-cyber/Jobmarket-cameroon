# Relance des abonnements PRO — ce qui existe, ce qui manque, comment le brancher

Date : 2026-11-10 · Référence : build 20261124c

## 1. Déjà livré dans l'app (client-side, aucune action serveur)

- **Avertissement ≤ 3 jours** sur la fiche PRO (`proExpiringLine` + toast quotidien
  `proExpiringToast`, anti-répétition via `localStorage.proExpWarn`).
- **Bouton « renvoyer »** : cliquer sur « ⭐ PRO actif jusqu'au {x} (renouveler) »
  relance déjà le paiement `startPayment("pro_month")` (NotchPay MoMo/OM).
- **Admin → « ⚠️ À relancer (≤ 7 jours) »** (`renderAdminRenewalRadar`) : liste les
  comptes PRO qui expirent, avec relance manuelle côté support.

## 2. Ce qui manque (fonction serveur)

1. **Relance automatique AVANT expiration** (push FCM J-3 / J-1) :
   - cron Cloudflare Worker (comme ton `jobmarket-direct-notify`) déclenché 1×/jour ;
   - il lit `profiles` où `isPro == true` et `proUntil ∈ [now, now+4j]` ;
   - pour chaque uid : lit `notificationTokens[_v2]/<uid>` et envoie la notification
     (« Ton PRO expire le {date} — renouvelle en 1 tap »).
   - Variables : réutiliser le même `FCM_SERVER_KEY` / service account que le worker
     de notifications existant. Le code client n'a RIEN à changer.
2. **Récurrence réelle (auto-prélèvement mensuel)** :
   - NotchPay propose (selon ton offre) des *plans* d'abonnement ou un mandat
     Mobile Money. **JobMarket ne peut pas auto-débiter un compte MoMo sans mandat
     opérateur** : c'est NotchPay qui porte ce risque, pas l'app.
   - Action : contacter NotchPay (contact@notchpay.co) et demander si ton compte
     peut créer un *plan* d'abonnement récurrent pour `pro_month`, et quel webhook
     signe les renouvellements pour activer `proUntil += 30j` automatiquement.
   - Tant que ce n'est pas confirmé, le flux honnête reste : relance J-3 (app) +
     relance manuelle (admin) — ce qui est en place.

## 3. Esquisse du cron (à adapter à TON worker de notifications — non déployée)

```js
// addEventListener("scheduled", ...) dans jobmarket-direct-notify (ou un worker dédié)
export default {
  async scheduled(event, env, ctx) {
    const rtdb = (path) =>
      fetch(`https://jobmarketfuture-default-rtdb.firebaseio.com/${path}.json?auth=${env.RTDB_READ_TOKEN}`)
        .then((r) => r.json());
    const profiles = await rtdb("profiles");
    const now = Date.now(), J3 = 3 * 864e5;
    for (const [uid, p] of Object.entries(profiles || {})) {
      if (!p || !p.isPro || !p.proUntil) continue;
      const left = p.proUntil - now;
      if (left > 0 && left <= J3 && !p.relanceJ3SentAt || (p.relanceJ3SentAt && now - p.relanceJ3SentAt > 864e5)) {
        // 1) lire le token FCM du uid, 2) envoyer via FCM, 3) écrire relanceJ3SentAt
      }
    }
  },
};
```

> Volontairement NON déposé dans `worker-direct/` : chaque ligne dépend des
> identifiants (RTDB_READ_TOKEN vs service account, FCM server key) qui sont chez toi.
> Déposer un cron à moitié câblé créerait des envois en double.

## 4. Décision produit à prendre

- [ ] NotchPay : demander l'offre *plans/abonnement* → récurrence vraie, 0 friction.
- [ ] Sinon : garder relance J-3 auto (worker) + relance manuelle admin (déjà là)
      → revenu récurrent *assisté*, pas automatisé.
- [ ] Envisager une année PRO à tarif réduit (12 mois, 10× le mensuel) pour verrouiller la LTV.
