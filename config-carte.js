/* ═══════════════════════════════════════════════════════════════════════════
   config-carte.js — LA CLÉ QUI ACTIVE LA CARTE GOOGLE
   -----------------------------------------------------------------------------
   C'EST LE SEUL FICHIER À MODIFIER. Colle ta clé entre les guillemets
   ci-dessous, dépose le fichier sur GitHub, et la carte devient EXACTEMENT
   celle de Google Maps : imagerie satellite, noms de rues, noms de quartiers
   et icônes des lieux.

   Sans clé : l'application garde la carte actuelle (Esri + noms
   d'OpenStreetMap). Rien ne casse, rien ne manque — c'est simplement moins
   détaillé.

   ─────────────────────────────────────────────────────────────────────────
   COMMENT OBTENIR LA CLÉ (5 minutes, Google l'offre)
   ─────────────────────────────────────────────────────────────────────────
   1. console.cloud.google.com → créer un projet (nom : JobMarket)
   2. « Facturation » → ajouter un moyen de paiement
      (Google offre 200 $ par mois ; 100 000 tuiles gratuites — de quoi
       couvrir très largement JobMarket. Utilisation normale : 0 F.)
   3. « API et services » → Bibliothèque → chercher « Map Tiles API »
      → ACTIVER
   4. « API et services » → Identifiants → Créer une clé API → copier
   5. RESTREINDRE LA CLÉ (indispensable, elle est publique) :
      • Restrictions relatives aux applications → Sites Web
        → ajouter : ghislaintankat-cyber.github.io/*
      • Restrictions relatives aux API → Map Tiles API uniquement
   6. Coller la clé ci-dessous, entre les guillemets.

   ─────────────────────────────────────────────────────────────────────────
   POURQUOI CETTE CLÉ N'EST PAS UN SECRET
   ─────────────────────────────────────────────────────────────────────────
   Une clé de carte est visible par nature : elle voyage dans le navigateur.
   Ce qui la protège, c'est la RESTRICTION par site web (point 5) : même si
   quelqu'un la copie, elle ne fonctionnera que sur ton adresse.
   ═══════════════════════════════════════════════════════════════════════════ */

/* ↓↓↓  COLLE TA CLÉ ICI, ENTRE LES GUILLEMETS  ↓↓↓ */
window.JMC_GOOGLE_KEY = "";

/* ═══════════════════════════════════════════════════════════════════════════
   ANALYSE ANONYME DE L'UTILISATION (optionnel) — CE FICHIER, POINT CLÉ
   ───────────────────────────────────────────────────────────────────────────
   Colle ton identifiant de mesure GA4 (G-XXXXXXXX) dans la ligne ci-dessous
   et dépose le fichier sur GitHub : à partir de ce moment, l'app enverra des
   événements ANONYMES (compte créé, annonce publiée, contact, paiement,
   avis) — aucun contenu de message, aucune photo, aucun numéro.
   ID mesure réel posé le 2026-12-01 : G-Y4P79GX6MK (propriété « Compte Google Ads »).
   Laisser la ligne vide désactiverait tout (zéro traceur chargé).
   Mesure documentée : confidentialite.html, section « 3 bis. Mesure d'audience ».
   Pour refuser de son côté, l'utilisateur fait :
   localStorage.jmc_analytics_opt_out = "1"
   ═══════════════════════════════════════════════════════════════════════════ */
window.JMC_GA_ID = "G-Y4P79GX6MK";

/* ANALYTICS : chargement du tag de façon autonome (aucun poids si vide) */
(function () {
  try {
    var id = String(window.JMC_GA_ID || "").trim();
    if (!/^G-[A-Z0-9]{4,}$/i.test(id)) return;                 // pas d'ID → rien n'est chargé
    if (localStorage.getItem("jmc_analytics_opt_out") === "1") return; // refus utilisateur
    var s = document.createElement("script");
    s.async = true;
    s.src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(id);
    document.head.appendChild(s);
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag("js", new Date());
    window.gtag("config", id, { anonymize_ip: true });
  } catch (e) {}
})();

/* Rien d'autre à modifier. */
