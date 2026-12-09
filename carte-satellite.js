/* ═══════════════════════════════════════════════════════════════════════════
   carte-satellite.js — LA CARTE S'OUVRE EN SATELLITE
   ---------------------------------------------------------------------------
   POURQUOI CE FICHIER EXISTE

   Dans app.js, la couche choisie au démarrage est écrite ainsi :

       currentMapStyle = jmcConnexionRestreinte ? "street" : "satellite"

   et jmcConnexionRestreinte vaut vrai dès que le téléphone annonce :
     • navigator.connection.saveData  (mode « économiseur de données »)
     • ou effectiveType = slow-2g / 2g / 3g

   Au Cameroun, beaucoup de téléphones sont en 3G, ou ont l'économiseur de
   données activé. Ces utilisateurs voyaient donc la carte « rues »
   (OpenStreetMap) et jamais le satellite. Le réglage n'étant pas mémorisé,
   chaque nouvelle ouverture repartait en rues.

   CE QUE FAIT CE FICHIER
   À l'ouverture, il force UNE fois la vue satellite, quel que soit l'état de
   la connexion. Ensuite il ne touche plus à rien : le bouton
   « Satellite / Rues » de l'application reste maître du choix, et si
   l'utilisateur repasse en rues, on ne le contredit pas.

   COMMENT, SANS TOUCHER app.js

   Deux pièges rencontrés pendant la mise au point, tous deux évités ici :

   1. `window.map` N'EST PAS la carte Leaflet. app.js écrit
      `const map = L.map("map", …)` : un `const` de portée script n'est pas
      une propriété de window. Et `window.map` existe quand même, parce que
      le navigateur expose tout élément `id="map"` sous ce nom — c'est donc
      la <div>, pas la carte. On ne s'en sert pas.

   2. On ne peut donc pas lire `currentMapStyle` (variable `let` locale) ni
      interroger la carte. On regarde ce qui est RÉELLEMENT affiché : les
      tuiles chargées dans le DOM. C'est la seule vérité qui compte.

   Méthode retenue :
     • on attend que des tuiles soient posées ;
     • on lit leur adresse : « World_Imagery » (Esri) ou « tile.googleapis »
       (Google) = satellite ; « tile.openstreetmap.org » = rues ;
     • si ce sont des tuiles de rues, on appelle UNE fois window.toggleMapStyle()
       — la fonction de bascule d'app.js, qui est bien globale (déclaration
       `function`, contrairement à `map`) ;
     • on vérifie le résultat dans le DOM. En cas d'échec on réessaie au
       maximum 2 fois, jamais plus : aucun risque de faire clignoter la carte
       ni d'empiler des messages à l'écran.
   ═══════════════════════════════════════════════════════════════════════════ */

(function () {
  "use strict";
  if (window.__jmcSatelliteParDefaut) return;      // déjà installé
  window.__jmcSatelliteParDefaut = true;

  var VERSION = "20261208b";
  window.jmcVersionSatellite = VERSION;

  var FAIT = false;
  var bascules = 0;              // nombre d'appels à toggleMapStyle
  var MAX_BASCULES = 3;          // on n'insiste pas au-delà
  var essais = 0;
  var ESSAIS_MAX = 160;          // 160 × 250 ms = 40 s d'attente patiente

  function log() {
    try { console.log.apply(console, ["[satellite]"].concat([].slice.call(arguments))); } catch (e) {}
  }

  /* Ce qui est réellement affiché, lu dans le DOM (tuiles chargées). */
  function styleAffiche() {
    var imgs;
    try { imgs = document.querySelectorAll(".leaflet-tile-pane img"); } catch (e) { return null; }
    if (!imgs || !imgs.length) return null;        // carte pas encore prête

    var satellite = false, rues = false;
    for (var i = 0; i < imgs.length; i++) {
      var src = "";
      try { src = String(imgs[i].currentSrc || imgs[i].src || ""); } catch (e) { src = ""; }
      if (!src) continue;
      if (src.indexOf("World_Imagery") !== -1 || src.indexOf("tile.googleapis") !== -1) satellite = true;
      else if (src.indexOf("openstreetmap.org") !== -1) rues = true;
    }
    if (satellite && !rues) return "satellite";
    if (rues && !satellite) return "street";
    if (satellite && rues) return "mixte";         // transition pendant la bascule
    return null;                                    // tuiles d'une autre nature
  }

  function basculer() {
    if (typeof window.toggleMapStyle !== "function") return false;
    if (bascules >= MAX_BASCULES) return false;
    bascules++;
    try {
      window.toggleMapStyle();
      log("bascule", bascules, "demandée");
      return true;
    } catch (e) {
      log("bascule impossible :", e && e.message);
      return false;
    }
  }

  function tour() {
    if (FAIT) return;

    var style = styleAffiche();

    if (style === "satellite") {
      FAIT = true;
      log("déjà en satellite, rien à faire");
      return;
    }

    if (style === "street" || style === "mixte") {
      /* "mixte" = des tuiles des deux couches : la bascule est en cours,
         on laisse finir au lieu d'en relancer une. */
      if (style === "street") basculer();
      else if (bascules === 0) basculer();
      if (bascules >= MAX_BASCULES && style === "street") {
        FAIT = true;
        log("abandon : la bascule reste sans effet");
        return;
      }
    }

    if (++essais >= ESSAIS_MAX) {
      FAIT = true;
      log("abandon après", essais, "essais");
      return;
    }
    setTimeout(tour, 250);
  }

  function demarrer() {
    setTimeout(tour, 400);
    /* Filet : si la carte n'apparaît qu'après le splash, un second passage
       — toujours unique et borné — rattrape le coup. */
    setTimeout(function () { if (!FAIT) tour(); }, 7000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", demarrer);
  } else {
    demarrer();
  }
})();
