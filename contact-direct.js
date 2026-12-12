/* ============================================================================
   JobMarket — CONTACT DIRECT (façon WhatsApp)
   ----------------------------------------------------------------------------
   Permet d'écrire à un membre à partir de son NUMÉRO, même s'il n'a jamais
   publié d'annonce. Ajouté SANS toucher à app.js (880 Ko minifié).

   Modèle copié sur WhatsApp :
     1. un numéro identifie un compte (pas besoin d'une annonce) ;
     2. le message passe dans la messagerie sécurisée JobMarket ;
     3. le numéro n'est PAS exposé : il sert uniquement d'index de recherche.

   Dépendances douces (présentes dans l'application) :
     - window.firebase            (SDK compat, déjà chargé par index.html)
     - window.openUserChat(uid, jobId, nom)   (app.js)
     - window.openMessagesInbox()             (app.js)
     - window.currentLang, window.t()         (app.js)

   Si une dépendance manque, le module se désactive proprement : aucun
   blocage de l'application.
   ============================================================================ */
(function () {
  "use strict";

  if (window.__jmcContactDirect) return;      // déjà installé
  window.__jmcContactDirect = true;

  var VERSION = "20261208a";
  var CLE_INDEX = "phoneIndex";               // nœud Firebase : numéro -> uid
  var CLE_SESSION = "jmc_contact_intention";  // reprise après connexion

  /* ---------- utilitaires ---------- */

  function lang() {
    try { return (window.currentLang || "fr").slice(0, 2) === "en" ? "en" : "fr"; }
    catch (e) { return "fr"; }
  }
  function txt(fr, en) { return lang() === "en" ? en : fr; }

  function toast(msg, type) {
    try { if (typeof window.showToast === "function") return window.showToast(msg, type || "info"); }
    catch (e) {}
    // repli minimal, sans dépendance
    try {
      var d = document.createElement("div");
      d.textContent = msg;
      d.style.cssText = "position:fixed;left:50%;bottom:26px;transform:translateX(-50%);" +
        "background:#14161c;color:#fff;border:1px solid #2a2f3a;padding:12px 18px;" +
        "border-radius:12px;font:600 14px system-ui,sans-serif;z-index:2147483000;max-width:88vw;text-align:center";
      document.body.appendChild(d);
      setTimeout(function () { try { d.remove(); } catch (e) {} }, 3200);
    } catch (e) {}
  }

  /* Normalise un numéro camerounais : "6 99 00 00 00", "+237699000000",
     "00237 699..." -> "237699000000". Ne dépend d'aucune fonction d'app.js. */
  function normaliserNumero(brut) {
    var n = String(brut || "").replace(/\D/g, "");
    if (!n) return "";
    if (n.indexOf("00237") === 0) n = n.slice(2);
    if (n.indexOf("237") !== 0) {
      if (n.charAt(0) === "0") n = n.slice(1);
      n = "237" + n;
    }
    return n.length >= 11 ? n : "";
  }

  /* Empreinte non réversible : l'index ne contient jamais le numéro en clair.
     Un numéro est court, donc ce n'est pas du chiffrement : c'est une
     protection contre l'aspiration en masse, pas contre une attaque ciblée. */
  function empreinte(numeroNormalise) {
    try {
      var sel = "jmc-annuaire-" + (numeroNormalise.slice(-4) || "0000");
      var s = numeroNormalise + "|" + sel;
      var h1 = 0x811c9dc5, h2 = 0x1000193;
      for (var i = 0; i < s.length; i++) {
        h1 ^= s.charCodeAt(i); h1 = (h1 >>> 0) * 16777619;
        h2 = ((h2 << 5) + h2 + s.charCodeAt(i)) >>> 0;
      }
      return "p" + (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
    } catch (e) { return "p" + numeroNormalise.slice(-6); }
  }

  /* ---------- Firebase (robuste) ---------- */

  function db() {
    try {
      if (!window.firebase || !window.firebase.database) return null;
      if (!window.firebase.apps || !window.firebase.apps.length) return null;
      return window.firebase.database();
    } catch (e) { return null; }
  }
  function auth() {
    try {
      if (!window.firebase || !window.firebase.auth) return null;
      if (!window.firebase.apps || !window.firebase.apps.length) return null;
      return window.firebase.auth();
    } catch (e) { return null; }
  }
  function connecte() {
    var a = auth();
    var u = a && a.currentUser;
    return !!(u && !u.isAnonymous);
  }

  /* ---------- publication de son propre numéro dans l'index ---------- */

  /* À appeler quand l'utilisateur est connecté et que son numéro est vérifié.
     Écrit uniquement l'empreinte -> uid (jamais le numéro). */
  /* Un membre est "publiable" s'il a confirmé son numéro OU s'il a été vérifié
     par pièce d'identité (validation admin). */
  function estVerifie(base, uid) {
    return base.ref("profiles/" + uid).once("value").then(function (s) {
      var v = (s && s.val()) || null;
      if (!v) return false;
      return v.phoneVerified === true || v.verified === true;
    }).catch(function () { return false; });
  }

  function publierMonNumero(numeroBrut) {
    var base = db(), a = auth();
    if (!base || !a || !a.currentUser || a.currentUser.isAnonymous) return Promise.resolve(false);
    var num = normaliserNumero(numeroBrut);
    if (!num) return Promise.resolve(false);
    var uid = a.currentUser.uid;
    var mac = empreinte(num);

    /* GARDE-FOUS (le numéro identifie un compte : il ne se publie pas à la légère) */
    /* 1) il faut être soi-même vérifié (code reçu par WhatsApp, saisi dans l'app) */
    /* 2) on ne peut pas s'approprier un numéro déjà pris par un autre compte */
    return estVerifie(base, uid).then(function (ok) {
      if (!ok) {
        toast(txt("Fais vérifier ton numéro dans ton profil avant de le publier.",
                  "Get your number verified in your profile before publishing it."), "error");
        return false;
      }
      return base.ref(CLE_INDEX + "/" + mac).once("value").then(function (d) {
        var v = d && d.val();
        if (v && v.uid && v.uid !== uid) {
          toast(txt("Ce numéro est déjà rattaché à un autre compte.",
                    "This number is already linked to another account."), "error");
          return false;
        }
        return ecrireIndex(base, mac, uid);
      });
    }).catch(function () { return false; });
  }

  function ecrireIndex(base, mac, uid) {
    var p = {};
    p[CLE_INDEX + "/" + mac + "/uid"] = uid;
    p[CLE_INDEX + "/" + mac + "/maj"] = Date.now();
    /* Marqueur public "ce compte a accepté de figurer dans l annuaire".
       C'est lui, et lui seul, qui ouvre la lecture de son numéro dans
       profiles_contact (règle Firebase). Tant qu'il est absent, le numéro d'un
       inscrit qui n'a jamais rien publié reste illisible par les autres. */
    p["profiles/" + uid + "/annuairePublie"] = true;
    /* NE PAS écrire le numéro dans profiles/{uid}/phoneNormalise :
       `profiles` est en ".read": true, donc le numéro serait lisible par
       n'importe qui, même sans compte. Seule l'empreinte est publiée. */
    return base.ref().update(p).then(function () { return true; }).catch(function () { return false; });
  }

  /* Retire son numéro de l'index (droit à l'oubli). */
  function retirerMonNumero(numeroBrut) {
    var base = db();
    var num = normaliserNumero(numeroBrut);
    if (!base || !num) return Promise.resolve(false);
    var mac = empreinte(num);
    var a2 = auth();
    var u = a2 && a2.currentUser;
    return base.ref(CLE_INDEX + "/" + mac).remove().then(function () {
      if (u && u.uid) {
        return base.ref("profiles/" + u.uid + "/annuairePublie").remove()
          .then(function () { return true; }).catch(function () { return true; });
      }
      return true;
    }).catch(function () { return false; });
  }

  /* ---------- recherche d'un membre par numéro ---------- */

  function chercherParNumero(numeroBrut) {
    var base = db();
    var num = normaliserNumero(numeroBrut);
    if (!base) return Promise.resolve({ etat: "indisponible" });
    if (!num) return Promise.resolve({ etat: "numero_invalide" });
    var mac = empreinte(num);
    return base.ref(CLE_INDEX + "/" + mac).once("value").then(function (s) {
      var v = s.val();
      if (v && v.uid) return { etat: "trouve", uid: v.uid, numero: num };
      return { etat: "introuvable", numero: num };
    }).catch(function (e) {
      var m = String((e && e.code) || e || "");
      if (/permission/i.test(m)) return { etat: "permission" };
      return { etat: "erreur" };
    });
  }

  /* ---------- intention différée : reprendre le geste après connexion ---------- */

  function memoIntention(obj) {
    try { sessionStorage.setItem(CLE_SESSION, JSON.stringify(obj)); } catch (e) {}
  }
  function lireIntention() {
    try {
      var s = sessionStorage.getItem(CLE_SESSION);
      if (!s) return null;
      var o = JSON.parse(s);
      if (!o || !o.uid) return null;
      if (o.at && Date.now() - o.at > 10 * 60 * 1000) { sessionStorage.removeItem(CLE_SESSION); return null; }
      return o;
    } catch (e) { return null; }
  }
  function effacerIntention() {
    try { sessionStorage.removeItem(CLE_SESSION); } catch (e) {}
  }

  /* Rejoue l'intention dès que la connexion aboutit. */
  function brancherReprise() {
    var a = auth();
    if (!a || a.__jmcRepriseBranchee) return;
    a.__jmcRepriseBranchee = true;
    a.onAuthStateChanged(function (user) {
      if (!user || user.isAnonymous) return;
      var intent = lireIntention();
      if (!intent) return;
      effacerIntention();
      setTimeout(function () {
        try {
          if (typeof window.openUserChat === "function") {
            window.openUserChat(intent.uid, intent.jobId || null, intent.nom || "Utilisateur", intent.jobTitle || null);
            toast(txt("Te revoilà — conversation ouverte avec " + (intent.nom || "ce membre"),
                      "Welcome back — conversation opened with " + (intent.nom || "this member")), "success");
          }
        } catch (e) {}
      }, 900);
    });
  }

  /* ---------- ouvrir la conversation (avec reprise si non connecté) ---------- */

  function contacter(uid, nom, jobId, jobTitle) {
    if (!uid) { toast(txt("Membre introuvable.", "Member not found."), "error"); return; }
    if (!connecte()) {
      memoIntention({ uid: uid, nom: nom || "", jobId: jobId || null, jobTitle: jobTitle || null, at: Date.now() });
      toast(txt("Connecte-toi : nous ouvrirons la conversation avec " + (nom || "ce membre") + " juste après.",
                "Sign in: we'll open the conversation with " + (nom || "this member") + " right after."), "info");
      try {
        if (typeof window.jmcAuthRequise === "function") window.jmcAuthRequise(
          txt("Connecte-toi pour envoyer ton message.", "Sign in to send your message."));
        else if (typeof window.openOverlay === "function") window.openOverlay("accountPage");
      } catch (e) {}
      return;
    }
    try {
      if (typeof window.openUserChat === "function") {
        window.openUserChat(uid, jobId || null, nom || "Utilisateur", jobTitle || null);
        return;
      }
    } catch (e) {}
    toast(txt("Messagerie indisponible pour le moment.", "Messaging unavailable right now."), "error");
  }

  /* ---------- interface : recherche par numéro ---------- */

  var CSS_ID = "jmc-contact-direct-css";
  function poserStyles() {
    if (document.getElementById(CSS_ID)) return;
    var st = document.createElement("style");
    st.id = CSS_ID;
    st.textContent =
      ".jmcd-overlay{position:fixed;inset:0;z-index:2147482000;background:rgba(0,0,0,.62);" +
      "display:flex;align-items:center;justify-content:center;padding:16px}" +
      ".jmcd-box{width:100%;max-width:420px;background:#14161c;color:#e9edef;border:1px solid #2a2f3a;" +
      "border-radius:18px;padding:18px;font:14px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif}" +
      ".jmcd-box h3{margin:0 0 4px;font-size:17px;color:#FFD700}" +
      ".jmcd-box p.sub{margin:0 0 14px;font-size:12.5px;color:#9999BC}" +
      ".jmcd-box input{width:100%;box-sizing:border-box;padding:13px 14px;border-radius:12px;" +
      "border:1px solid #2a2f3a;background:#0f1117;color:#fff;font-size:16px}" +
      ".jmcd-row{display:flex;gap:8px;margin-top:10px}" +
      ".jmcd-btn{flex:1;padding:13px;border-radius:12px;border:0;font-weight:800;font-size:14px;cursor:pointer}" +
      ".jmcd-btn.primary{background:#25D366;color:#06210f}" +
      ".jmcd-btn.ghost{background:#1c2027;color:#c9cfd8;border:1px solid #2a2f3a}" +
      ".jmcd-btn[disabled]{opacity:.6;cursor:default}" +
      ".jmcd-msg{margin-top:12px;font-size:13px;line-height:1.45;min-height:18px}" +
      ".jmcd-ok{color:#25D366}.jmcd-ko{color:#FF6B6B}.jmcd-info{color:#9fb3ff}" +
      ".jmcd-open{margin-top:6px;padding:12px;border-radius:12px;background:#2D6CDF;color:#fff;" +
      "border:0;font-weight:800;width:100%;cursor:pointer}";
    document.head.appendChild(st);
  }

  var overlayActuel = null;
  function fermer() {
    try { if (overlayActuel && overlayActuel.parentNode) overlayActuel.parentNode.removeChild(overlayActuel); } catch (e) {}
    overlayActuel = null;
  }

  function ouvrirRecherche(numeroPre) {
    poserStyles();
    fermer();
    var ov = document.createElement("div");
    ov.className = "jmcd-overlay";
    ov.setAttribute("role", "dialog");
    ov.setAttribute("aria-modal", "true");
    ov.innerHTML =
      '<div class="jmcd-box">' +
        "<h3>" + txt("Contacter par numéro", "Contact by number") + "</h3>" +
        '<p class="sub">' + txt(
          "Entre le numéro de la personne. Elle n'a pas besoin d'avoir publié une annonce.",
          "Enter the person's number. They don't need to have posted anything.") + "</p>" +
        '<input id="jmcdNum" type="tel" inputmode="tel" autocomplete="tel" placeholder="6XX XXX XXX" ' +
          'aria-label="' + txt("Numéro de téléphone", "Phone number") + '">' +
        '<div class="jmcd-row">' +
          '<button class="jmcd-btn ghost" id="jmcdAnnuler">' + txt("Annuler", "Cancel") + "</button>" +
          '<button class="jmcd-btn primary" id="jmcdChercher">' + txt("Chercher", "Search") + "</button>" +
        "</div>" +
        '<div class="jmcd-msg" id="jmcdMsg" role="status"></div>' +
      "</div>";
    document.body.appendChild(ov);
    overlayActuel = ov;

    var champ = ov.querySelector("#jmcdNum");
    var msg = ov.querySelector("#jmcdMsg");
    var btn = ov.querySelector("#jmcdChercher");
    if (numeroPre) champ.value = numeroPre;
    setTimeout(function () { try { champ.focus(); } catch (e) {} }, 80);

    function dire(texte, classe) {
      msg.className = "jmcd-msg " + (classe || "");
      msg.textContent = texte;
    }

    ov.querySelector("#jmcdAnnuler").onclick = fermer;
    ov.addEventListener("click", function (e) { if (e.target === ov) fermer(); });
    ov.addEventListener("keydown", function (e) { if (e.key === "Escape") fermer(); });

    function lancer() {
      var brut = champ.value;
      var num = normaliserNumero(brut);
      if (!num) { dire(txt("Numéro incomplet ou invalide.", "Incomplete or invalid number."), "jmcd-ko"); return; }
      btn.disabled = true;
      dire(txt("Recherche…", "Searching…"), "jmcd-info");
      chercherParNumero(brut).then(function (r) {
        btn.disabled = false;
        if (r.etat === "trouve") {
          var nom = "";
          try {
            var dbx = db();
            dbx.ref("profiles/" + r.uid + "/name").once("value").then(function (s) {
              var v = s.val();
              var libelle = v ? String(v) : txt("ce membre", "this member");
              dire(txt("Compte trouvé : " + libelle, "Account found: " + libelle), "jmcd-ok");
              var b = document.createElement("button");
              b.className = "jmcd-open";
              b.textContent = txt("Ouvrir la conversation", "Open conversation");
              b.onclick = function () { fermer(); contacter(r.uid, v || "Utilisateur", null, null); };
              msg.appendChild(document.createElement("br"));
              msg.appendChild(b);
            }).catch(function () {
              dire(txt("Compte trouvé.", "Account found."), "jmcd-ok");
            });
          } catch (e) {}
          dire(txt("Compte trouvé.", "Account found."), "jmcd-ok");
        } else if (r.etat === "introuvable") {
          dire(txt("Aucun compte JobMarket avec ce numéro. Demande à la personne de vérifier son numéro dans son profil.",
                   "No JobMarket account with this number. Ask them to verify their number in their profile."), "jmcd-ko");
        } else if (r.etat === "permission") {
          /* Le refus vient des règles Firebase quand aucune session n'est
             ouverte. Dire « contacte le support » était trompeur : il suffit
             de se connecter. On le dit, et on propose le bouton. */
          if (!connecte()) {
            dire(txt("Connecte-toi pour chercher un numéro.", "Sign in to search by number."), "jmcd-ko");
            try {
              var cb = document.createElement("button");
              cb.type = "button";
              cb.className = "jmcd-btn primary";
              cb.style.marginTop = "8px";
              cb.textContent = txt("Se connecter", "Sign in");
              cb.onclick = function () {
                fermer();
                try {
                  if (typeof window.jmcAuthRequise === "function") window.jmcAuthRequise(
                    txt("Connecte-toi pour chercher un numéro.", "Sign in to search by number."));
                  else if (typeof window.openOverlay === "function") window.openOverlay("accountPage");
                  else window.openMessagesInbox();
                } catch (e) {}
              };
              msg.appendChild(cb);
            } catch (e) {}
          } else {
            dire(txt("La recherche par numéro n'est pas encore activée. Contacte le support.",
                     "Contact-by-number isn't enabled yet. Please contact support."), "jmcd-ko");
          }
        } else if (r.etat === "numero_invalide") {
          dire(txt("Numéro incomplet ou invalide.", "Incomplete or invalid number."), "jmcd-ko");
        } else {
          dire(txt("Recherche impossible pour le moment (réseau).", "Search unavailable right now (network)."), "jmcd-ko");
        }
      });
    }

    btn.onclick = lancer;
    champ.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); lancer(); } });
  }


  /* ---------- bouton « Nouveau contact » dans la messagerie ---------- */

  /* Ajouté par le DOM (pas dans index.html) : si la structure change, le
     bouton disparaît sans rien casser. Il se pose dans l'en-tête de la
     barre latérale, à côté de « Épinglés » et « Fermer ». */
  function poserBouton() {
    try { poserBoutonEntete(); } catch (e) {}
    try {
      if (document.getElementById("jmcdBtn")) return true;
      var acts = document.querySelector("#chatWidgetOverlay .wa-side-acts");
      if (!acts) return false;
      var b = document.createElement("button");
      b.id = "jmcdBtn";
      b.className = "wa-icon-btn";
      b.type = "button";
      b.title = txt("Contacter par numéro", "Contact by number");
      b.setAttribute("aria-label", txt("Contacter par numéro", "Contact by number"));
      /* icône : combiné + signe plus, dessinée en SVG inline */
      b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M15.5 3.5a5 5 0 0 1 5 5"/><path d="M15.5 7a1.5 1.5 0 0 1 1.5 1.5"/>' +
        '<path d="M9.5 4.5 7 3 3.5 8.5c1.2 4.2 5.8 8.8 10 10l5.5-3.5-1.5-2.5-2.8 1.2a13 13 0 0 1-7.4-7.4z"/>' +
        '<path d="M18 13v6M15 16h6"/></svg>';
      b.onclick = function () { ouvrirRecherche(""); };
      acts.insertBefore(b, acts.firstChild);
      return true;
    } catch (e) { return false; }
  }

  /* ---------- bouton dans l'EN-TÊTE de l'application ----------

     Le bouton ci-dessus vit dans la messagerie : il faut d'abord ouvrir la
     messagerie pour le découvrir. Beaucoup d'utilisateurs ne l'ouvrent jamais,
     donc la fonction existait sans être trouvée.

     On en pose donc un second, visible dès l'écran d'accueil, dans la barre
     du haut, juste avant « Messages ». Même geste, même écran de recherche.
     Retiré proprement si la barre du haut n'existe pas (aucune erreur). */
  function poserBoutonEntete() {
    try {
      if (document.getElementById("jmcdHeadBtn")) return true;
      var barre = document.querySelector(".topbar-right");
      if (!barre) return false;
      var b = document.createElement("button");
      b.id = "jmcdHeadBtn";
      b.className = "icon-btn";
      b.type = "button";
      b.title = txt("Contacter par numéro", "Contact by number");
      b.setAttribute("aria-label", txt("Contacter par numéro", "Contact by number"));
      b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M15.5 3.5a5 5 0 0 1 5 5"/><path d="M15.5 7a1.5 1.5 0 0 1 1.5 1.5"/>' +
        '<path d="M9.5 4.5 7 3 3.5 8.5c1.2 4.2 5.8 8.8 10 10l5.5-3.5-1.5-2.5-2.8 1.2a13 13 0 0 1-7.4-7.4z"/>' +
        '<path d="M18 13v6M15 16h6"/></svg>';
      b.onclick = function () { ouvrirRecherche(""); };
      /* en premier : l'ordre voulu est « numéro, messages, notifications, réglages » */
      barre.insertBefore(b, barre.firstChild);
      return true;
    } catch (e) { return false; }
  }

  /* Le bouton doit survivre aux re-rendus de la messagerie : on surveille. */
  function surveiller() {
    try {
      if (typeof MutationObserver === "undefined") return;
      var racine = document.getElementById("chatWidgetOverlay");
      if (!racine) return;
      new MutationObserver(function () { poserBouton(); }).observe(racine, { childList: true, subtree: true });
      poserBouton();
    } catch (e) {}
  }


  /* ---------- bouton « Contacter » dans la fiche profil public ---------- */

  /* Fourni à app.js via window.jmcContactDirectBoutonHTML(uid).
     Retourne une chaîne vide si app.js ne l'appelle jamais : aucun risque. */
  window.jmcContactDirectBoutonHTML = function (uid) {
    try {
      if (!uid) return "";
      var nom = "";
      try {
        var pc = window.profilesCache;
        if (pc && pc[uid] && pc[uid].name) nom = String(pc[uid].name);
      } catch (e) {}
      var icone = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" ' +
        'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.6 8.6 0 0 1-3.8-.9L3 21l1.9-5a8.4 8.4 0 0 1-.9-3.9 8.4 8.4 0 0 1 8.4-8.4h.6a8.4 8.4 0 0 1 8 8z"/></svg>';
      /* Les guillemets doivent être encodés : sinon ils referment l'attribut
         onclick="..." et le clic casse (bug détecté au test). */
      function escAttr(x) {
        return String(x).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
      }
      var argUid = escAttr(JSON.stringify(String(uid)));
      var argNom = escAttr(JSON.stringify(String(nom || "")));
      return '<button type="button" data-jmcd-uid="' + argUid + '" data-jmcd-nom="' + argNom +
        '" onclick="jmcContacterDepuisBouton(this)" ' +
        'style="background:#25D366;border:0;color:#06210f;padding:6px 12px;border-radius:14px;' +
        'font-size:11.5px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;gap:5px;' +
        'white-space:nowrap;margin-right:6px">' + icone +
        txt("Contacter", "Message") + '</button>';
    } catch (e) { return ""; }
  };

  /* Clic sur le bouton de la fiche profil : on relit le nom au moment du
     clic (le cache profils peut être rempli après le rendu de la fiche). */
  window.jmcContacterDepuisBouton = function (el) {
    try {
      if (!el) return;
      var uid = el.getAttribute("data-jmcd-uid") || "";
      try { uid = JSON.parse(uid); } catch (e) {}
      var nom = "";
      try {
        var pc = window.profilesCache;
        if (pc && pc[uid]) nom = String(pc[uid].name || pc[uid].displayName || "");
      } catch (e) {}
      if (!nom) {
        try { nom = JSON.parse(el.getAttribute("data-jmcd-nom") || '""'); } catch (e) {}
      }
      contacter(uid, nom, null, null);
    } catch (e) {}
  };

  /* ---------- publication automatique du numéro ---------- */

  /* Détecte le moment où le profil vient d'être vérifié (phoneVerified passe
     à true) sans modifier app.js : on écoute la valeur du profil connecté et
     on publie le numéro à ce moment-là. L'écoute est unique par session. */
  function surveillerVerification() {
    var base = db(), a = auth();
    if (!base || !a) return false;
    var u = a.currentUser;
    if (!u || u.isAnonymous) return false;
    if (window.__jmcVerifSurveillee === u.uid) return true;
    window.__jmcVerifSurveillee = u.uid;

    function publierDepuis(numeroDirect) {
      if (numeroDirect) { publierMonNumero(numeroDirect); return; }
      /* sinon : lire le numéro là où app.js l'a enregistré */
      base.ref("verifications/" + u.uid + "/whatsappNumber").once("value").then(function (q) {
        var v = q && q.val();
        if (v) return publierMonNumero(v);
        return base.ref("profiles_contact/" + u.uid + "/whatsappNumber").once("value").then(function (q2) {
          var v2 = q2 && q2.val();
          if (v2) publierMonNumero(v2);
        });
      }).catch(function () {});
    }

    /* Deux badges comptent : le numéro confirmé (phoneVerified) ET la vérification
       d'identité validée par un admin (verified). Un membre vérifié par pièce
       d'identité est plus fiable qu'un simple numéro confirmé : il doit pouvoir
       figurer dans l'annuaire sans étape supplémentaire. */
    var dejaPublie = false;
    function tenter(raison) {
      if (dejaPublie) return;
      estVerifie(base, u.uid).then(function (ok) {
        if (!ok || dejaPublie) return;
        dejaPublie = true;
        publierDepuis(null);
      }).catch(function () {});
    }

    /* 1) état actuel */
    tenter("initial");

    /* 2) surveillance des deux badges */
    try {
      var refs = [
        base.ref("profiles/" + u.uid + "/phoneVerified"),
        base.ref("profiles/" + u.uid + "/verified")
      ];
      refs.forEach(function (r) {
        var cb = function (s) {
          if (s && s.val() === true) { try { r.off("value", cb); } catch (e) {} tenter("transition"); }
        };
        r.on("value", cb);
      });
    } catch (e) {}
    return true;
  }


  /* ---------- injection du bouton dans la fiche profil (par DOM) ---------- */

  /* app.js n'est pas modifiable (une seule ligne minifiée : toute greffe casse
     la syntaxe). On repère donc son bouton « Partager » déjà rendu
     (onclick="shareProfile('UID')") et on insère le nôtre juste avant. */
  function uidDepuisBouton(btn) {
    var a = (btn.getAttribute("onclick") || "") + " " + (btn.getAttribute("data-uid") || "");
    var m = a.match(/shareProfile\(\s*['"]([^'"]+)['"]/) || a.match(/profiles?\/([A-Za-z0-9_-]{4,})/);
    return m ? m[1] : "";
  }

  function poserBoutonProfil() {
    try {
      if (!document.body) return false;
      var cibles = document.querySelectorAll('button[onclick*="shareProfile"], [onclick*="shareProfile"]');
      var pose = 0;
      for (var i = 0; i < cibles.length; i++) {
        var btn = cibles[i];
        var uid = uidDepuisBouton(btn);
        if (!uid) continue;
        var frere = btn.previousElementSibling;
        if (frere && frere.getAttribute && frere.getAttribute("data-jmcd") === uid) continue;
        if (btn.getAttribute("data-jmcd-vu") === uid) continue;
        var html = window.jmcContactDirectBoutonHTML(uid);
        if (!html) continue;
        var tmp = document.createElement("span");
        tmp.innerHTML = html;
        var neuf = tmp.firstChild;
        if (!neuf) continue;
        neuf.setAttribute("data-jmcd", uid);
        btn.setAttribute("data-jmcd-vu", uid);
        btn.parentNode.insertBefore(neuf, btn);
        pose++;
      }
      return pose > 0;
    } catch (e) { return false; }
  }

  var tProfil = null;
  function planifierBoutonProfil() {
    if (tProfil) return;
    tProfil = setTimeout(function () { tProfil = null; try { poserBoutonProfil(); } catch (e) {} try { poserBoutonAnnuaire(); } catch (e) {} }, 120);
  }

  function surveillerProfil() {
    if (window.__jmcProfilObserve) return true;
    try {
      var obs = new MutationObserver(planifierBoutonProfil);
      obs.observe(document.body || document.documentElement, { childList: true, subtree: true });
      window.__jmcProfilObserve = obs;
      poserBoutonProfil();
      try { poserBoutonAnnuaire(); } catch (e) {}
      return true;
    } catch (e) { return false; }
  }


  /* ---------- bouton « être joignable par mon numéro » (profil) ---------- */

  /* Affiché dans la boîte d'état de vérification du profil, quand la personne
     est déjà vérifiée mais pas encore dans l'annuaire. Un seul geste, gratuit,
     sans admin — et il peut se retirer aussi facilement. */
  function poserBoutonAnnuaire() {
    try {
      var boite = document.getElementById("verificationStatusBox");
      if (!boite) return false;
      var a = auth();
      var u = a && a.currentUser;
      if (!u || u.isAnonymous) return false;
      /* Si le bouton affiché appartient à un AUTRE compte (changement de compte,
         ou profil qui n'est plus vérifié), on le retire tout de suite : sinon il
         agirait sur le compte suivant au clic. */
      var dejaPour = boite.getAttribute("data-jmcd-pour");
      if (dejaPour && dejaPour !== u.uid) {
        var vieux = document.getElementById("jmcdAnnuaireWrap");
        if (vieux) vieux.remove();
        boite.removeAttribute("data-jmcd-pour");
      }
      if (dejaPour === u.uid && document.getElementById("jmcdAnnuaireBtn")) return true;
      var base = db();
      if (!base) return false;

      /* on lit l'état réel avant de décider */
      Promise.all([
        base.ref("profiles/" + u.uid).once("value"),
        base.ref("profiles_contact/" + u.uid + "/whatsappNumber").once("value")
      ]).then(function (r) {
        var prof = (r[0] && r[0].val()) || {};
        var numero = r[1] && r[1].val();
        var verifie = prof.phoneVerified === true || prof.verified === true;
        var publie = prof.annuairePublie === true;
        if (!verifie || !numero) {
          /* plus rien à proposer : on enlève un éventuel bouton obsolète */
          var obs = document.getElementById("jmcdAnnuaireWrap");
          if (obs) obs.remove();
          boite.removeAttribute("data-jmcd-pour");
          return;
        }

        boite.setAttribute("data-jmcd-pour", u.uid);
        var ancien = document.getElementById("jmcdAnnuaireWrap");
        if (ancien) ancien.remove();

        var wrap = document.createElement("div");
        wrap.id = "jmcdAnnuaireWrap";
        wrap.setAttribute("style", "margin-top:10px;padding-top:10px;border-top:1px dashed var(--border,#333)");
        var vert = "#25D366", sombre = "#06210f";
        wrap.innerHTML = publie
          ? '<div style="font-size:12.5px;color:var(--text-dim,#9999BC);line-height:1.45;margin-bottom:8px">'
            + txt("Tu es joignable par ton numéro : on peut t'écrire sans passer par une annonce.",
                  "You can be reached by your number: anyone can write to you without a listing.")
            + '</div>'
            + '<button type="button" id="jmcdAnnuaireBtn" onclick="jmcdRetirerAnnuaire()" '
            + 'style="background:transparent;border:1px solid var(--border,#333);color:var(--text-dim,#9999BC);'
            + 'padding:8px 14px;border-radius:10px;font-size:12px;font-weight:700;cursor:pointer">'
            + txt("Ne plus être joignable", "Stop being reachable") + '</button>'
          : '<div style="font-size:12.5px;color:var(--text-dim,#9999BC);line-height:1.45;margin-bottom:8px">'
            + txt("Ton numéro est vérifié. Tu peux être joignable par numéro — ton numéro reste privé, il sert seulement à te trouver.",
                  "Your number is verified. You can be reached by number — your number stays private, it only helps people find you.")
            + '</div>'
            + '<button type="button" id="jmcdAnnuaireBtn" onclick="jmcdRejoindreAnnuaire()" '
            + 'style="background:' + vert + ';border:0;color:' + sombre + ';padding:9px 16px;border-radius:10px;'
            + 'font-size:12.5px;font-weight:800;cursor:pointer">'
            + txt("Être joignable par mon numéro", "Be reachable by my number") + '</button>';
        boite.appendChild(wrap);
      }).catch(function () {});
      return true;
    } catch (e) { return false; }
  }

  /* Le geste : rejoindre l'annuaire avec le numéro déjà enregistré. */
  window.jmcdRejoindreAnnuaire = function () {
    var base = db(), a = auth();
    var u = a && a.currentUser;
    if (!base || !u) return;
    var b = document.getElementById("jmcdAnnuaireBtn");
    if (b) { b.disabled = true; b.textContent = txt("Publication…", "Publishing…"); }
    base.ref("profiles_contact/" + u.uid + "/whatsappNumber").once("value").then(function (s) {
      var num = s && s.val();
      if (!num) {
        toast(txt("Aucun numéro enregistré sur ton profil.", "No number saved on your profile."), "error");
        if (b) { b.disabled = false; b.textContent = txt("Être joignable par mon numéro", "Be reachable by my number"); }
        return;
      }
      return publierMonNumero(num).then(function (ok) {
        if (ok) {
          toast(txt("C'est fait : on peut te joindre par ton numéro.", "Done: you can now be reached by your number."), "success");
        } else {
          toast(txt("La publication n'a pas abouti. Réessaie dans un instant.",
                    "Publishing failed. Try again in a moment."), "error");
        }
        var w = document.getElementById("jmcdAnnuaireWrap");
        if (w) w.remove();
        poserBoutonAnnuaire();
      });
    }).catch(function () {
      if (b) { b.disabled = false; b.textContent = txt("Être joignable par mon numéro", "Be reachable by my number"); }
    });
  };

  /* Le retrait : même endroit, même simplicité. */
  window.jmcdRetirerAnnuaire = function () {
    var base = db(), a = auth();
    var u = a && a.currentUser;
    if (!base || !u) return;
    base.ref("profiles_contact/" + u.uid + "/whatsappNumber").once("value").then(function (s) {
      var num = s && s.val();
      var suite = num ? retirerMonNumero(num) : Promise.resolve(true);
      return suite.then(function () {
        return base.ref("profiles/" + u.uid + "/annuairePublie").remove().catch(function () {});
      });
    }).then(function () {
      toast(txt("Tu n'es plus joignable par ton numéro.", "You can no longer be reached by your number."), "success");
      var w = document.getElementById("jmcdAnnuaireWrap");
      if (w) w.remove();
      poserBoutonAnnuaire();
    }).catch(function () {});
  };

  /* ---------- point d'entrée public ---------- */

  window.jmcContacter = contacter;                 // contacter par uid
  window.jmcChercherParNumero = chercherParNumero; // { etat, uid }
  window.jmcPublierMonNumero = publierMonNumero;
  window.jmcRetirerMonNumero = retirerMonNumero;
  window.jmcNormaliserNumero = normaliserNumero;
  window.jmcEmpreinteNumero = empreinte;
  window.jmcOuvrirContactDirect = ouvrirRecherche;
  window.jmcVersionContactDirect = VERSION;
  window.jmcPoserBoutonContact = poserBouton;
  window.jmcSurveillerVerification = surveillerVerification;
  window.jmcPoserBoutonProfil = poserBoutonProfil;
  window.jmcPoserBoutonAnnuaire = poserBoutonAnnuaire;

  /* Bouton : on tente maintenant, puis dès que la messagerie apparaît. */
  try {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", function () { poserBouton(); surveiller(); try { surveillerProfil(); } catch (e) {} });
    } else { poserBouton(); surveiller(); try { surveillerProfil(); } catch (e) {} }
  } catch (e) {}

  /* Reprise après connexion dès que Firebase est prêt (sans bloquer). */
  var essais = 0;
  (function attendreAuth() {
    if (auth() && window.firebase.apps.length) {
      brancherReprise();
      try { surveillerVerification(); } catch (e) {}
      /* et à chaque connexion */
      try {
        auth().onAuthStateChanged(function (u) {
          if (u && !u.isAnonymous) { try { surveillerVerification(); } catch (e) {} }
        });
      } catch (e) {}
      return;
    }
    if (++essais > 100) return;                    // abandon silencieux au bout de ~10 s
    setTimeout(attendreAuth, 100);
  })();
})();
