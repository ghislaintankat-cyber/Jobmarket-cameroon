// ===== Service Worker JobMarket Cameroon =====
// Fusionne DEUX rôles dans un seul fichier (nécessaire : un navigateur ne peut
// avoir qu'UN SEUL service worker actif par scope, donc sw.js et
// firebase-messaging-sw.js ne peuvent pas cohabiter proprement à la racine) :
//
// 1. Offline / cache (comme avant) :
//    - App shell : network-first, repli sur cache si hors-ligne
//    - Tuiles de carte (OSM + satellite Google) : cache-first avec limite d'entrées
//    - Firebase RTDB/Auth/Firestore + Cloudinary : jamais mis en cache (données fraîches)
//
// 2. Notifications push Firebase Cloud Messaging (ex firebase-messaging-sw.js)
//
// IMPORTANT : incrémentez CACHE_VERSION à chaque mise à jour de l'app.

/* ═══════════════════════════════════════════════════════════════════════════
   (20261027e) MODE « PUSH SEULEMENT » — POUR L'APPLICATION ANDROID

   Sur le WEB, les notifications de JobMarket passent par le **web push de
   Firebase** (`messaging.onBackgroundMessage` + clé VAPID) : elles n'ont donc
   besoin que d'un **service worker actif**.

   (20261029b) CORRECTION D'UNE AFFIRMATION FAUSSE ÉCRITE ICI.
   Ce commentaire disait « dans l'APK aussi, pas besoin de
   google-services.json ». C'est faux, et la mesure le prouve : une WebView
   Android n'expose NI `PushManager` NI `Notification` (vérifié sur un rapport
   réel d'app Capacitor : hasServiceWorker=true, hasPushManager=false,
   hasNotification=false). Le web push y est donc impossible quel que soit le
   code JS. Dans l'APK, la seule voie est le **push natif FCM**, qui exige
   `google-services.json` dans le projet Android et le greffon
   @capacitor/push-notifications. Ce service worker reste néanmoins enregistré
   en mode `pushOnly` : il assure le repli si un jour la WebView expose le web
   push, et il ne coûte aucun cache.

   Or dans l'APK, la coque avait désactivé le service worker pour éviter qu'un
   cache ne resserve l'ancienne version après une mise à jour. Résultat : les
   notifications étaient rendues impossibles — par notre propre code.

   Solution : le service worker accepte d'être enregistré avec `?pushOnly=1`.
   Dans ce mode il reçoit les messages et affiche les notifications, mais il
   **n'installe AUCUN cache** et **n'intercepte AUCUNE requête** : il ne peut
   donc jamais servir un fichier périmé. Le risque qui justifiait la
   désactivation disparaît, et les notifications redeviennent possibles.
   ═══════════════════════════════════════════════════════════════════════════ */
const MODE_PUSH_SEUL = (function () {
  try { return String(self.location.search || "").indexOf("pushOnly") >= 0; } catch (e) { return false; }
})();

// (20260907ai) LES BIBLIOTHÈQUES VIENNENT D'ABORD DE CE DÉPÔT.
// Le service worker allait les chercher sur www.gstatic.com à chaque
// démarrage : un nom de domaine à résoudre et une connexion TLS à négocier
// de plus, alors que les mêmes fichiers sont déjà servis avec la page
// (dossier vendor/, vague r) et déjà en cache. Sur MTN/Orange, c'est une à
// deux secondes gagnées, et surtout une chose de moins qui peut échouer.
// Le repli gstatic reste en place : si un fichier vendor/ manquait, le
// service worker continuerait de fonctionner exactement comme avant.
try {
  importScripts('./vendor/firebase-app-compat.js');
  importScripts('./vendor/firebase-messaging-compat.js');
} catch (e) {
  console.warn('SW: vendor/ indisponible, repli sur gstatic', e);
  importScripts('https://www.gstatic.com/firebasejs/9.23.0/firebase-app-compat.js');
  importScripts('https://www.gstatic.com/firebasejs/9.23.0/firebase-messaging-compat.js');
}

firebase.initializeApp({
  apiKey: "AIzaSyCR1Z6VlS5A7iPbUCoVm0AQcnkkUdsA0CE",
  authDomain: "jobmarketfuture.firebaseapp.com",
  databaseURL: "https://jobmarketfuture-default-rtdb.firebaseio.com",
  projectId: "jobmarketfuture",
  storageBucket: "jobmarketfuture.firebasestorage.app",
  messagingSenderId: "351669024349",
  appId: "1:351669024349:web:d4d4d08727ccc6012b7fb4"
});

const messaging = firebase.messaging();

// Libellés des boutons d'action de la notification, dans les 5 langues de
// l'app. Le titre/corps de la notif sont déjà traduits côté serveur (voir
// scripts/send*.js), mais CES boutons sont construits ici, dans le service
// worker, qui ne connaît la langue du destinataire que si le serveur la
// transmet explicitement dans le payload (voir data.lang plus bas).
// "view" = libellé par défaut (job). "viewMessage"/"viewQuote" = libellés
// spécifiques aux notifs de message / devis (voir data.type plus bas).
// (20260907f) notifReply / notifReplyHint / notifMarkRead ajoutés dans les 5
// langues : sans eux, les nouveaux boutons seraient tombés sur le repli
// français, y compris pour un utilisateur anglophone.
const ACTION_I18N = {
  fr: { view: '👀 Voir le job', viewMessage: '💬 Voir le message', viewQuote: '💰 Voir le devis', dismiss: 'Fermer', callAccept: '📞 Répondre', callDecline: '✕ Refuser',
        notifReply: '↩ Répondre', notifReplyHint: 'Votre réponse…', notifMarkRead: '✓ Lu', notifMute: '🔕 Muet' }, // (20260905f 4ᵉ)
  en: { view: '👀 View job', viewMessage: '💬 View message', viewQuote: '💰 View quote', dismiss: 'Dismiss', callAccept: '📞 Answer', callDecline: '✕ Decline',
        notifReply: '↩ Reply', notifReplyHint: 'Your reply…', notifMarkRead: '✓ Read', notifMute: '🔕 Mute' },
  it: { view: '👀 Vedi lavoro', viewMessage: '💬 Vedi messaggio', viewQuote: '💰 Vedi preventivo', dismiss: 'Chiudi',
        notifReply: '↩ Rispondi', notifReplyHint: 'La tua risposta…', notifMarkRead: '✓ Letto', notifMute: '🔕 Silenzia' },
  de: { view: '👀 Job ansehen', viewMessage: '💬 Nachricht ansehen', viewQuote: '💰 Angebot ansehen', dismiss: 'Schließen',
        notifReply: '↩ Antworten', notifReplyHint: 'Ihre Antwort…', notifMarkRead: '✓ Gelesen', notifMute: '🔕 Stumm' },
  zh: { view: '👀 查看工作', viewMessage: '💬 查看消息', viewQuote: '💰 查看报价', dismiss: '关闭',
        notifReply: '↩ 回复', notifReplyHint: '你的回复…', notifMarkRead: '✓ 已读', notifMute: '🔕 静音' }
};

// Choisit le libellé du bouton "voir" selon le type de notification.
function pickViewLabel(labels, type) {
  if (type === 'message' || type === 'message-admin') return labels.viewMessage;
  if (type === 'quote' || type === 'quote-admin') return labels.viewQuote;
  return labels.view;
}

// Notifications reçues quand l'app est fermée ou en arrière-plan.
// Le serveur (scripts/send*.js) envoie désormais un message
// "data-only" (sans champ "notification") : c'est volontaire, car un
// message contenant un champ "notification" peut être affiché
// automatiquement par le navigateur EN PLUS de cet appel manuel à
// showNotification, ce qui produisait des notifications en double.
messaging.onBackgroundMessage((payload) => {
  const data = payload.data || {};
  const title = data.title || 'JobMarket Cameroon';
  const actionLabels = ACTION_I18N[data.lang] || ACTION_I18N.fr;
  const type = data.type || 'job';

  // tag = identifiant unique du sujet : un retry serveur remplace la notif au
  // lieu de l'empiler. Selon le type : par thread (message), par devis
  // (quote), ou par job (défaut historique).
  let tag;
  if (type === 'message' || type === 'message-admin') {
    tag = data.threadId ? 'thread-' + data.threadId : undefined;
  } else if (type === 'call') { // (20260905f 4ᵉ) un seul sonnerie active par thread
    tag = data.threadId ? 'call-' + data.threadId : undefined;
  } else if (type === 'self-test') { // (20260906c) notification de test
    tag = 'self-test';
  } else if (type === 'missed-call') { // (20260905t 5ᵉ) appel manqué
    // tag distinct de l'appel en cours : la notif « appel manqué » ne doit
    // pas remplacer une sonnerie active, ni l'inverse.
    tag = data.threadId ? 'missed-' + data.threadId : undefined;
  } else if (type === 'quote' || type === 'quote-admin') {
    tag = data.quoteId ? 'quote-' + data.quoteId : undefined;
  } else {
    tag = data.jobId ? 'job-' + data.jobId : undefined;
  }

  const options = {
    body: data.body || '',
    icon: 'icon-192.png', // doit correspondre exactement à un fichier présent + référencé dans manifest.json
    badge: 'icon-192.png', // petite icône monochrome affichée dans la barre de notif Android
    // Photo du job en aperçu si le serveur en fournit une (uniquement pour les
    // notifs de job) — une notif avec image se remarque beaucoup plus.
    image: data.image || undefined,
    tag,
    // (20260907a) RYTHME DE VIBRATION SIGNATURE JobMarket.
    // Avant : [200,100,200], le motif générique de n'importe quelle appli.
    // Maintenant : trois impulsions courtes + une longue (« ta-ta-ta-TAA »),
    // qui reprend la mélodie de marque LA → DO# → MI → LA. L'utilisateur
    // reconnaît JobMarket AU TOUCHER, téléphone dans la poche.
    // Un appel garde un motif long et insistant : on ne doit pas confondre
    // « quelqu'un m'appelle » avec « j'ai reçu un message ».
    // (20260907o) l'appel vibre EXACTEMENT comme la sonnerie dans l'app :
    // même salve longue, pour qu'on reconnaisse « on m'appelle » sans regarder.
    /* (20261023e) UN APPEL DOIT S'ENTENDRE ET SE SENTIR LONGTEMPS.
       Retour terrain : « ça ne vibre pas pour longtemps ». Le motif ne
       durait que 2,6 s (600+250+600+250+900). Si le système coupe le
       service worker après une ou deux salves — ce qui arrive souvent
       écran éteint — il ne restait presque rien.
       On passe à 4,1 s par salve, et le nombre de salves passe de 3 à 6
       plus bas : même si le système ne nous en laisse que deux, la
       vibration dure plus de huit secondes au lieu de cinq. */
    vibrate: type === 'call' ? [1000, 300, 1000, 300, 1500] : [70, 80, 70, 80, 70, 80, 200],
    // (20260907o) un appel ne disparaît pas tout seul : il reste à l'écran
    // tant qu'on n'a pas répondu ou refusé, comme WhatsApp.
    requireInteraction: type === 'call',
    silent: false,
    /* Android : un message NOUVEAU (même sujet/tag) rejoue son + vibration
       au lieu de remplacer silencieusement la notif existante.
       (20261023e) ATTENTION : « renotify » n'a de sens QU'AVEC un « tag ».
       Sans tag, la combinaison est invalide et la notification peut être
       refusée ou affichée sans alerte sonore — c'est-à-dire exactement le
       symptôme observé (« le son ne sort pas »). On ne l'active donc que
       lorsqu'un tag existe. */
    renotify: !!tag,
    lang: data.lang || 'fr', // langue de la chrome de notification
    data,
    // Boutons d'action directement dans la notification : gagne un clic et
    // accélère la mise en contact.
    // (20260905f 4ᵉ) appel : boutons « Répondre » / « Refuser » (au lieu de
    // « Voir » / « Fermer ») — « Répondre » ouvre l'app et le watcher d'inbox
    // affiche l'écran d'appel entrant (sonnerie toujours en cours = ≤ 90 s).
    // (20260907f) ACTIONS RAPIDES SUR LES MESSAGES — modèle WhatsApp.
    // Avant : « Voir » / « Fermer ». Il fallait ouvrir l'application pour
    // répondre, même pour dire « ok j'arrive ». Un artisan sur un chantier
    // n'ouvre pas une application : il répond depuis la notification.
    // « Répondre » ouvre un champ de saisie DANS la notification (Android),
    // « Lu » retire le badge sans rien ouvrir.
    actions: type === 'call' ? [
      { action: 'accept', title: actionLabels.callAccept || '📞 Répondre' },
      { action: 'decline', title: actionLabels.callDecline || '✕ Refuser' }
    ] : (type === 'message' || type === 'new-message' || type === 'message-admin') ? [
      { action: 'reply', type: 'text', title: actionLabels.notifReply || '↩ Répondre',
        placeholder: actionLabels.notifReplyHint || 'Votre réponse…' },
      { action: 'markread', title: actionLabels.notifMarkRead || '✓ Lu' },
      // (20260907h) 3ᵉ action, comme WhatsApp (« Reply / Mark as read / Mute ») :
      // met la conversation en sourdine sans ouvrir l'application. Android
      // affiche au maximum 3 actions — on est exactement à la limite.
      { action: 'mute', title: actionLabels.notifMute || '🔕 Muet' }
    ] : [
      { action: 'view', title: pickViewLabel(actionLabels, type) },
      { action: 'dismiss', title: actionLabels.dismiss }
    ]
  };

  // (20260907o) UN APPEL DOIT SONNER, PAS FAIRE « BIP » UNE FOIS.
  // Retour terrain : « la notification de l'appel doit aussi vibrer et sonner
  // comme l'appel ». Une notification Android ne joue son son et sa vibration
  // QU'UNE SEULE FOIS. Pour obtenir une vraie sonnerie, il faut la réafficher
  // périodiquement : avec le même tag et renotify, chaque réaffichage rejoue
  // le son ET la vibration. On tient ~20 s (5 salves de 4 s), ce que le
  // système laisse vivre au service worker — au-delà il nous coupe de toute
  // façon. On s'arrête net dès que la notification a disparu (répondu,
  // refusé, ou balayée) : sinon on ferait sonner dans le vide.
  if (type === 'call') {
    event.waitUntil(sonnerCommeUnAppel(title, options, tag));
  } else {
    self.registration.showNotification(title, options).catch(() => {});
  }

  // On prévient aussi les fenêtres ouvertes : si l'app est à l'écran, elle
  // fait vibrer le téléphone et joue la sonnerie de marque elle-même.
  if (type === 'call') {
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((liste) => {
        liste.forEach((c) => {
          try { c.postMessage({ type: 'call-ring', threadId: data.threadId || null }); } catch (e) {}
        });
      }).catch(() => {})
    );
  }

  // Met à jour le badge sur l'icône de l'app (Chrome/Edge desktop, Android).
  if ('setAppBadge' in self.navigator) {
    self.navigator.setAppBadge().catch(() => {});
  }
});

// (20260907o) Réaffiche la notification d'appel toutes les 4 s pour que le
// téléphone sonne et vibre en continu, et s'arrête dès qu'elle n'est plus là.
/* (20261023e) 3 → 6 salves. Elles avaient été réduites à 3 parce que
   cinq étaient « pénibles » — mais le retour terrain dit maintenant
   l'inverse : la sonnerie s'arrête trop tôt et on manque l'appel.
   Six salves de 4 s, c'est 24 s de sonnerie : une durée de téléphone
   ordinaire (une sonnerie classique dure de 20 à 40 s). */
const CALL_RING_SALVES = 6;
const CALL_RING_INTERVALLE = 4000;

function sonnerCommeUnAppel(title, options, tag) {
  let salve = 0;
  const uneSalve = () => self.registration.showNotification(title, options).catch(() => {});
  const encore = () => {
    if (++salve >= CALL_RING_SALVES) return Promise.resolve();
    return new Promise((resoudre) => setTimeout(resoudre, CALL_RING_INTERVALLE))
      .then(() => {
        // l'utilisateur a répondu, refusé ou balayé : on se tait
        if (!tag || !self.registration.getNotifications) return uneSalve().then(encore);
        return self.registration.getNotifications({ tag }).then((liste) => {
          if (!liste || !liste.length) return;   // plus rien à l'écran : on arrête
          return uneSalve().then(encore);
        }).catch(() => uneSalve().then(encore));
      });
  };
  return uneSalve().then(encore);
}

// Au clic sur la notification : direction le bon écran selon le TYPE de notif.
//   - message  -> ouvre la conversation (#thread=<threadId>)
//   - quote    -> ouvre l'annonce concernée (#job=<jobId>)  [le devis y est rattaché]
//   - job (défaut) -> ouvre l'annonce (#job=<jobId>)  [comportement historique inchangé]
// Si un onglet de l'app est déjà ouvert, on le ramène au premier plan et on
// lui poste l'info (évite de recharger toute la page) ; sinon on ouvre un
// nouvel onglet directement sur le bon hash, qu'index.html/app.js sait
// interpréter au chargement.
// (20261002b) QUELLE FENÊTRE RÉVEILLER ?
// Depuis que la boutique (shalom-square.html) est servie à la même adresse
// que l'application, « une fenêtre dont l'adresse commence par la portée »
// ne suffit plus : si l'utilisateur avait laissé la boutique ouverte, le
// clic sur une notification de MESSAGE lui postait l'ordre (qu'elle ne sait
// pas traiter) et ramenait la BOUTIQUE au premier plan. Rien ne s'ouvrait,
// et il fallait aller chercher le message à la main.
// On ne retient donc que les fenêtres de l'application elle-même.
function estFenetreDeLApp(url) {
  if (!url || url.indexOf(self.registration.scope) !== 0) return false;
  const reste = url.slice(self.registration.scope.length).split(/[?#]/)[0];
  return reste === '' || reste === 'index.html';
}
function fenetreDeLApp(liste) {
  for (const client of liste) if (estFenetreDeLApp(client.url)) return client;
  return null;
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  // Clic sur "Fermer" : rien de plus à faire.
  if (event.action === 'dismiss') return;

  // (20260907f) RÉPONDRE / MARQUER COMME LU depuis la notification.
  // Le service worker n'est pas authentifié : il ne peut pas écrire dans
  // Firebase. Il délègue donc à l'application, exactement comme pour
  // « Refuser » un appel.
  //   • application ouverte  → on lui poste l'ordre, rien ne s'affiche ;
  //   • application fermée   → on l'ouvre avec la consigne dans l'adresse,
  //     elle l'exécute au démarrage. C'est le seul moyen sans authentifier
  //     le service worker.
  if (event.action === 'reply' || event.action === 'markread' || event.action === 'mute') {
    const dd = event.notification.data || {};
    const tid = dd.threadId || '';
    const texte = (event.reply || '').trim();
    if (event.action === 'reply' && !texte) return;   // champ laissé vide
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((liste) => {
        // (20261002b) uniquement une fenêtre de l'APPLICATION : la boutique
        // ne sait pas répondre à un message de JobMarket.
        const client = fenetreDeLApp(liste);
        if (client && 'postMessage' in client) {
          client.postMessage({
            type: event.action === 'reply' ? 'notif-reply'
                : event.action === 'mute' ? 'notif-mute' : 'notif-markread',
            threadId: tid, text: texte
          });
          return;   // surtout ne PAS ouvrir l'app : on répond sans quitter
        }
        // aucune fenêtre ouverte : on transmet par l'adresse
        const suffixe = event.action === 'reply'
          ? '#thread=' + encodeURIComponent(tid) + '&reply=' + encodeURIComponent(texte)
          : event.action === 'mute'
          ? '#thread=' + encodeURIComponent(tid) + '&mute=1'
          : '#thread=' + encodeURIComponent(tid) + '&markread=1';
        return self.clients.openWindow(self.registration.scope + suffixe);
      })
    );
    return;
  }

  // (20260905l 5ᵉ) BOUTON « REFUSER » D'UN APPEL — avant : on ne faisait
  // RIEN du tout. L'appelant continuait de sonner 90 SECONDES dans le vide,
  // puis lisait « Personne ne répond ». Refuser un appel n'avait donc
  // strictement aucun effet visible pour l'autre : le bouton était décoratif.
  // Maintenant : on prévient l'app ouverte (elle écrit l'état « declined »
  // sur le nœud d'appel, ce qui coupe la sonnerie de l'appelant tout de
  // suite). Si aucun onglet n'est ouvert, on ne peut pas écrire dans la base
  // depuis le service worker (pas d'authentification ici) : la sonnerie
  // expire alors normalement, comme avant.
  if (event.action === 'decline') {
    const dd = event.notification.data || {};
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
        for (const client of list) {
          if ('postMessage' in client) {
            client.postMessage({ type: 'call-decline', threadId: dd.threadId || null });
          }
        }
      }).catch(() => {})
    );
    return;
  }

  const d = event.notification.data || {};
  const type = d.type || 'job';
  const jobId = d.jobId;
  const threadId = d.threadId;
  const variant = d.variant;
  const variantParam = variant ? '&variant=' + encodeURIComponent(variant) : '';

  // Construit le hash de destination selon le type.
  // (20260905m 5ᵉ) APPLI FERMÉE + clic sur « Répondre » : on ajoute le
  // marqueur « &call=1 ». Avant, le lien d'un appel était IDENTIQUE à celui
  // d'un message : l'app rouvrait, affichait la conversation… et ne
  // décrochait JAMAIS. L'appelant continuait de sonner. Avec ce marqueur,
  // l'app sait qu'elle doit décrocher et non ouvrir un fil de discussion.
  let hashPart;
  // (20260905t 5ᵉ) « missed-call » ouvre la CONVERSATION (pour rappeler ou
  // écrire) — mais SANS « call=1 » : on ne décroche pas un appel terminé.
  if ((type === 'message' || type === 'message-admin' || type === 'call' || type === 'missed-call') && threadId) { // (20260905f 4ᵉ)
    hashPart = '#thread=' + encodeURIComponent(threadId) + '&src=push' + variantParam
      + (type === 'call' ? '&call=1' : '');
  } else if (jobId) {
    hashPart = '#job=' + jobId + '&src=push' + variantParam;
  } else {
    hashPart = '#src=push' + variantParam;
  }
  const targetUrl = self.registration.scope + hashPart;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      // (20261002b) On cherche une fenêtre de l'APPLICATION. Si seule la
      // boutique est ouverte, on n'essaie pas de lui parler : on ouvre
      // l'application sur le bon écran.
      const client = fenetreDeLApp(clientList);
      if (client && 'focus' in client) {
        // App déjà ouverte : on lui poste tout le contexte nécessaire pour
        // ouvrir le bon écran sans recharger.
        if ('postMessage' in client) {
          client.postMessage({
            type: 'open-notif',      // nouveau type générique
            notifType: type,         // 'message' | 'quote' | 'job' | ...
            jobId: jobId || null,
            threadId: threadId || null,
            variant: variant || null
          });
        }
        return client.focus();
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});

// ---------- Cache / offline ----------

// (2027-01-10) v442 : Messagerie — badge Messages sans compte fantôme + rejeu hors-ligne (badge ≠ boîte, unread réinitialisé à l’envoi)
// (2026-12-31) v441 : Référence Esri ajoutée sur la carte satellite (villes/régions, style hybride Google Maps) — Satellite/Rues, init et tuiles OSM inchangés
// (2026-12-26) v439 : app.js/index.html corrigés — page Compte par-dessus la sheet au tap verrouillé, filtre body remplacé par un voile nuit (plus de containing block), masquage des numéros pour visiteurs.
const CACHE_VERSION = 'v443'   // 2027-01-02 : OG description « inscription gratuite » (fin du faux « 100 % gratuit ») + copies badge « après vérification » (honest) [hérité 20261221] : flux sans compte corrigé — pas de sheet vide au tap « Mon Profil Pro », retour Android ferme la bonne couche. [hérité v437] 20261212 : Dashboard Admin et Assistant s'ouvrent (le # de leur lien declenchait un faux retour Android qui refermait la couche). [hérité] 20261210 : APK 5.45 (versionCode 73) + Shalom Square accessible au clavier ; index.html pointe sur JobMarket-5.45.apk. [hérité] 20261208 : contact-direct.js (contact par numéro). [hérité] 20261124c : la page Compte se ferme après une connexion réussie + rouverture auto de la messagerie ; connexions restreintes : OSM par défaut + pas de 2e couche de tuiles ; flou réduit sur mouvement réduit. [hérité v430] 20261124b : popups d'annonces construits à l'ouverture (pas 500 au démarrage) ; audio d'appel relit via jmcLireVideo. [hérité v429] 20261124a : surface distante toujours rendue (visibility), relances de lecture ; jobs lus immédiatement. [hérité v428] 20261123b : session restaurée à l'ouverture ; Google sans double ouverture ; Compte directement pour les actions réservées
const SHELL_CACHE = `jobmarket-shell-${CACHE_VERSION}`;
// (20260907u) LES CONTENUS NE SONT PLUS VERSIONNÉS.
// Défaut trouvé en relisant le code : les caches des tuiles de carte, des
// photos et des vidéos portaient le numéro de version du code. À CHAQUE mise
// à jour de l'application, leur nom changeait — le nettoyage d'activation les
// supprimait donc intégralement, et le téléphone retéléchargeait tout : la
// carte entière, toutes les photos d'annonces, toutes les vidéos du chat.
// Sur un forfait camerounais, à raison de plusieurs vagues par jour, cela
// coûtait très cher pour rien : une tuile de carte ou une photo d'annonce ne
// change pas parce que NOTRE code a changé.
// Seul le cache du CODE (SHELL) reste versionné — lui doit bien être renouvelé.
const TILE_CACHE = 'jobmarket-tiles';
/* 300 tuiles ≈ 12 Mo avec l'imagerie satellite d'Esri (~40 Ko/tuile), contre
   ~15 Ko pour un plan OSM. Mesuré : 400 tuiles satellite pesaient jusqu'à
   16 Mo sur l'appareil — beaucoup pour un téléphone d'entrée de gamme. */
/* (20261111c) 300 -> 600. Mesure d'origine : ~40 Ko/tuile satellite Esri, donc ~12 Mo pour 300. Passer à 600 double la zone de carte gardée hors ligne (~24 Mo) : c'est le prix d'un seul démarrage a froid, et cela evite de retelecharger la meme zone a chaque ouverture sur un forfait limite. Le plafond reste borne par la purge FIFO ci-dessous. */
const MAX_TILE_ENTRIES = 600;
const IMAGE_CACHE = 'jobmarket-images';
const MAX_IMAGE_ENTRIES = 250;
// (20260905v 5ᵉ) cache vidéo séparé : peu d'entrées (fichiers lourds)
const VIDEO_CACHE = 'jobmarket-videos';
const MAX_VIDEO_ENTRIES = 12;
// anciens noms (versionnés) : on récupère leur contenu une dernière fois
// avant de les supprimer, pour ne rien faire retélécharger lors du passage.
const PREFIXES_CONTENU = ['jobmarket-tiles-', 'jobmarket-images-', 'jobmarket-videos-'];

/* ══════════════════════════════════════════════════════════════════════
   (20261024a) LE SLOGAN EN LOCAL, MAIS SANS RETARDER LE DÉMARRAGE

   slogan.mp3 pèse 77 Ko. Il était préchargé au tout premier lancement,
   puis retiré (vague 20261002) pour ne pas alourdir l'ouverture. Ce
   choix a coûté plus qu'il ne rapportait : sans préchargement, le
   téléphone télécharge ET joue en même temps, le tampon se vide, et le
   slogan se coupe en plein milieu (« ça met pause, puis ça continue »).

   On le remet donc en cache — mais PAS dans SHELL_ASSETS : cette liste
   est attendue à l'installation, et y remettre 77 Ko retarderait
   l'activation du service worker. On le récupère en ARRIÈRE-PLAN, une
   fois tout installé, quand plus rien n'est urgent.
   ══════════════════════════════════════════════════════════════════════ */
/* (20261025p) lieux.js rejoint le préchauffage, PAS la liste bloquante :
   ce sont les noms écrits sur la carte satellite. Les tuiles de la carte ne
   sont pas mises en cache (ce serait des milliers d'images) : hors ligne, la
   carte est de toute façon vide. Inutile donc de retarder l'installation du
   service worker de 3 Ko pour ces noms — on les récupère juste après. */
/* ═══════════════════════════════════════════════════════════════════════════
   (20261026f) LE SLOGAN N'EST PLUS TÉLÉCHARGÉ À L'OUVERTURE
   -----------------------------------------------------------------------------
   Mesure du 26/10 : première ouverture de JobMarket = 595 Ko, dont
   **76 Ko pour slogan.mp3** — la sonnerie qui annonce un appel entrant.
        app.js 211 · slogan 76 · police 61 · index 48 · firebase 97 ·
        leaflet 42 · police 34 · chat 21 · reste 6
   76 Ko, c'est 13 % du poids pour un son que la grande majorité des visites
   n'entendront jamais : il ne sert qu'à la sonnerie d'un appel.

   Pourquoi il était préchargé (vague 20261024a) : GitHub Pages ne garde le
   cache HTTP que 10 minutes ; le slogan était donc retéléchargé et la
   sonnerie se coupait. Ce défaut est réel — mais il ne justifie pas de faire
   payer 76 Ko à chaque ouverture.

   Nouvelle règle : on préchauffe le slogan APRÈS 45 SECONDES d'utilisation
   réelle. Quelqu'un qui ouvre l'application pour consulter la carte et la
   referme ne paie rien. Quelqu'un qui reste — celui à qui on peut appeler —
   l'a en mémoire avant que le téléphone sonne.
   ═══════════════════════════════════════════════════════════════════════════ */
const PRECHAUFFAGE = [
  /* (20261029c) lieux.js est RETIRÉ : les noms écrits sur la carte viennent
     maintenant des tuiles du plan, et non plus d'une liste maison. Précharger
     un fichier que personne ne lit coûterait une requête pour rien. */
  './config-carte.js'  // < 1 Ko : clé de la carte Google (vide par défaut)
];
const PRECHAUFFAGE_DIFFERE = [ './slogan.mp3' ];  // 76 Ko : après 45 s, jamais à l'ouverture
const DELAI_PRECHAUFFAGE_MS = 45000;

async function prechaufferContenus() {
  try {
    const cache = await caches.open(SHELL_CACHE);
    for (const url of PRECHAUFFAGE) {
      try {
        if (await cache.match(url, { ignoreSearch: true })) continue;
        await cache.add(url);
      } catch (e) {}
    }
  } catch (e) {}
}

/* (20261026f) Les contenus lourds attendent 45 s. Un navigateur peut endormir
   le service worker : si le minuteur n'a pas pu s'exécuter, ce n'est pas
   grave — la sonnerie se chargera au premier appel, comme avant 20261024a. */
let prechauffageDiffereFait = false;
async function prechaufferDiffere() {
  if (prechauffageDiffereFait) return 0;
  prechauffageDiffereFait = true;
  let n = 0;
  try {
    const cache = await caches.open(SHELL_CACHE);
    for (const url of PRECHAUFFAGE_DIFFERE) {
      try {
        if (await cache.match(url, { ignoreSearch: true })) continue;
        await cache.add(url);
        n++;
      } catch (e) {}
    }
  } catch (e) {}
  return n;
}

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  // (20260907r) les bibliothèques servies depuis le dépôt : pré-cachées, donc
  // l'application démarre HORS LIGNE sans dépendre d'aucun serveur tiers.
  './vendor/leaflet.js',
  './vendor/leaflet.css',
  './vendor/firebase-app-compat.js',
  './vendor/firebase-auth-compat.js',
  './vendor/firebase-database-compat.js',
  './vendor/firebase-messaging-compat.js',
  './vendor/images/marker-icon.png',
  './vendor/images/marker-icon-2x.png',
  './vendor/images/marker-shadow.png',
  // (20260907q) slogan.mp3 N'EST PLUS préchargé : 77 Ko au tout premier
  // lancement, alors qu'il ne sert qu'au premier appel reçu. Il est mis en
  // cache automatiquement à sa première lecture (règle générale plus bas),
  // donc il fonctionne hors ligne dès le 2ᵉ appel.
  // (20260907aj) LES POLICES SONT SERVIES PAR CE DÉPÔT (voir index.html).
  // On préchargeait la feuille de style de Google ; elle n'est plus
  // demandée du tout. À la place, les deux fichiers réellement utilisés
  // par l'écran d'accueil — ils sont de toute façon téléchargés au
  // premier affichage, donc les mettre ici ne coûte rien de plus et
  // rend le texte correct même hors ligne.
  './vendor/fonts/dmsans-latin.woff2',
  // (20260907ai) NE SONT PLUS PRÉCHARGÉS : leaflet-routing-machine (css + js,
  // unpkg) et compressor.min.js (cdnjs). Même raisonnement que slogan.mp3
  // ci-dessus : l'itinéraire ne sert qu'au clic sur « itinéraire », et
  // compressor.min.js qu'à l'envoi d'une photo. Les deux étaient pourtant
  // téléchargés AU TOUT PREMIER LANCEMENT, pendant que la page se chargeait,
  // sur la même connexion. La règle générale plus bas les met en cache dès
  // leur première utilisation réelle : ils fonctionnent donc hors ligne
  // ensuite, exactement comme avant. Gain : ~19 Ko compressés et DEUX
  // domaines tiers (unpkg, cdnjs) en moins au premier démarrage.
  // (20260905b 4ᵉ) le CODE de l'app lui-même (avant : jamais pré-caché →
  // hors-ligne, app.js échouait et l'app ne démarrait pas)
  './app.js',
  './chat-widget.js',
  './contact-direct.js',   // (20261208) contact par numéro, façon WhatsApp
  './carte-satellite.js',   // (20261208) la carte s'ouvre en satellite
  // (20261002) SHALOM SQUARE N'EST PLUS PRÉ-CACHÉE — MESURE À L'APPUI.
  // Elle avait été ajoutée ici pour qu'elle démarre hors ligne même sans
  // avoir jamais été ouverte. Intention juste, prix très lourd :
  //   shalom-square.html = 382 Ko compressés.
  //   Premier lancement de JobMarket : 486 Ko → 868 Ko.
  // C'est-à-dire presque le double, pour une page que la plupart des
  // visiteurs n'ouvriront jamais — et cela annulait l'essentiel des
  // vagues ai, aj et al, faites pour répondre à « JobMarket met plus de
  // 5 minutes à charger ».
  // Ce qu'on garde : dès la PREMIÈRE ouverture de la boutique, la page est
  // mise en cache par la règle de navigation plus bas (toute réponse 200
  // y est rangée), et le repli de la vague am la ressert telle quelle hors
  // ligne. Donc : hors ligne, la boutique fonctionne dès qu'on l'a
  // ouverte une fois. Vérifié par un test de comportement, réseau coupé.
  // Pour revenir en arrière : remettre './shalom-square.html' dans cette
  // liste — une seule ligne.
  './favicon-32.png',
  // (20261002) SORTIS DU PRÉCHARGEMENT — 38 Ko compressés au premier
  // lancement pour des fichiers dont AUCUN ne sert au premier écran :
  //   trouver-artisan.html  3,6 Ko  page secondaire
  //   privee.html           3,7 Ko  page secondaire
  //   apple-touch-icon.png 10,2 Ko  icône iOS, lue seulement à l'ajout
  //                                 à l'écran d'accueil
  //   icon-512.png          7,5 Ko  icône d'installation
  //   icon-maskable-192     7,0 Ko  idem
  //   icon-maskable-512     5,7 Ko  idem
  // Même raisonnement que la vague ai : chacun est mis en cache à sa
  // première utilisation réelle (règle de navigation pour les pages,
  // règle générale pour les images). icon-192.png, elle, RESTE préchargée :
  // c'est l'icône des notifications, qui doivent marcher hors ligne.
  // (20260907ai) LES 5 SDK FIREBASE DE gstatic NE SONT PLUS PRÉCHARGÉS.
  // C'était un reste de l'époque où la page les chargeait depuis gstatic.
  // Depuis la vague r, la page charge ./vendor/firebase-*-compat.js — déjà
  // préchargés quelques lignes plus haut. On téléchargeait donc DEUX FOIS
  // les mêmes bibliothèques au premier lancement : une fois pour la page
  // (local), une fois pour le service worker (gstatic), sur la même
  // connexion, en même temps. Environ 110 Ko compressés pour rien, plus un
  // domaine tiers à résoudre. Pire : le module « app check » avait été
  // retiré de la page à la vague q parce qu'aucun code ne l'appelle — et il
  // continuait pourtant à être téléchargé ici.
  // Le hors-ligne n'y perd rien : ce sont les fichiers ./vendor/ que la page
  // demande, et ce sont eux qui sont en cache. Si jamais un fichier vendor
  // manquait, le repli onerror d'index.html irait chercher gstatic, et la
  // règle générale (cache-first tiers) le mettrait en cache à ce moment-là.
];

// (20260907aj) LES ADRESSES DE LA LISTE, EN ABSOLU.
// C'est le correctif d'un défaut qui rendait tout le préchargement inutile.
// La liste ci-dessus est écrite en relatif ('./app.js'). Le test du
// gestionnaire de requêtes, lui, comparait « SHELL_ASSETS.includes(req.url) »
// où req.url est TOUJOURS une adresse absolue
// (https://…/Jobmarket-cameroon/app.js). Cette comparaison était donc
// FAUSSE à tous les coups pour nos propres fichiers. Résultat : app.js,
// chat-widget.js, vendor/… étaient bien mis en cache, mais le cache
// n'était JAMAIS relu — hors ligne, l'application ne redémarrait pas.
// On résout donc chaque adresse une seule fois, au démarrage du worker.
// On garde l'adresse SANS paramètre (origine + chemin) : la page demande
// « app.js?v=20260907aj », le préchargement enregistre « app.js ». Comparer
// les adresses complètes raterait encore la cible.
const SHELL_URLS = new Set(
  SHELL_ASSETS.map((u) => {
    try { const a = new URL(u, self.location.href); return a.origin + a.pathname; } catch (e) { return u; }
  })
);

/* ══════════════════════════════════════════════════════════════════════
   (20261022c) LES FICHIERS IMMUABLES NE SONT PLUS RETÉLÉCHARGÉS

   MESURÉ AVANT CORRECTION : à chaque mise à jour, 265,6 Ko repartaient
   sur le câble alors qu'aucun de ces fichiers n'avait changé d'un octet
   (Leaflet, les quatre bibliothèques Firebase, les polices, les icônes).
   Soit 5,4 secondes perdues sur une 3G faible, À CHAQUE VAGUE, pour
   CHAQUE utilisateur.

   La cause : le cache du code s'appelle « jobmarket-shell-vNNN ». Au
   changement de version, l'ancien cache était supprimé sans être repris
   (seuls les caches de CONTENU étaient récupérés), puis le nouveau était
   rempli à neuf par le préchargement d'installation. Le numéro de
   version servait donc à purger au lieu de servir à renouveler.

   Les fichiers ci-dessous ne changent jamais : on les recopie de
   l'ancien cache vers le nouveau, et on ne les télécharge qu'une fois
   dans la vie de l'application. Le code de l'application, lui (index,
   app.js, chat-widget), continue d'être retéléchargé — c'est lui qui
   change.
   ══════════════════════════════════════════════════════════════════ */
const IMMUABLES = [/^\.\/vendor\//, /^\.\/icon-/, /^\.\/apple-touch-icon/, /^\.\/favicon-/, /^\.\/manifest\.json$/];
function estImmuable(u) {
  try { return IMMUABLES.some((r) => r.test(u)); } catch (e) { return false; }
}

/* Les mêmes, en adresse absolue, pour le gestionnaire de requêtes. */
const IMMUABLE_URLS = new Set(
  SHELL_ASSETS.filter(estImmuable).map((u) => {
    try { const a = new URL(u, self.location.href); return a.origin + a.pathname; } catch (e) { return u; }
  })
);

/* Recopie les fichiers immuables du dernier cache de code connu vers le
   nouveau. Aucun octet ne passe par le réseau : c'est une lecture
   locale. Renvoie le nombre d'entrées récupérées. */
async function heriterImmuables(cache) {
  let n = 0;
  try {
    const noms = (await caches.keys())
      .filter((k) => k.indexOf('jobmarket-shell-') === 0 && k !== SHELL_CACHE)
      .sort()
      .reverse();                       // le plus récent d'abord
    if (!noms.length) return 0;
    for (const u of SHELL_ASSETS) {
      if (!estImmuable(u)) continue;
      try {
        if (await cache.match(u, { ignoreSearch: true })) continue;
        for (const nom of noms) {
          const vieux = await caches.open(nom);
          const res = await vieux.match(u, { ignoreSearch: true });
          if (res) { await cache.put(u, res); n++; break; }
        }
      } catch (e) {}
    }
  } catch (e) {}
  return n;
}

// (20260907aj) Une seule version de chaque fichier du socle dans le cache.
// Comme la page demande « app.js?v=<version> », chaque mise à jour créerait
// une entrée de plus (700 Ko à chaque fois) si on ne rangeait pas derrière.
async function rangerSocle(cache, req) {
  try {
    const cible = new URL(req.url);
    for (const ancienne of await cache.keys()) {
      const a = new URL(ancienne.url);
      if (a.origin + a.pathname === cible.origin + cible.pathname && ancienne.url !== req.url) {
        await cache.delete(ancienne);
      }
    }
  } catch (e) {}
}

self.addEventListener('install', (event) => {
  /* (20261027e) mode push : rien à mettre en cache, on s'active tout de suite. */
  if (MODE_PUSH_SEUL) { try { self.skipWaiting(); } catch (e) {} return; }

  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      /* (20261022c) D'ABORD on récupère ce qu'on a déjà, ENSUITE on
         télécharge ce qui manque. Sans cette étape, le préchargement
         retéléchargeait les 265,6 Ko de bibliothèques à chaque vague. */
      const herites = await heriterImmuables(cache);
      if (herites) console.log('SW: ' + herites + ' fichier(s) immuable(s) récupérés, 0 octet téléchargé');
      for (const url of SHELL_ASSETS) {
        try {
          if (estImmuable(url) && (await cache.match(url, { ignoreSearch: true }))) continue;
          await cache.add(url);
        } catch (err) {
          console.warn('SW: échec mise en cache', url, err);
        }
      }
      await self.skipWaiting();
    })()
  );
});

// (20260907u) Reprend le contenu d'un ancien cache versionné dans le nouveau
// cache permanent, puis supprime l'ancien. Tout se passe sur l'appareil :
// aucun téléchargement, donc aucune donnée consommée.
async function recupererAncienCache(ancienNom, nouveauNom, ignorerAvecParametres) {
  try {
    const ancien = await caches.open(ancienNom);
    const nouveau = await caches.open(nouveauNom);
    const demandes = await ancien.keys();
    for (const req of demandes) {
      try {
        /* (20261022c) « app.js?v=20261022b » porte son numéro de version
           dans l'adresse : le recopier reviendrait à garder jusqu'à 700 Ko
           de code périmé dans le nouveau cache, pour une entrée que plus
           personne ne demandera. On ne recopie que les adresses sans
           paramètre, c'est-à-dire les fichiers réellement stables. */
        if (ignorerAvecParametres && req.url.indexOf('?') !== -1) continue;
        if (await nouveau.match(req)) continue;      // déjà présent
        const res = await ancien.match(req);
        if (res) await nouveau.put(req, res);
      } catch (e) {}
    }
  } catch (e) {}
}

function cacheContenuCible(nom) {
  if (nom.indexOf('jobmarket-tiles-') === 0) return TILE_CACHE;
  if (nom.indexOf('jobmarket-images-') === 0) return IMAGE_CACHE;
  if (nom.indexOf('jobmarket-videos-') === 0) return VIDEO_CACHE;
  return null;
}

self.addEventListener('activate', (event) => {
  /* (20261027e) mode push : aucun cache à gérer. */
  if (MODE_PUSH_SEUL) {
    event.waitUntil((async function () { try { await self.clients.claim(); } catch (e) {} })());
    return;
  }

  event.waitUntil(
    caches.keys().then(async (keys) => {
      const garder = [SHELL_CACHE, TILE_CACHE, IMAGE_CACHE, VIDEO_CACHE, PARTAGE_CACHE];
      for (const key of keys) {
        if (garder.indexOf(key) !== -1) continue;
        // ancien cache de CONTENU : on récupère avant de supprimer
        const cible = cacheContenuCible(key);
        if (cible) await recupererAncienCache(key, cible);
        /* (20261022c) filet de sécurité : si un fichier immuable n'avait
           pas pu être récupéré à l'installation, on le reprend ici avant
           de jeter l'ancien cache — plutôt que de le faire retélécharger. */
        else if (key.indexOf('jobmarket-shell-') === 0) await recupererAncienCache(key, SHELL_CACHE, true);
        try { await caches.delete(key); } catch (e) {}
      }
      try { await trimTileCache(); } catch (e) {}
      try { await trimImageCache(); } catch (e) {}
      try { await trimVideoCache(); } catch (e) {}
    }).then(() => self.clients.claim())
      /* (20261026f) à l'activation : seulement les contenus LÉGERS (lieux.js).
         Le slogan (76 Ko) attend 45 s — voir PRECHAUFFAGE_DIFFERE. */
      .then(() => { prechaufferContenus(); try { setTimeout(() => { prechaufferDiffere(); }, DELAI_PRECHAUFFAGE_MS); } catch (e) {} })
  );
});

/* ═══════════════════════════════════════════════════════════════════════════
   (20261026c) QUELLES TUILES SONT GARDÉES POUR LE HORS-LIGNE

   Défaut trouvé en relisant cette fonction : elle reconnaissait
   tile.openstreetmap.org et mt0-3.google.com. Or la vague 20261025j a changé
   de fournisseur pour sortir de Google (interdit) : le satellite vient
   maintenant de server.arcgisonline.com — un hôte QUE PERSONNE NE RECONNAISSAIT.
   Conséquence : les tuiles satellite, celles affichées par défaut, n'étaient
   jamais mises en cache. Hors ligne, la carte était vide, alors que le service
   worker savait le faire.

   On couvre donc les hôtes réellement utilisés :
     • server.arcgisonline.com  — images satellite (défaut)
     • *.tile.openstreetmap.org — le plan (bascule « style de carte »)
     • *.basemaps.cartocdn.com  — conservé : ce fournisseur a déjà servi, et
       le reconnaître ne coûte rien s'il revient un jour
   La règle Google est RETIRÉE : plus aucune tuile Google n'est demandée.
   Garder un hôte mort laissait croire que la carte était couverte.
   ═══════════════════════════════════════════════════════════════════════════ */
function isMapTile(url) {
  const h = url.hostname;
  return (
    h === 'server.arcgisonline.com' ||                  // satellite Esri
    h === 'services.arcgisonline.com' ||               // variante Esri
    h.endsWith('.arcgisonline.com') ||
    h.endsWith('tile.openstreetmap.org') ||            // plan OSM
    h.endsWith('basemaps.cartocdn.com')                // réserve
  );
}

function isFirebaseOrUploadCall(url) {
  return (
    url.hostname.includes('firebaseio.com') ||
    url.hostname.includes('firebaseapp.com') ||
    (url.hostname.includes('googleapis.com') && url.pathname.includes('identitytoolkit')) ||
    url.hostname.includes('firestore.googleapis.com') ||
    url.hostname.includes('cloudinary.com')
  );
}

// Images Cloudinary (annonces, portfolios, profils) : URLs déjà transformées
// (w_500,h_300,q_auto,f_auto...) donc stables et idempotentes — idéales pour
// un cache. Avant, elles passaient dans isFirebaseOrUploadCall et n'étaient
// JAMAIS mises en cache : chaque visite re-téléchargeait TOUTES les photos,
// un vrai poids sur 3G/4G. Mêmes URL = mêmes images, donc cache-first +
// revalidation silencieuse en arrière-plan (comme les tuiles de carte).
function isCloudinaryImage(url) {
  return url.hostname.includes('cloudinary.com') && url.pathname.includes('/upload/')
    && !url.pathname.includes('/video/upload/');
}

// (20260905v 5ᵉ) VIDÉOS : conservées après le 1er téléchargement (façon
// WhatsApp). Avant : elles n'étaient PAS mises en cache — chaque ouverture
// la retéléchargeait entièrement, coûteux en données et très lent en 3G.
// Retour terrain : « quand tu reçois une vidéo tu dois d'abord la
// télécharger, puis pouvoir la revoir sans la recharger ».
function isCloudinaryVideo(url) {
  return url.hostname.includes('cloudinary.com') && url.pathname.includes('/video/upload/');
}

async function trimVideoCache() {
  const cache = await caches.open(VIDEO_CACHE);
  const keys = await cache.keys();
  if (keys.length > MAX_VIDEO_ENTRIES) {
    for (let i = 0; i < keys.length - MAX_VIDEO_ENTRIES; i++) {
      try { await cache.delete(keys[i]); } catch (e) {}
    }
  }
}

async function trimTileCache() {
  const cache = await caches.open(TILE_CACHE);
  const keys = await cache.keys();
  /* (20261026c) On supprime JUSQU'À repasser sous la limite.
     Avant : une seule entrée par appel. Si le cache était très au-dessus du
     plafond (plafond abaissé, grosse session), il le restait — et chaque
     nouvelle tuile en supprimait une seule, sans jamais revenir dans le
     budget. Les tuiles satellite d'Esri pèsent ~40 Ko : le dépassement
     coûtait des dizaines de mégaoctets sur le téléphone. */
  if (keys.length <= MAX_TILE_ENTRIES) return 0;
  const aSupprimer = keys.length - Math.floor(MAX_TILE_ENTRIES * 0.9);
  for (let i = 0; i < aSupprimer && i < keys.length; i++) {
    try { await cache.delete(keys[i]); } catch (e) {}
  }
  return aSupprimer;
}

async function trimImageCache() {
  const cache = await caches.open(IMAGE_CACHE);
  const keys = await cache.keys();
  if (keys.length <= MAX_IMAGE_ENTRIES) return 0;   // (20261026c) idem tuiles
  const aSupprimer = keys.length - Math.floor(MAX_IMAGE_ENTRIES * 0.9);
  for (let i = 0; i < aSupprimer && i < keys.length; i++) {
    try { await cache.delete(keys[i]); } catch (e) {}
  }
  return aSupprimer;
}

// (20260907aa) PARTAGE VERS JOBMARKET — « Partager » d'Android
// L'utilisateur prend une photo de son problème (robinet, prise, mur), fait
// « Partager » et choisit JobMarket. Android envoie alors une requête POST
// avec la photo. Une page web ne peut pas la recevoir directement : c'est le
// service worker qui l'intercepte, la met de côté, et renvoie l'application
// sur « ?partage=1 ». L'application ira chercher le contenu au démarrage.
const PARTAGE_CACHE = 'jobmarket-partage';
const PARTAGE_URL = './__partage__';

async function recevoirPartage(req) {
  try {
    const form = await req.formData();
    const texte = [form.get('titre'), form.get('texte'), form.get('lien')]
      .filter(x => x && String(x).trim()).join(' ').trim();
    const fichiers = form.getAll('photos').filter(f => f && f.size);
    const cache = await caches.open(PARTAGE_CACHE);
    // le texte d'abord (toujours présent, même sans photo)
    await cache.put(PARTAGE_URL, new Response(JSON.stringify({
      texte: texte, nbPhotos: fichiers.length, ts: Date.now()
    }), { headers: { 'Content-Type': 'application/json' } }));
    // puis chaque photo, sous une adresse numérotée
    for (let i = 0; i < fichiers.length && i < 4; i++) {
      try {
        await cache.put(PARTAGE_URL + '-' + i, new Response(fichiers[i], {
          headers: { 'Content-Type': fichiers[i].type || 'image/jpeg' }
        }));
      } catch (e) {}
    }
  } catch (e) {
    // partage illisible : on ouvre quand même l'application, sans contenu
  }
  return Response.redirect('./?partage=1', 303);
}

self.addEventListener('fetch', (event) => {
  /* (20261027e) mode push : on NE touche À AUCUNE requête. C'est la garantie
     qu'aucun fichier périmé ne sera jamais servi depuis l'application. */
  if (MODE_PUSH_SEUL) return;

  const req = event.request;

  // (20260907aa) le partage arrive en POST : on le traite AVANT le filtre GET
  if (req.method === 'POST') {
    try {
      const u = new URL(req.url);
      if (u.searchParams.has('partage')) {
        event.respondWith(recevoirPartage(req));
        return;
      }
    } catch (e) {}
  }

  if (req.method !== 'GET') return;
  if (req.url.startsWith('blob:') || req.url.startsWith('data:')) return;

  const url = new URL(req.url);

  // (20261124c) L’APK 5.44 est hébergée sur ce site pour un téléchargement
  // direct : ni interception, ni cache (5,2 Mo — la radio a mieux à faire).
  if (url.pathname.endsWith('.apk')) return;

  // (20260905v 5ᵉ) VIDÉOS DU CHAT — téléchargées UNE FOIS, puis relues
  // depuis l'appareil (comportement WhatsApp).
  // Subtilité importante : le lecteur vidéo demande le fichier par MORCEAUX
  // (en-tête « Range »), et la réponse est alors un 206 « contenu partiel ».
  // Mettre un morceau en cache condamnerait la vidéo (on resservirait
  // toujours le même fragment). On ne met donc en cache QUE la réponse
  // COMPLÈTE (200), et on ne sert le cache que pour une demande entière.
  if (isCloudinaryVideo(url)) {
    const hasRange = req.headers && req.headers.get && req.headers.get('range');
    if (hasRange) return; // morceau : on laisse passer vers le réseau, sans cache
    event.respondWith(
      caches.open(VIDEO_CACHE).then(async (cache) => {
        let cached = await cache.match(req);
        if (cached) {
          // Même garde anti-corruption que pour les images : une copie vide
          // ou tronquée resterait servie à vie.
          let bad = !cached.ok || cached.status !== 200 || cached.type === 'opaque';
          if (!bad) {
            try {
              const b = await cached.clone().blob();
              if (!b || b.size < 1000) bad = true;
            } catch (e) { bad = true; }
          }
          if (bad) { try { await cache.delete(req); } catch (e) {} cached = null; }
        }
        if (cached) return cached; // déjà téléchargée : lecture immédiate
        try {
          const res = await fetch(req);
          if (res && res.ok && res.status === 200 && res.type !== 'opaque') {
            cache.put(req, res.clone()); trimVideoCache();
          }
          return res;
        } catch (err) {
          return new Response('', { status: 504, statusText: 'Vidéo indisponible hors-ligne' });
        }
      })
    );
    return;
  }

  if (isCloudinaryImage(url)) {
    event.respondWith(
      caches.open(IMAGE_CACHE).then(async (cache) => {
        let cached = await cache.match(req);
        if (cached) {
          // (20260905b 5ᵉ) RETOUR TERRAIN « images figées » (wifi ET 3G) :
          // une copie en cache pouvait être VIDE ou PARTIELLE (coupure
          // pendant le téléchargement, réponse opaque/0 octet). L'ancien
          // contrôle ne testait que la lisibilité du corps (.blob() réussit
          // sur un corps VIDE) → l'image cassée était servie indéfiniment
          // pour cette URL, quelle que soit la qualité du réseau. C'est ça
          // qui « figeait » les images tant que le cache n'était pas vidé.
          // Maintenant : on valide aussi le TYPE et la TAILLE du corps.
          let bad = !cached.ok || cached.status !== 200 || cached.type === 'opaque';
          if (!bad) {
            try {
              const b = await cached.clone().blob();
              // une vraie image fait forcément plus de quelques octets
              if (!b || b.size < 100) bad = true;
              else if (b.type && b.type.indexOf('image') === -1) bad = true;
            } catch (e) { bad = true; }
          }
          if (bad) { try { await cache.delete(req); } catch (e) {} cached = null; }
        }
        if (cached) {
          // Déjà en cache (et valide) : réponse immédiate + revalidation
          // silencieuse en arrière-plan (l'image peut évoluer — ex : nouvelle photo).
          fetch(req).then((res) => {
            if (res && res.ok && res.status === 200 && res.type !== 'opaque') { try{cache.put(req, res.clone()); trimImageCache();}catch(e){} }
          }).catch(() => {});
          return cached;
        }
        // Pas encore en cache : réseau. On ne met en cache QUE des réponses
        // complètes et non opaques (une réponse partielle mise en cache
        // condamnerait l'URL).
        try {
          const res = await fetch(req);
          if (res && res.ok && res.status === 200 && res.type !== 'opaque') { try{cache.put(req, res.clone()); trimImageCache();}catch(e){} }
          return res;
        } catch (err) {
          // (20260905b 5ᵉ) 504 avec corps vide : l'<img> déclenche son
          // onerror → l'app affiche « ↻ Réessayer » (vague a) au lieu d'un
          // cadre vide silencieux. Cette réponse n'est JAMAIS mise en cache.
          return new Response('', { status: 504, statusText: 'Image indisponible hors-ligne' });
        }
      })
    );
    return;
  }

  if (isFirebaseOrUploadCall(url)) return;

  if (isMapTile(url)) {
    event.respondWith(
      caches.open(TILE_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) {
          // On a déjà cette tuile : on la sert immédiatement, et on tente une
          // mise à jour silencieuse en arrière-plan (sans bloquer la réponse).
          fetch(req).then((res) => {
            if (res && res.ok) { try{cache.put(req, res.clone()); trimTileCache();}catch(e){} }
          }).catch(() => {});
          return cached;
        }
        // Pas encore en cache : il faut attendre le réseau. Si le réseau
        // échoue (bloqué, hors-ligne...), on renvoie une réponse vide plutôt
        // que undefined, sinon le navigateur lève une erreur "unexpected error".
        try {
          const res = await fetch(req);
          if (res && res.ok) { try{cache.put(req, res.clone()); trimTileCache();}catch(e){} }
          return res;
        } catch (err) {
          return new Response('', { status: 504, statusText: 'Tuile indisponible hors-ligne' });
        }
      })
    );
    return;
  }

  /* (20261024a) les contenus préchauffés (le slogan) : servis depuis le
     cache. Sans cette règle, ils retomberaient sur le cache HTTP du
     navigateur — or GitHub Pages ne le garde que 10 minutes
     (« cache-control: max-age=600 », mesuré). Passé ce délai, le fichier
     était retéléchargé, d'où la coupure qui revenait. */
  if (url.origin === self.location.origin &&
      PRECHAUFFAGE.concat(PRECHAUFFAGE_DIFFERE).some((u) => { try { const a = new URL(u, self.location.href); return a.pathname === url.pathname; } catch (e) { return false; } })) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then((deja) => deja || fetch(req).then((res) => {
        if (res && res.ok) { caches.open(SHELL_CACHE).then((c) => c.put(req, res.clone())); }
        return res;
      }).catch(() => new Response('', { status: 504 })))
    );
    return;
  }

  /* (20261029i) routes.js : les grands axes des 12 villes.
     (20260729a) routes-cameroun.js : le réseau trunk/primary national,
     chargé seulement quand l'utilisateur sort des villes connues.
     (20261029k) lieux-osm.js : les lieux réels (135 Ko).
     Les couches sont chargées APRÈS le premier écran (voir jmcChargerRoutes
     et jmcChargerLieuxOsm dans app.js), donc hors du socle de démarrage.

     Pourquoi les garder malgré tout : GitHub Pages ne garde son cache HTTP que
     10 minutes (mesuré). Sans cette règle, les tracés jaunes et les icônes de
     lieux disparaîtraient au bout de dix minutes d'utilisation hors-ligne.
     Hors-ligne SANS cache : on renvoie un fichier VIDE mais valide, pour que la
     carte reste utilisable au lieu de lever une erreur de script. */
  /* (20261030c) itineraire.js rejoint la même règle : chargé au premier clic
     sur « Itinéraire », il doit survivre à une coupure réseau — c'est
     justement dehors, sur la route, qu'on demande son chemin. */
  if (url.origin === self.location.origin &&
      (/\/routes\.js$/.test(url.pathname) || /\/routes-cameroun\.js$/.test(url.pathname)
       || /\/lieux-osm\.js$/.test(url.pathname) || /\/lieux-restos\.js$/.test(url.pathname) || /\/lieux-autres\.js$/.test(url.pathname) || /\/lieux-villes\.js$/.test(url.pathname) || /\/itineraire\.js$/.test(url.pathname))) {
    const vide = /lieux-osm/.test(url.pathname)
      ? 'window.JMC_LIEUX_OSM=window.JMC_LIEUX_OSM||[];'
      : /lieux-restos/.test(url.pathname)
      ? 'window.JMC_LIEUX_RESTO=window.JMC_LIEUX_RESTO||[];'
      : /lieux-autres/.test(url.pathname)
      ? 'window.JMC_LIEUX_AUTRES=window.JMC_LIEUX_AUTRES||[];'
      : /lieux-villes/.test(url.pathname)
      ? 'window.JMC_LIEUX_VILLES=window.JMC_LIEUX_VILLES||[];'
      : /itineraire/.test(url.pathname)
        ? '/* itineraire.js indisponible hors-ligne : drawRoute retombe sur le vol d\'oiseau */'
        : /routes-cameroun/.test(url.pathname)
          ? 'window.JMC_ROUTES_NATIONALES=window.JMC_ROUTES_NATIONALES||[];'
          : 'window.JMC_ROUTES=window.JMC_ROUTES||[];';
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then((deja) => deja || fetch(req).then((res) => {
        if (res && res.ok) { caches.open(SHELL_CACHE).then((c) => c.put(req, res.clone())).catch(() => {}); }
        return res;
      }).catch(() => new Response(vide, {
        status: 200, headers: { 'Content-Type': 'text/javascript; charset=utf-8' }
      })))
    );
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then((res) => {
        // (20260905x 5ᵉ) NE JAMAIS METTRE EN CACHE UNE PAGE D'ERREUR.
        // Avant : toute réponse était mise en cache, y compris un 404. Si une
        // page était ouverte AVANT d'être publiée sur GitHub, le 404 restait
        // en mémoire et était resservi À VIE — même une fois le fichier en
        // ligne. Symptôme vécu : « ça montre toujours 404 » alors que le
        // fichier est bien sur GitHub.
        if (res && res.ok && res.status === 200) {
          caches.open(SHELL_CACHE).then((cache) => cache.put(req, res.clone())).catch(() => {});
        }
        return res;
      // (20260907am) HORS LIGNE : D'ABORD LA PAGE DEMANDÉE.
      // Avant : toute navigation ratée retombait sur index.html. Depuis
      // que le site a plusieurs pages (shalom-square.html, privee.html,
      // trouver-artisan.html), ouvrir Vendora sans réseau affichait
      // JobMarket — déroutant. On cherche donc d'abord la page demandée
      // dans le cache ; index.html ne sert que de dernier recours.
      }).catch(async () => (await caches.match(req, { ignoreSearch: true })) || caches.match('./index.html'))
    );
    return;
  }

  // (20260907aj) LES FICHIERS DE L'APPLICATION : réseau d'abord, cache en
  // secours. Même politique que la page elle-même — en ligne on a toujours
  // la dernière version, hors ligne l'application démarre quand même.
  // « ignoreSearch » est indispensable : la page demande « app.js?v=… », le
  // cache contient « app.js ».
  /* (20261022c) Un fichier immuable n'a PAS BESOIN du réseau : celui qui
     est en cache est, par définition, le bon. On le sert directement.
     Avant, ces fichiers partaient en « réseau d'abord » : chaque ouverture
     de l'application attendait une réponse du serveur pour 265,6 Ko qui
     n'avaient pas changé depuis des mois — et sur une connexion hésitante,
     c'était l'écran de démarrage qui restait bloqué. */
  if (url.origin === self.location.origin && IMMUABLE_URLS.has(url.origin + url.pathname)) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then((deja) => deja || fetch(req).then((res) => {
        if (res && res.ok && res.status === 200) {
          caches.open(SHELL_CACHE).then((cache) => cache.put(req, res.clone())).catch(() => {});
        }
        return res;
      }).catch(() => caches.match(req, { ignoreSearch: true })))
    );
    return;
  }

  if (url.origin === self.location.origin && SHELL_URLS.has(url.origin + url.pathname)) {
    event.respondWith(
      fetch(req).then((res) => {
        /* (20261212) LE CLONE EST FAIT ICI, TOUT DE SUITE.
           Avant, il etait fait dans le .then() de caches.open() : entre-temps
           la reponse pouvait deja avoir ete lue par la page, et le navigateur
           levait « Failed to execute 'clone' on 'Response': Response body is
           already used » (erreur vue dans la console). Consequence : le
           fichier n'etait pas mis en cache et devait etre retelecharge.
           On clone donc avant la moindre attente, et on protege le tout. */
        if (res && res.ok && res.status === 200) {
          let copie = null;
          try { copie = res.clone(); } catch (e) { copie = null; }
          if (copie) {
            caches.open(SHELL_CACHE).then((cache) => {
              try { cache.put(req, copie); } catch (e) {}
              rangerSocle(cache, req);
            }).catch(() => {});
          }
        }
        return res;
      }).catch(() => caches.match(req, { ignoreSearch: true }))
    );
    return;
  }

  if (url.origin !== self.location.origin) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req).then((res) => {
        // même garde : une erreur ne doit jamais être conservée
        if (res && res.ok && res.status === 200) caches.open(SHELL_CACHE).then((cache) => cache.put(req, res.clone())).catch(() => {});
        return res;
      }))
    );
    return;
  }
});
