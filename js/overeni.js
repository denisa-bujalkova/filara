/*
  Ověření „nejste robot“ (Cloudflare Turnstile) u objednávky a poptávky.

  Skript Cloudflare se načte až ve chvíli, kdy se na stránce ukáže formulář (košík, poptávka,
  Kontakt), ne na ostatních stránkách. Klíč webu je v js/config.js (turnstileSiteKey).
  Token z widgetu ověřuje Edge Function „odeslani“ na serveru; v prohlížeči se nic nerozhoduje.
  Integrity (otisk) u skriptu Cloudflare použít nejde: Cloudflare ho průběžně mění a nedovoluje
  ho kopírovat k sobě.
*/
(function () {
  "use strict";

  const SKRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  let nacitani = null;
  const widgety = new Map(); // prvek → id widgetu

  function nactiSkript() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    if (nacitani) return nacitani;
    nacitani = new Promise((hotovo, selhalo) => {
      const s = document.createElement("script");
      s.src = SKRIPT;
      s.onload = () => (window.turnstile ? hotovo(window.turnstile) : selhalo(new Error("Turnstile se nenačetl.")));
      s.onerror = () => {
        nacitani = null; // při dalším formuláři to zkusíme znovu
        s.remove();
        selhalo(new Error("Skript Cloudflare Turnstile se nepodařilo stáhnout (blokování reklam, výpadek sítě?)."));
      };
      document.head.appendChild(s);
    });
    return nacitani;
  }

  /** Widgety, jejichž formulář už ze stránky zmizel (přechod na jinou stránku), uklidí. */
  function uklid() {
    for (const [prvek, id] of widgety) {
      if (prvek.isConnected) continue;
      try {
        window.turnstile?.remove(id);
      } catch {
        /* už neexistuje */
      }
      widgety.delete(prvek);
    }
  }

  /**
   * Vloží widget do prvku. Vrací { token(), reset(), nenacteno() }:
   *   token()     – token pro server, "" dokud ověření neproběhlo,
   *   reset()     – nové ověření (token jde použít jen jednou; volat po každém odeslání),
   *   nenacteno() – true, když se widget nepodařilo načíst vůbec.
   */
  function vloz(prvek, akce) {
    uklid();
    const stav = { id: null, nenacteno: false };
    const klic = (window.FILARA_CONFIG || {}).turnstileSiteKey;
    if (!klic) {
      console.error("V js/config.js chybí turnstileSiteKey.");
      stav.nenacteno = true;
    } else {
      nactiSkript()
        .then((ts) => {
          if (!prvek.isConnected) return;
          stav.id = ts.render(prvek, {
            sitekey: klic,
            action: akce,
            language: "cs",
            theme: "light",
            size: "flexible",
            "refresh-expired": "auto",
          });
          widgety.set(prvek, stav.id);
        })
        .catch((chyba) => {
          console.error(chyba);
          stav.nenacteno = true;
        });
    }
    return {
      token: () => (stav.id !== null && window.turnstile ? window.turnstile.getResponse(stav.id) || "" : ""),
      reset: () => {
        if (stav.id === null || !window.turnstile) return;
        try {
          window.turnstile.reset(stav.id);
        } catch {
          /* widget mezitím zmizel */
        }
      },
      nenacteno: () => stav.nenacteno,
    };
  }

  window.FilaraOvereni = { vloz };
})();
