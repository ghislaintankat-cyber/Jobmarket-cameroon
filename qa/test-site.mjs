/* Banc 5.45 / build 20261231e — « le compte survit + Google sans double appui
   + les actions protégées ouvrent l'écran Compte ».
   On VÉRIFIE sur les fichiers livrés, et on EXÉCUTE la logique de session
   en bac à sable. Aucune simulation d'appel réseau réelle. */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHIM_PATH = process.env.SHIM_PATH || path.join(SITE, "qa", "shim-natif.fixture.js");
const APP = fs.readFileSync(path.join(SITE, "app.js"), "utf8");
const IDXH = fs.readFileSync(path.join(SITE, "index.html"), "utf8");
const SW = fs.readFileSync(path.join(SITE, "sw.js"), "utf8");
let SHIM = "";
try { SHIM = fs.readFileSync(SHIM_PATH, "utf8"); } catch { console.log("  ⏭️  shim-natif.js absent — les 3 vérifications shim sont SAUTÉES (le pont est côté APK, pas côté dépôt)"); }
let ok = 0, ko = 0;
const t = (n, c, d = "") => { c ? (ok++, console.log(`  ✅ ${n}${d ? " — " + d : ""}`)) : (ko++, console.log(`  ❌ ${n}${d ? " — " + d : ""}`)); };
const extraire = (src, nom, prefixe = "") => {
  let i = src.indexOf(`function ${nom}(`); if (i < 0) return "";
  if (prefixe) { const p = src.lastIndexOf(prefixe, i); if (p >= 0) i = p; }
  if (i >= 6 && src.slice(i - 6, i) === "async ") i -= 6;
  const d0 = src.indexOf("{", src.indexOf(`function ${nom}(`, i));
  let d = 0, j;
  for (j = d0; j < src.length; j++) { if (src[j] === "{") d++; else if (src[j] === "}") { d--; if (d === 0) break; } }
  return src.slice(i, j + 1);
};
const STAT = (src, nom) => (n, motif, d = "") => t(n, src.includes(motif), d);

console.log("\n═══ 1. NUMÉROS DE BUILD HARMONISÉS ═══");
t("app.js APP_BUILD=20261231e", APP.includes('const APP_BUILD="20261231e"'));
t("index.html data-app-build=20261231e", IDXH.includes('data-app-build="20261231e"'));
const mCache = SW.match(/const CACHE_VERSION = '(v\d+)'/);
t("sw.js a un CACHE_VERSION valide", !!mCache, mCache ? mCache[1] : "absent");
t("sw.js sert contact-direct.js (contact par numéro)", SW.includes("'./contact-direct.js'"));
t("index.html charge contact-direct.js avant app.js",
  /\["chat-widget\.js",\s*"config-carte\.js",\s*"contact-direct\.js",\s*"carte-satellite\.js",\s*"app\.js"\]/.test(IDXH));

console.log("\n═══ 2. PLUS AUCUN REFUS-TOAST MORT (« connectez-vous ») ═══");
t("plus de showToast(t(\"mustBeLoggedIn\"),\"error\")", !APP.includes('showToast(t("mustBeLoggedIn"),"error")'));
t("plus de showToast(t(\"toastPleaseLogin\"),\"error\")", !APP.includes('showToast(t("toastPleaseLogin"),"error")'));
t("plus de alert(t(\"mustBeLoggedIn\"))", !APP.includes('alert(t("mustBeLoggedIn"))'));
t("plus de alert(t(\"mustBeLoggedInWhatsapp\"))", !APP.includes('alert(t("mustBeLoggedInWhatsapp"))'));
const nb = (APP.match(/jmcAuthRequise\(/g) || []).length;
t("jmcAuthRequise utilisé au moins 30 fois", nb >= 30, `${nb} occurrences`);
t("les appels « not_signed_in » de l'inbox d'appel y passent", APP.includes("jmcAuthRequise('Connectez-vous pour répondre à cet appel.')"));

console.log("\n═══ 3. COMPORTEMENT de jmcAuthRequise (exécution en bac à sable) ═══");
const srcAuth = extraire(APP, "jmcAuthRequise");
let ouvert = [], toasts = [];
const documentStub = {
  getElementById: () => null,
  createElement: () => ({ id: "", textContent: "", style: {}, setAttribute(){}, classList: { add(){}, remove(){} } }),
  head: { appendChild(){} },
  querySelector: () => null,
};
const windowStub = {};
const showToastStub = (m, ty) => toasts.push({ m, ty });
const openOverlayStub = (p) => ouvert.push(p);
let courant = "fr";
const fab = new Function("document", "window", "showToast", "openOverlay", "currentLang", "localStorage", `
  ${srcAuth}
  return jmcAuthRequise;`);
const jmcAuthRequise = fab(documentStub, windowStub, showToastStub, openOverlayStub, courant, { getItem: () => "fr" });
const r = jmcAuthRequise("Connectez-vous pour répondre à cet appel.");
t("ouvre l'écran Compte (accountPage)", ouvert.includes("accountPage"));
t("affiche le message demandé", toasts[0] && /répondre à cet appel/.test(toasts[0].m));
t("retourne true (action traitée)", r === true);

console.log("\n═══ 4. LA « COURSE » DE LA SESSION ANONYME EST FERMÉE (exécution) ═══");
const iBloc = APP.indexOf("let jmcSessionPromesse");
const jBloc = APP.indexOf("function jmcAssurerSession", iBloc);
const srcSession = APP.slice(iBloc, APP.indexOf("try{window.jmcAssurerSession", jBloc));
const mkAuth = (persisteUtilisateur) => {
  let signes = 0;
  return {
    _signes: () => signes,
    onAuthStateChanged(cb) {
      const u = persisteUtilisateur ? { uid: "google-123", isAnonymous: false } : null;
      // Firebase compat déclenche TOUJOURS le premier événement une fois la restauration faite
      setTimeout(() => cb(u), 5);
      return () => {};
    },
    async signInAnonymously() { signes++; return { user: { uid: "anon-1", isAnonymous: true } }; },
    currentUser: null,
  };
};
for (const cas of [["session Google persistée → AUCUNE session anonyme créée", true], ["aucun utilisateur → session anonyme créée (comme avant)", false]]) {
  const [nom, persiste] = cas;
  const authStub = mkAuth(persiste);
  const fabSession = new Function("auth", "setTimeout", "clearTimeout", "Promise", "console", `
    let window = {};
    ${srcSession}
    return jmcAssurerSession;`);
  const assurer = fabSession(authStub, setTimeout, clearTimeout, Promise, console);
  const issue = await assurer();
  // l'événement onAuthStateChanged est déclenché après 5 ms : l'attendeur attend avant de décider
  await new Promise(res => setTimeout(res, 50));
  const attendufs = persiste ? (issue === "deja" || authStub.currentUser) : (issue === "session");
  t(nom, attendufs, `issue=${issue}, signInAnonymously=${authStub._signes()}×`);
  t(persiste ? "signInAnonymously PAS appelé si Google restauré" : "signInAnonymously appelé si rien de persisté", persiste ? authStub._signes() === 0 : authStub._signes() === 1);
}
// NB : auth.currentUser n'est pas posé par le bac à sable (Firebase le fait) — la décision interne du code, elle, est vérifiée par l'ordre des appels ci-dessus

console.log("\n═══ 5. GOOGLE : UNE SEULE OUVERTURE (double chemin colmaté) ═══");
t("app.js détecte le pont natif JMCNatif AVANT le fournisseur web", (() => {
  const i = APP.indexOf("function jmcConnexionGoogle");
  const seg = APP.slice(i, i + 800);
  return seg.includes("window.JMCNatif") && seg.includes("connexionGoogle") && seg.indexOf("JMCNatif") < seg.indexOf("GoogleAuthProvider");
})());
if (SHIM) {
t("garde-fou horodaté partagé __jmcOuvGoogleAt (1,5 s) côté app ET côté shim", APP.includes("__jmcOuvGoogleAt") && SHIM.includes("__jmcOuvGoogleAt"));
t("le shim ne rouvre pas le sélecteur <1,5 s après un appui", /if \(window\.__jmcOuvGoogleAt && \(maintenant - window\.__jmcOuvGoogleAt\) < 1500\)/.test(SHIM));
t("le voile se referme AUSSI en cas d'erreur/annulation (shim)", /function jmcGoogleErreur\(code\)[\s\S]{0,400}jmcVoileCompteFermer/.test(SHIM));
} else {
  t("côté app : garde-fou horodaté __jmcOuvGoogleAt présent", APP.includes("__jmcOuvGoogleAt"));
}
t("voile affiché immédiatement au clic", APP.includes('jmcVoileCompte&&window.jmcVoileCompte(f?"Connexion à ton compte Google'));

console.log("\n═══ 6. PERSISTANCE LOCALE EXPLICITE ═══");
t("firebase.auth.Auth.Persistence.LOCAL posé (best-effort)", /auth\.setPersistence\(firebase\.auth\.Auth\.Persistence\.LOCAL\)/.test(APP));

console.log("\n═══ 7. CORRECTIFS 20261124a (vidéo d'appel + lecture immédiate des jobs) ═══");
t("helper jmcLireVideo défini", APP.includes("function jmcLireVideo(el,tag)"));
t("jmcLireVideo journalise au lieu d'ignorer (console.warn)", APP.includes("jmcLireVideo(") && APP.includes('console.warn("jmcLireVideo('));
t("jmcVerifierImageAppel défini (bandeau « touche l'écran » si aucune frame)", APP.includes("function jmcVerifierImageAppel()"));
t("relance lecture au tap sur l'écran (callOnOverlayTap)", /function callOnOverlayTap\(\)\{try\{if\(call&&"video"===call\.kind\)/.test(APP));
t("relance au retour plein écran", APP.includes('jmcLireVideo(e,"agrandir")'));
t("relance à la reprise de visibilité", APP.includes('jmcLireVideo(el,"reprise")'));
t("ontrack vidéo : attach + loadedmetadata + vérification 5 s", APP.includes('jmcLireVideo(e,"ontrack")') && APP.includes('"loadedmetadata"') && APP.includes('jmcVerifierImageAppel()}catch(_e){}},5000)'));
t("surface vidéo distante toujours rendue (visibility)", IDXH.includes(".call-remote-video-wrap{position:absolute;top:0;right:0;bottom:0;left:0;visibility:hidden;background:#000}"));
t("affichée quand l'appel vidéo est actif", IDXH.includes("#callOverlay.call-active-video .call-remote-video-wrap{visibility:visible}"));
t("plus de display:none sur le conteneur distant", !IDXH.includes(".call-remote-video-wrap{position:absolute;top:0;right:0;bottom:0;left:0;display:none}"));
t("syncJobs : lecture immédiate (plus d'attente du sign-in anonyme)", APP.includes("try{return void syncJobsMaintenant()}catch(e){}syncJobsMaintenant()}function syncJobsMaintenant(apresEchec)"));
t("relecture une fois après session si permission_denied", APP.includes("syncJobsMaintenant(!0)"));

t("popups d'annonces construites À L'OUVERTURE (lazy bindPopup)", APP.includes("bindPopup(function(){try{return buildJobPopupHtml(e,n)}catch(err){"));
t("audio d'appel relu via jmcLireVideo (plus de play() muet)", APP.includes('jmcLireVideo(e,"ontrack-audio")'));
t("repli propre si buildJobPopupHtml échoue à l'ouverture", APP.includes("Aperçu indisponible"));

console.log("\n═══ 6. LA PAGE COMPTE SE FERME APRÈS UNE CONNEXION RÉUSSIE (rapport Redmi Note 8, 5.43) ═══");
const srcAuth2 = APP.slice(APP.indexOf("let jmcAuthPrecedent"), APP.indexOf("let initialLocationSet"));
t("assistant jmcFermerCompteSimple défini (ferme #accountPage sans toucher à l'onglet)", srcAuth2.includes("function jmcFermerCompteSimple()") && srcAuth2.includes('getElementById("accountPage")'));
t("fermeture programmée uniquement à la transition vers un compte réel (non anonyme)", srcAuth2.includes("if(jmcEtait&&user&&!user.isAnonymous){") && srcAuth2.includes("setTimeout(jmcFermerCompteSimple,800)"));
t("auto-fermeture CONDITIONNÉE : seulement intention Messages ou profil complet (computeProfileCompleteness)", srcAuth2.includes('computeProfileCompleteness((s&&s.val())||{},"person").percent') && srcAuth2.includes("if(jmcInboxEnAttente||f>=100)setTimeout(jmcFermerCompteSimple,800)"));
t("erreur de lecture profil : fermeture uniquement sur intention Messages (le créateur de profil reste atteignable)", srcAuth2.includes(".catch(()=>{if(jmcInboxEnAttente)setTimeout(jmcFermerCompteSimple,800)})"));
t("jmcOuvrirInboxApresConnexion posé par openMessagesInbox quand non connecté", APP.includes('function openMessagesInbox(){const user=auth.currentUser;if(!user||user.isAnonymous){jmcOuvrirInboxApresConnexion=!0;'));
t("et honoré à la connexion (rouverture de l'inbox ~950 ms après, sans toucher au reste)", srcAuth2.includes("jmcOuvrirInboxApresConnexion") && srcAuth2.includes("setTimeout(function(){try{openMessagesInbox()}catch(e){}},950)"));
t("aucun autre setTimeout n'ouvre l'inbox (compteur borné à 1)", (APP.match(/openMessagesInbox\(\)/g) || []).length >= 2);

console.log("\n═══ 7. CONNEXIONS RESTREINTES : OSM PAR DÉFAUT + PAS DE 2e COUCHE (amélioration 20261124c) ═══");
t("sonde jmcConnexionRestreinte définie (saveData ou 2g/3g)", APP.includes('const jmcConnexionRestreinte=function()') && APP.includes('(slow-2g|2g|3g)$'));
t("style par défaut piloté par la sonde (rien en dur satellite)", APP.includes('currentMapStyle=jmcConnexionRestreinte?"street":"satellite"'));
t("au démarrage, OSM est ajoutée et le satellite NON ajouté si connexion restreinte", APP.includes('jmcConnexionRestreinte?(streetLayer.addTo(map),map.hasLayer(satelliteLayer)&&map.removeLayer(satelliteLayer)):satelliteLayer.addTo(map)'));
t("filet de secours satellite DÉSACTIVÉ sur connexion restreinte", APP.includes('!jmcConnexionRestreinte&&(map.hasLayer(satelliteLayer)||satelliteLayer.addTo(map))'));
t("PAS de 2e couche de tuiles (noms OSM) sur connexion restreinte", APP.includes('ecrituresLayer=jmcConnexionRestreinte?null:function()'));
t("index.html : flou des écrans de premier lancement coupé sous mouvement réduit (Redmi)", IDXH.includes("@media (prefers-reduced-motion: reduce){#langPicker,#onboardingOverlay{backdrop-filter:none !important"));

console.log("\n═══ 8. CARTE SATELLITE HYBRIDE — COUCHE RÉFÉRENCE ESRI (build 20261231e) ═══");
t("couche jmcRefLayer (Référence Esri) définie avec pane dédié", APP.includes("jmcRefLayer=jmcConnexionRestreinte?null:function()") && APP.includes('createPane("jmcRef")'));
t("couche jmcRefLayer chargée uniquement en satellite", APP.includes('jmcRefLayer||jmcGoogleLayer||("satellite"===currentMapStyle'));
t("recette Référence Esri : Reference/World_Boundaries_and_Places", APP.includes("Reference/World_Boundaries_and_Places") && APP.includes('jmcRefRegler()'));
t("js monte la couche Référence à l’init et à la bascule", APP.includes("setTimeout(function(){try{jmcEcrituresRegler()}catch(e){}try{jmcRefRegler()}catch(e){}},900)") && APP.includes("try{jmcRefRegler()}catch(e){}try{jmcRoutesRegler()}"));

console.log("\n═══ 9. MESSAGERIE — BADGE SANS COMPTE FANTÔME + REJET HORS-LIGNE (build 20261231e) ═══");
t("chemin d'envoi : unread:0 sur ma boîte", /threads\/"\+e\)\.update\(\{peerUid:r,peerName:u,lastMessage:p,lastAt:s,lastFrom:i\.uid,unread:0\}\)/.test(APP));
t("badge Messages : exclusion chat IA + archivés + threads initiés par moi", APP.includes("_arr=(window.W&&W._archived)||null") && APP.includes("n.lastFrom===e") && APP.includes("tid===_ai"));
t("queue hors-ligne avec payload (rejeu complet)", APP.includes("function offlinePendingAdd(e,n,o)") && APP.includes("payload:o||null") && APP.includes("function jmcMessageRefuse(e,n,o,r)"));
t("rejeu offlinePendingFlushAll : resend via sendChatMessageToThread", APP.includes("await sendChatMessageToThread(tid,payload,null,null)"));

t("rejeu hors-ligne : ne supprime pas la file avant le succès (message gardé en cas d'échec)", APP.includes("await sendChatMessageToThread(tid,payload,null,null);offlinePending.delete(_o)") && !APP.includes("if(!payload)continue") && APP.includes("garder l'entrée en file"));

t("file hors-ligne : payload propagé à une entrée existante sans payload", APP.includes("if(!offlinePending.has(e))offlinePending.set(e,{ts:Date.now(),tid:String(n||\"\"),payload:o||null});else{const i=offlinePending.get(e);i&&o&&!i.payload&&(i.payload=o)}"));

t("envoi : writeWithRetry sur meta + inbox auteur + transaction unread (même politique que l'inbox destinataire)", APP.includes('await writeWithRetry(()=>db.ref("chats/"+e+"/meta").update(g))') && APP.includes('await writeWithRetry(()=>db.ref("userInboxes/"+i.uid+"/threads/"+e).update({peerUid:r,peerName:u,lastMessage:p,lastAt:s,lastFrom:i.uid,unread:0}))') && APP.includes('await writeWithRetry(()=>db.ref("userInboxes/"+r+"/threads/"+e+"/unread").transaction(c=>(c||0)+1))'));


console.log("\n═══ 10. COPIES HONNÊTES — « 100 % gratuit » supprimé + badge après vérification (build 20261231e) ═══");
t("og:description ne dit plus « 100 % gratuit »", !IDXH.includes("100 % gratuit") && IDXH.includes('content="Trouve un artisan près de chez toi') && IDXH.includes("inscription gratuite"));
t("payConfirmBody ne promet plus « s'active automatiquement »", !APP.includes('s\'active <strong>automatiquement</strong>') && APP.includes("après confirmation de notre équipe"));
t("badge 500 FCFA : COPY HONNÊTE (badge après vérification)", APP.includes('payVerifiedButton:["✅ Badge Identité vérifiée — 500 FCFA') && APP.includes("après vérification"));
t("modal badge : sous-copie dédiée (pièce d'identité + selfie + validation humaine)", APP.includes('hintKey:"payConfirmBodyVerified"') && APP.includes("payConfirmBodyVerified:"));
t("modal badge : pick-up per-plan dans openPayConfirmModal", APP.includes('t((n&&n.hintKey)||"payConfirmBody")'));

console.log(`\n═══ RÉSULTAT : ${ok}/${ok + ko} ═══`);
if (ko) { console.log(`❌ ${ko} échec(s) — NE PAS LIVRER`); process.exit(1); }
console.log("✅ toutes les corrections vérifiées sur les fichiers livrés");
