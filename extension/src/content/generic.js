// Protection web générique — PROACTIVE.
// 1) Scanne TOUS les liens http(s) de la page (initiaux + ajoutés dynamiquement).
// 2) Analyse LOCALE par domaine (mise en cache) : rapide, offline, ne spamme pas le backend.
// 3) Marque VISUELLEMENT les liens suspects/dangereux AVANT tout clic (contour + badge + infobulle).
// 4) Au clic sur un lien à risque : confirmation DISTANTE puis modale d'avertissement.
// 5) Pastille de résumé « N lien(s) à risque » qui met les liens en évidence.
// Non destructif : styles inline uniquement, jamais d'innerHTML (§36/§37).
(function () {
  "use strict";
  const TL = window.TL;
  if (!TL || !TL.selectors) return;

  const MAX_ANCRES = 600;            // borne de sécurité sur les très grosses pages
  const COULEUR = { high: "#c23a3a", suspicious: "#a06f0f" };
  const A_RISQUE = new Set(["high", "suspicious"]);

  let settings = { analyserLiens: true, protectionAuto: true };
  const verdictParHost = new Map();  // host -> verdict local (cache)
  const marquees = new WeakSet();    // ancres déjà traitées (évite le retraitement)
  const risky = new WeakSet();       // ancres à risque (pour l'interception au clic)
  let liensRisque = [];              // liste des ancres à risque (pour le résumé)
  let chip = null;                   // pastille de résumé

  function hostDe(url) {
    try { return new URL(url).host; } catch { return null; }
  }

  function analyseLocaleLien(url) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ kind: "ANALYSE_LOCAL", payload: { type: "url", content: url } }, (resp) => {
        resolve(chrome.runtime.lastError || !resp?.ok ? { verdict: "unknown", signals: [], meta: {} } : resp.data);
      });
    });
  }

  // Marquage visuel non destructif d'un lien à risque.
  function marquerLien(a, verdict) {
    if (a.dataset.trustlineMarked === "1") return;
    a.dataset.trustlineMarked = "1";
    a.dataset.trustlineVerdict = verdict;

    const couleur = COULEUR[verdict] || COULEUR.suspicious;
    a.style.setProperty("outline", `2px solid ${couleur}`, "important");
    a.style.setProperty("outline-offset", "1px", "important");
    a.style.setProperty("border-radius", "3px", "important");
    a.style.setProperty("cursor", "help", "important");

    const dejaTitre = a.getAttribute("title");
    const message = verdict === "high"
      ? "TrustLine : lien DANGEREUX (hameçonnage probable). Ne cliquez pas."
      : "TrustLine : lien suspect. Vérifiez avant de cliquer.";
    a.setAttribute("title", dejaTitre ? `${message}\n${dejaTitre}` : message);

    // Petit badge bouclier en fin d'ancre (span isolé, styles inline).
    const badge = document.createElement("span");
    badge.setAttribute("data-trustline-badge", "1");
    badge.setAttribute("aria-label", message);
    badge.textContent = verdict === "high" ? " ⛔" : " ⚠";
    badge.setAttribute(
      "style",
      `font-family:system-ui,sans-serif;font-size:.85em;line-height:1;` +
      `color:${couleur};text-decoration:none;vertical-align:baseline;`
    );
    try { a.appendChild(badge); } catch {}
  }

  // Pastille de résumé en bas à droite.
  function majResume() {
    const n = liensRisque.length;
    if (chip) { chip.close(); chip = null; }
    if (n === 0) return;
    const high = liensRisque.some((a) => a.dataset.trustlineVerdict === "high");
    chip = TL.ui.indicator({
      verdict: high ? "high" : "suspicious",
      text: `${n} lien${n > 1 ? "s" : ""} à risque sur cette page`,
      onClick: () => mettreEnEvidence(),
    });
  }

  // Défile vers le premier lien à risque et le fait clignoter.
  function mettreEnEvidence() {
    const a = liensRisque.find((x) => x.isConnected);
    if (!a) return;
    a.scrollIntoView({ behavior: "smooth", block: "center" });
    const avant = a.style.getPropertyValue("box-shadow");
    a.style.setProperty("box-shadow", "0 0 0 4px rgba(194,58,58,.5)", "important");
    setTimeout(() => a.style.setProperty("box-shadow", avant, "important"), 1600);
  }

  // Scan : traite les nouvelles ancres uniquement.
  async function scan() {
    if (!settings.analyserLiens) return;
    let anchors;
    try {
      anchors = [...document.querySelectorAll('a[href^="http"]')].slice(0, MAX_ANCRES);
    } catch {
      return; // DOM inattendu : échec silencieux, on ne casse rien
    }

    let nouveaute = false;
    for (const a of anchors) {
      if (marquees.has(a)) continue;
      marquees.add(a);

      const host = hostDe(a.href);
      if (!host) continue;

      let verdict = verdictParHost.get(host);
      if (verdict === undefined) {
        const r = await analyseLocaleLien(a.href);
        verdict = r.verdict;
        verdictParHost.set(host, verdict);
      }

      if (A_RISQUE.has(verdict)) {
        marquerLien(a, verdict);
        risky.add(a);
        liensRisque.push(a);
        nouveaute = true;
      }
    }
    if (nouveaute) majResume();
  }

  // Interception : clic sur un lien repéré à risque -> confirmation distante + modale.
  document.addEventListener(
    "click",
    async (e) => {
      const a = e.target && e.target.closest ? e.target.closest('a[href^="http"]') : null;
      if (!a || !risky.has(a)) return;
      e.preventDefault();
      e.stopPropagation();

      const full = await TL.analyse({ type: "url", content: a.href, context: "web" });
      if (full.verdict === "safe" || full.verdict === "low") {
        window.location.href = a.href; // finalement sans risque -> on laisse passer
        return;
      }
      let domain = "";
      try { domain = new URL(a.href).host; } catch {}
      TL.ui.warningBeforeNav(full, {
        domain,
        onContinue: () => { window.location.href = a.href; },
        onBack: () => {},
      });
    },
    true
  );

  // MutationObserver throttlé : le web est dynamique (SPA, contenu chargé après coup).
  let pending = false;
  const obs = new MutationObserver(() => {
    if (pending) return;
    pending = true;
    setTimeout(() => { pending = false; scan(); }, 1200);
  });

  chrome.runtime.sendMessage({ kind: "GET_SETTINGS" }, (resp) => {
    if (resp?.ok) settings = resp.data;
    if (!settings.protectionAuto) return;
    scan();
    try { obs.observe(document.body, { childList: true, subtree: true }); } catch {}
  });
})();
