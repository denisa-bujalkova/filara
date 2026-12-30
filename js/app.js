/* Web bez serveru: stránky se přepínají podle části adresy za # (např. index.html#produkt/ohebny-drak).
   Výrobky, barvy, kategorie a zásoby se načítají z databáze (js/katalog.js); údaje o obchodě, doprava, trhy
   a texty „Materiál a péče“ jsou dál v data/produkty.js.
   Košík se ukládá v prohlížeči (localStorage) a objednávka se odesílá e-mailem přes zákazníkův e-mailový program. */
(function () {
  "use strict";

  const app = document.getElementById("app");
  const kc = new Intl.NumberFormat("cs-CZ", { style: "currency", currency: "CZK", maximumFractionDigits: 0 });
  // Názvy barev se porovnávají bez ohledu na velká a malá písmena („vínová“ = „Vínová“).
  const klicBarvy = (nazev) => String(nazev ?? "").trim().toLocaleLowerCase("cs");
  let barvaPodleNazvu = new Map();
  const najdiBarvu = (nazev) => barvaPodleNazvu.get(klicBarvy(nazev));
  // Kolik kusů jednoho výrobku smí být v jedné objednávce – přepíše se hodnotou z nastavení v databázi.
  let MAX_KUSU = 10;
  // Text u poptávky „Objednat do výroby“ – přepíše se hodnotou z nastavení v databázi.
  let TEXT_VYROBA = "Zvládneme vyrobit a doručit do 3 týdnů";

  // Katalog z data/produkty.js se nepoužije – výrobky, barvy a kategorie přijdou z databáze.
  // stavKatalogu: "nacita" | "ok" | "chyba"
  let stavKatalogu = "nacita";
  PRODUKTY.length = 0;
  BARVY.length = 0;
  KATEGORIE.length = 0;

  function prevezmiKatalog(k) {
    PRODUKTY.push(...k.produkty);
    BARVY.push(...k.barvy);
    KATEGORIE.push(...k.kategorie);
    barvaPodleNazvu = new Map(BARVY.map((b) => [klicBarvy(b.nazev), b]));
    MAX_KUSU = Math.max(1, Math.floor(Number(k.nastaveni.max_kusu_vyrobku)) || 10);
    if (typeof k.nastaveni.text_vyroba === "string" && k.nastaveni.text_vyroba.trim()) TEXT_VYROBA = k.nastaveni.text_vyroba.trim();
    // Cena Zásilkovny se nastavuje v adminu (cena_zasilkovna); databáze ji při objednávce stejně počítá sama.
    const cenaZasilkovny = Math.floor(Number(k.nastaveni.cena_zasilkovna));
    if (Number.isFinite(cenaZasilkovny) && cenaZasilkovny >= 0)
      DOPRAVA.filter((d) => d.kod === "zasilkovna").forEach((d) => (d.cena = cenaZasilkovny));
  }

  /** „1 kus“, „2 kusy“, „5 kusů“ */
  function kusy(n) {
    return n === 1 ? "kus" : n >= 2 && n <= 4 ? "kusy" : "kusů";
  }

  function esc(text) {
    return String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  function najdiProdukt(id) {
    return PRODUKTY.find((p) => p.id === id);
  }

  /** Kategorie výrobku jako seznam – v produkty.js může být jedna ("Zvířata") i víc (["Dekorace", "Podzim"]). */
  function kategorieProduktu(p) {
    return [].concat(p.kategorie || []);
  }

  function barvyProduktu(p) {
    return (p.barvy || []).map(najdiBarvu).filter(Boolean);
  }

  /** Fotky výrobku: buď jeden seznam pro všechny barvy (obrazky: ["a.jpg", "b.jpg"]), nebo fotky pro každou barvu
      zvlášť (obrazky: { "Modrá": ["a.jpg"], "Zelená": ["b.jpg"] }). Bez zadané barvy vrátí fotky první barvy výrobku.
      U výrobku s variantami je klíč barva i varianta (obrazky: { "Bílá, Varianta 1": ["a.jpg"] }). */
  function fotkyProduktu(p, barva, velikost) {
    const o = p.obrazky;
    if (!o) return [];
    if (Array.isArray(o)) return o;
    const klice = Object.keys(o);
    const nazevBarvy = barva || (p.barvy || [])[0];
    const hledany = p.varianty ? `${nazevBarvy}, ${velikost || velikostiProduktu(p)[0]?.nazev}` : nazevBarvy;
    const k =
      klice.find((k) => klicBarvy(k) === klicBarvy(hledany)) ||
      klice.find((k) => klicBarvy(k) === klicBarvy((p.barvy || [])[0])) ||
      klice[0];
    return k ? [].concat(o[k]) : [];
  }

  /** Zásoba je v databázi buď jeden počet za výrobek („celkem“), nebo počet pro každou barvu („po_barvach“). */
  function skladPodleBarev(p) {
    return p.zasoba?.rezim === "po_barvach";
  }

  /** Barva ručně označená „Momentálně vyprodáno“ (vrací { nabidnout } nebo undefined). */
  function rucneVyprodanaBarva(p, barva) {
    const k = Object.keys(p.barvyRucne || {}).find((n) => klicBarvy(n) === klicBarvy(barva));
    return k ? p.barvyRucne[k] : undefined;
  }

  /** Kolik kusů máme skladem. Infinity = výrobek „bez hlídání zásob“ (tiskne se na objednávku).
      Ruční „Momentálně vyprodáno“ u výrobku nebo barvy = 0 bez ohledu na počet. */
  function skladem(p, barva) {
    if (p.vyprodanoRucne) return 0;
    if (barva && rucneVyprodanaBarva(p, barva)) return 0;
    const z = p.zasoba || { rezim: "bez_hlidani" };
    if (z.rezim === "celkem") return Math.max(0, Math.floor(Number(z.celkem)) || 0);
    if (z.rezim === "po_barvach") {
      const k = Object.keys(z.poBarvach).find((n) => klicBarvy(n) === klicBarvy(barva));
      return k ? Math.max(0, Math.floor(Number(z.poBarvach[k])) || 0) : 0;
    }
    return Infinity;
  }

  /** Výrobek je celý vyprodaný – 0 kusů (u počtu podle barev v žádné barvě), nebo ruční „Momentálně vyprodáno“. */
  function vyprodano(p) {
    if (p.vyprodanoRucne) return true;
    const barvy = barvyProduktu(p);
    return barvy.length ? barvy.every((b) => skladem(p, b.nazev) === 0) : skladem(p) === 0;
  }

  /** Nabídnout u vyprodaného výběru „Objednat do výroby“? U ručně vyprodaného výrobku nebo barvy rozhoduje admin,
      u vyprodání počtem kusů přepínač u výrobku. */
  function nabizetVyrobu(p, barva) {
    if (p.vyprodanoRucne) return p.nabidnoutVyrobu;
    const rucne = [].concat(barva).filter(Boolean).map((b) => rucneVyprodanaBarva(p, b)).filter(Boolean);
    return rucne.length ? rucne.every((r) => r.nabidnout) : p.nabidnoutVyrobu !== false;
  }

  /** Velikosti výrobku z produkty.js, např. velikosti: [{ nazev: "S", cena: 290 }, { nazev: "M", cena: 390 }].
      Varianty (varianty: [{ nazev: "Varianta 1", cena: 90 }]) fungují stejně, jen se jinak jmenují a mají vlastní fotky. */
  function velikostiProduktu(p) {
    const seznam = p.varianty || p.velikosti;
    return (Array.isArray(seznam) ? seznam : []).filter((v) => v && v.nazev);
  }

  function popisekVelikosti(p) {
    return p.varianty ? "Varianta" : "Velikost";
  }

  function najdiVelikost(p, velikost) {
    return velikostiProduktu(p).find((v) => v.nazev === velikost);
  }

  /** Sada je u velikosti, nebo u celého výrobku (výrobek s jednou cenou a víc díly). */
  function sadaVyrobku(p, velikost) {
    return najdiVelikost(p, velikost)?.sada || p.sada;
  }

  /** Kusy v sadě, u kterých si zákazník volí barvu: sada: ["S", "M", "L"] (podle velikostí), sada: 3 (1. kus, 2. kus, 3. kus).
      Kus může mít vlastní barvy: { nazev: "Miska", barvy: ["Bílá", "Černá"] }. */
  function kusySady(p, velikost) {
    const sada = sadaVyrobku(p, velikost);
    if (!sada) return [];
    if (Array.isArray(sada)) return sada.map((k) => (typeof k === "string" ? { nazev: k } : k));
    return Array.from({ length: Number(sada) || 0 }, (_, n) => ({ nazev: `${n + 1}. kus` }));
  }

  function barvyKusu(p, kus) {
    return kus.barvy ? kus.barvy.map(najdiBarvu).filter(Boolean) : barvyProduktu(p);
  }

  /** Barvy, které jdou zvolit: u varianty s vlastním seznamem (barvy: ["Bílá"]) jen ty, jinak všechny barvy výrobku. */
  function barvyVelikosti(p, velikost) {
    const v = najdiVelikost(p, velikost);
    const barvy = barvyProduktu(p);
    return v && v.barvy ? barvy.filter((b) => v.barvy.some((n) => klicBarvy(n) === klicBarvy(b.nazev))) : barvy;
  }

  /** Všechny barvy, které položka košíku obsahuje (u sady barva každého kusu). */
  function barvyPolozky(i) {
    return i.sadaBarvy || [i.barva];
  }

  /** Barvy sady pro košík a e-mail: u sady podle velikostí „S: Bílá“, u kusů stejné velikosti „2× Vínová“. */
  function popisSady(p, pol) {
    const kusy = kusySady(p, pol.velikost);
    if (!pol.sadaBarvy || !kusy.length) return [];
    if (Array.isArray(sadaVyrobku(p, pol.velikost))) return pol.sadaBarvy.map((barva, n) => ({ barva, text: `${kusy[n].nazev}: ${barva}` }));
    return [...new Set(pol.sadaBarvy)].map((barva) => ({ barva, text: `${pol.sadaBarvy.filter((b) => b === barva).length}× ${barva}` }));
  }

  /** Cena ve zvolené velikosti; výrobek bez velikostí má jednu cenu (cena: 150). */
  function cenaProduktu(p, velikost) {
    const vel = velikostiProduktu(p);
    if (!vel.length) return Number(p.cena) || 0;
    return Number((vel.find((v) => v.nazev === velikost) || vel[0]).cena) || 0;
  }

  /** Nejnižší cena – podle ní se řadí a u výrobku s víc velikostmi se ukazuje „od …“. */
  function nejnizsiCena(p) {
    const vel = velikostiProduktu(p);
    return vel.length ? Math.min(...vel.map((v) => Number(v.cena) || 0)) : Number(p.cena) || 0;
  }

  /** Cena (u víc velikostí „od …“), nebo červené „Vyprodáno“ u vyprodaného výrobku. */
  function cenaNeboVyprodano(p) {
    if (vyprodano(p)) return `<span class="sold-out">Vyprodáno</span>`;
    const ruzneCeny = new Set(velikostiProduktu(p).map((v) => Number(v.cena) || 0)).size > 1;
    return (ruzneCeny ? "od " : "") + kc.format(nejnizsiCena(p));
  }

  /** Popis z produkty.js: prázdný řádek = nový odstavec, řádky začínající „- “ = odrážky (text před dvojtečkou
      je tučně), samostatný řádek končící dvojtečkou = mezititulek. */
  function popisHtml(text) {
    const sNazvem = (r) => {
      const m = r.match(/^([^:]{1,40}):\s(.+)$/);
      return m ? `<strong>${esc(m[1])}:</strong> ${esc(m[2])}` : esc(r);
    };
    return String(text || "")
      .trim()
      .split(/\n\s*\n/)
      .map((blok) => {
        const radky = blok.split("\n").map((r) => r.trim()).filter(Boolean);
        if (radky.every((r) => r.startsWith("- "))) return `<ul>${radky.map((r) => `<li>${sNazvem(r.slice(2))}</li>`).join("")}</ul>`;
        if (radky.length === 1 && radky[0].endsWith(":")) return `<h3>${esc(radky[0])}</h3>`;
        if (radky.length === 1) return `<p>${sNazvem(radky[0])}</p>`;
        return `<p>${radky.map(esc).join("<br />")}</p>`;
      })
      .join("");
  }

  /** Blok „Materiál a péče“ pod popisem: společné odrážky z MATERIAL_A_PECE, za nimi doplňky podle pece u výrobku
      (pece: "ohebne" nebo ["led", "zavesne"]). */
  function peceHtml(p) {
    const doplnky = [].concat(p.pece || []).map((typ) => PECE[typ] || "");
    const odrazky = [MATERIAL_A_PECE, ...doplnky]
      .join("\n")
      .split("\n")
      .map((r) => r.trim())
      .filter(Boolean)
      .join("\n");
    return odrazky ? `<h3>Materiál a péče</h3>${popisHtml(odrazky)}` : "";
  }

  /** Text upozornění výrobku jako jeden odstavec (pravidla skládání jsou popsaná u OBCHOD v data/produkty.js):
      1. věta o věku: upozornění kategorií výrobku (např. Sběratelské figurky „… od 14 let.“), nebo když žádné nemá,
         OBCHOD.upozorneniVek („Nevhodné pro děti do 3 let.“) – nikdy obojí,
      2. OBCHOD.upozorneni (drobné díly, ústa, teplota – u všech výrobků),
      3. vlastní upozornění výrobku (pole v administraci).
      Stejná věta se neopakuje. */
  function textUpozorneni(p) {
    const kategorie = (p.upozorneniKategorii || []).map((t) => String(t || "").trim()).filter(Boolean);
    const casti = [...(kategorie.length ? kategorie : [OBCHOD.upozorneniVek]), OBCHOD.upozorneni, p.upozorneni];
    const vety = casti
      .map((t) => String(t || "").trim())
      .filter(Boolean)
      .flatMap((t) => t.match(/[^.!?]+[.!?]*/g) || [])
      .map((v) => v.trim())
      .filter(Boolean);
    return [...new Set(vety)].join(" ");
  }

  /** Pod „Materiál a péče“: upozornění (jeden odstavec), pak nenápadně autor modelu (je-li vyplněný) a výrobce.
      Řádek Výrobce je zákonná povinnost: jméno, adresa a e-mail musí zůstat čitelné. */
  function upozorneniAVyrobceHtml(p) {
    const upozorneni = textUpozorneni(p);
    const vyrobce = [OBCHOD.provozovatel, OBCHOD.adresa].filter(Boolean).map(esc);
    if (OBCHOD.email) vyrobce.push(`<a class="link" href="mailto:${esc(OBCHOD.email)}">${esc(OBCHOD.email)}</a>`);
    const drobne = [p.autor ? `<p>Autor modelu: ${esc(p.autor)}</p>` : "", vyrobce.length ? `<p>Výrobce: ${vyrobce.join(", ")}</p>` : ""].join("");
    // Obal <div>: u výrobku bez popisu by jinak řádek dostal tučný styl úvodní věty (.detail-desc > p:first-child).
    return `<div>${upozorneni ? `<p><strong>Upozornění:</strong> ${esc(upozorneni)}</p>` : ""}${drobne ? `<div class="detail-vyrobce">${drobne}</div>` : ""}</div>`;
  }

  /** Kolik kusů dovolí zásoba, když už jsou v košíku „polozky“ (Infinity = bez hlídání zásob).
      „barva“ může být i seznam barev sady: při počtu podle barev sada ubere z každé barvy tolik, kolikrát je v ní. */
  function volnoZeZasob(p, barva, polozky) {
    const chci = [].concat(barva);
    if (!skladPodleBarev(p)) {
      if (chci.some((b) => b && skladem(p, b) === 0)) return 0; // ručně vyprodaná barva
      return skladem(p) - polozky.reduce((s, i) => s + i.pocet, 0);
    }
    const stejna = (a) => (b) => klicBarvy(a) === klicBarvy(b);
    return Math.min(
      ...chci.map((b) => {
        const vKosiku = polozky.reduce((s, i) => s + i.pocet * barvyPolozky(i).filter(stejna(b)).length, 0);
        return Math.floor((skladem(p, b) - vKosiku) / chci.filter(stejna(b)).length);
      }),
    );
  }

  /** Kolik kusů zvoleného výběru máme skladem, bez ohledu na košík. */
  function zasobaVyberu(p, barva) {
    return Math.max(0, volnoZeZasob(p, barva, []));
  }

  /** Kolik kusů ještě jde dát do košíku – odečte kusy, které už v košíku jsou (kromě položky „krome“).
      Hlídá zásobu i limit kusů jednoho výrobku v objednávce (všechny barvy a velikosti dohromady). */
  function lzePridat(p, barva, krome) {
    const polozky = kosik.filter((i) => i !== krome && i.id === p.id);
    const doLimitu = MAX_KUSU - polozky.reduce((s, i) => s + i.pocet, 0);
    return Math.max(0, Math.min(doLimitu, volnoZeZasob(p, barva, polozky)));
  }

  /** Je počet omezený limitem kusů v objednávce (a ne zásobou)? */
  function omezujeLimit(p, barva, krome) {
    const polozky = kosik.filter((i) => i !== krome && i.id === p.id);
    return MAX_KUSU - polozky.reduce((s, i) => s + i.pocet, 0) <= volnoZeZasob(p, barva, polozky);
  }

  /** Věta pod výběrem počtu, když zákazník narazí na limit kusů. */
  function limitHtml() {
    return `Potřebujete víc než ${MAX_KUSU} ${kusy(MAX_KUSU)}? <a class="link" href="#kontakt">Napište nám</a>, domluvíme se.`;
  }

  /** Fotka produktu, nebo zástupný obrázek ve stylu FILARA, dokud fotka není. */
  function obrazek(src, alt, seed) {
    if (src) return `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" />`;
    const hues = [172, 192, 208, 222, 160, 200, 184, 232];
    const h = hues[seed % hues.length];
    const id = `g${seed}`;
    let lines = "";
    for (let i = 0; i < 10; i++) lines += `<line x1="0" x2="200" y1="${52 + i * 12}" y2="${52 + i * 12}" stroke="hsl(${h} 35% 86%)" />`;
    return `<svg viewBox="0 0 200 200" role="img" aria-label="${esc(alt)}" preserveAspectRatio="xMidYMid slice">
      <defs><radialGradient id="${id}" cx="50%" cy="45%" r="65%"><stop offset="0" stop-color="hsl(${h} 60% 90%)" /><stop offset="1" stop-color="#f3f6f8" /></radialGradient></defs>
      <rect width="200" height="200" fill="url(#${id})" />${lines}
      <ellipse cx="100" cy="166" rx="56" ry="9" fill="hsl(${h} 90% 50%)" opacity=".25" />
      <path d="M100 40 150 68v64l-50 28-50-28V68z" fill="hsl(${h} 70% 42%)" />
      <path d="M100 40 150 68l-50 28-50-28z" fill="hsl(${h} 80% 62%)" />
      <path d="M100 96v64l50-28V68z" fill="hsl(${h} 75% 32%)" /></svg>`;
  }

  /* ---------- Košík (uložený v prohlížeči) ---------- */

  const KLIC_KOSIKU = "filara-kosik-v1";

  function platnaVelikost(p, velikost) {
    const vel = velikostiProduktu(p);
    return vel.length ? vel.some((v) => v.nazev === velikost) : !velikost;
  }

  /** Počet barev v položce musí sedět s počtem kusů sady (sada se v produkty.js mohla změnit). */
  function platnaSada(p, i) {
    const kusy = kusySady(p, i.velikost);
    return kusy.length ? Array.isArray(i.sadaBarvy) && i.sadaBarvy.length === kusy.length : !i.sadaBarvy;
  }

  function nactiKosik() {
    try {
      const data = JSON.parse(localStorage.getItem(KLIC_KOSIKU) || "[]");
      if (!Array.isArray(data)) return [];
      const platne = data.filter((i) => i && najdiProdukt(i.id) && platnaVelikost(najdiProdukt(i.id), i.velikost) && platnaSada(najdiProdukt(i.id), i));
      // Barvu uloženou dřív jinými písmeny („vínová“) přepíše na název ze seznamu BARVY („Vínová“).
      platne.forEach((i) => {
        if (i.barva && najdiBarvu(i.barva)) i.barva = najdiBarvu(i.barva).nazev;
      });
      return platne;
    } catch {
      return [];
    }
  }

  // Košík se načte až s katalogem (bez výrobků by se platné položky zahodily).
  let kosik = [];

  function ulozKosik() {
    klicOdeslani = null; // změněný košík = nová objednávka
    try {
      localStorage.setItem(KLIC_KOSIKU, JSON.stringify(kosik));
    } catch {
      /* úložiště nedostupné – košík vydrží aspoň do zavření stránky */
    }
    aktualizujPocet();
  }

  function klicPolozky(i) {
    return `${i.id}|${i.velikost || ""}|${i.barva || ""}|${(i.sadaBarvy || []).join(",")}|${(i.poznamka || "").trim()}`;
  }

  function pridejDoKosiku(polozka) {
    const klic = klicPolozky(polozka);
    const existujici = kosik.find((i) => klicPolozky(i) === klic);
    if (existujici) existujici.pocet = Math.min(MAX_KUSU, existujici.pocet + polozka.pocet);
    else kosik.push({ ...polozka, poznamka: polozka.poznamka.trim() });
    ulozKosik();
    const odznak = document.getElementById("pocet-v-kosiku");
    odznak.classList.remove("bump");
    void odznak.offsetWidth;
    odznak.classList.add("bump");
  }

  function pocetKusu() {
    return kosik.reduce((s, i) => s + i.pocet, 0);
  }

  function mezisoucet() {
    return kosik.reduce((s, i) => s + cenaProduktu(najdiProdukt(i.id), i.velikost) * i.pocet, 0);
  }

  function aktualizujPocet() {
    const el = document.getElementById("pocet-v-kosiku");
    const n = pocetKusu();
    el.textContent = n;
    el.hidden = n === 0;
    document.querySelector(".cart-link").setAttribute("aria-label", n ? `Košík, ${n} ks` : "Košík");
  }

  // Košík otevřený ve více záložkách zůstane stejný.
  window.addEventListener("storage", (e) => {
    if (e.key !== KLIC_KOSIKU || stavKatalogu !== "ok") return;
    kosik = nactiKosik();
    aktualizujPocet();
    if (location.hash === "#kosik") zobraz();
  });

  let casovacToastu;
  function toast(html) {
    const el = document.getElementById("toast");
    el.innerHTML = html;
    el.hidden = false;
    clearTimeout(casovacToastu);
    casovacToastu = setTimeout(() => (el.hidden = true), 4000);
  }

  /* ---------- Karty a ikony ---------- */

  function kartaProduktu(p) {
    const i = PRODUKTY.indexOf(p);
    const barvy = barvyProduktu(p);
    const tecky = barvy
      .slice(0, 5)
      .map((b) => `<span style="background:${esc(b.hex)}" title="${esc(b.nazev)}"></span>`)
      .join("");
    return `<a href="#produkt/${encodeURIComponent(p.id)}" class="card product-card">
      <div class="thumb">${obrazek(fotkyProduktu(p)[0], p.nazev, i)}${p.rucneMalovano ? stitekMalovano() : ""}</div>
      <div class="product-card-body">
        <h3>${esc(p.nazev)}</h3>
        <div class="product-card-meta">
          <span class="price">${cenaNeboVyprodano(p)}</span>
          ${barvy.length ? `<span class="dots" aria-label="Barvy: ${barvy.length}">${tecky}${barvy.length > 5 ? `<small>+${barvy.length - 5}</small>` : ""}</span>` : ""}
        </div>
      </div>
    </a>`;
  }

  const ikony = {
    barvy: '<circle cx="8" cy="9" r="4" /><circle cx="16" cy="9" r="4" /><circle cx="12" cy="16" r="4" />',
    srdce: '<path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10Z" />',
    stetec: '<path d="M18.4 2.6a2 2 0 0 1 2.9 2.9L13 13.8 10.2 11zM10.2 11c-2.4-.2-4.4 1.6-4.6 4-.1 1.6-.9 2.9-2.6 3.6 2.7 2.1 7.4 2 9.3-.6.9-1.2 1-2.8.7-4.2" />',
    vyzvednuti: '<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11Z" /><circle cx="12" cy="10" r="2.5" />',
    kalendar: '<rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" />',
  };

  function stitekMalovano() {
    return `<span class="tag-painted"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18.4 2.6a2 2 0 0 1 2.9 2.9L13 13.8 10.2 11zM10.2 11c-2.4-.2-4.4 1.6-4.6 4-.1 1.6-.9 2.9-2.6 3.6 2.7 2.1 7.4 2 9.3-.6.9-1.2 1-2.8.7-4.2" /></svg>Ručně malováno</span>`;
  }

  function ikona(nazev) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ikony[nazev]}</svg>`;
  }

  /** Ilustrace v duchu loga: tisková tryska nad svítící podložkou. */
  function ilustrace() {
    let vrstvy = "";
    for (let i = 0; i < 14; i++) {
      const w = 120 - i * 4 + Math.sin(i / 2) * 10;
      vrstvy += `<rect x="${200 - w / 2}" y="${270 - i * 8}" width="${w}" height="6.5" rx="3" fill="url(#vrstva)" opacity="${0.55 + i * 0.03}" />`;
    }
    return `<svg viewBox="0 0 400 400" aria-hidden="true">
      <defs>
        <linearGradient id="chrom" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" /><stop offset=".45" stop-color="#cfd6dc" /><stop offset=".6" stop-color="#7e8892" /><stop offset="1" stop-color="#e3e8ec" /></linearGradient>
        <linearGradient id="chromH" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#6f7983" /><stop offset=".35" stop-color="#f4f6f8" /><stop offset=".6" stop-color="#aab3bb" /><stop offset="1" stop-color="#5d666f" /></linearGradient>
        <radialGradient id="cocka" cx="50%" cy="40%" r="60%"><stop offset="0" stop-color="#9ff5e0" /><stop offset=".35" stop-color="#1fd1b4" /><stop offset=".7" stop-color="#1f7fd6" /><stop offset="1" stop-color="#0b2d5c" /></radialGradient>
        <linearGradient id="vrstva" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#22e0b0" /><stop offset=".5" stop-color="#1fb3d6" /><stop offset="1" stop-color="#2f6fed" /></linearGradient>
      </defs>
      <circle cx="200" cy="200" r="186" fill="#0f1317" stroke="url(#chrom)" stroke-width="6" />
      <circle cx="200" cy="200" r="174" fill="none" stroke="#222a32" stroke-width="2" />
      <ellipse cx="200" cy="284" rx="132" ry="34" fill="url(#chromH)" />
      <ellipse cx="200" cy="280" rx="120" ry="28" fill="url(#cocka)" />
      <ellipse cx="170" cy="272" rx="40" ry="7" fill="#fff" opacity=".35" />
      ${vrstvy}
      <g>
        ${[0, 1, 2, 3, 4].map((i) => `<rect x="${158 + i * 0}" y="${44 + i * 13}" width="84" height="8" rx="2" fill="url(#chromH)" />`).join("")}
        <rect x="176" y="108" width="48" height="26" rx="3" fill="url(#chromH)" />
        <path d="M184 134h32l-10 26h-12z" fill="url(#chromH)" />
        <path d="M194 160h12l-4 10h-4z" fill="#dfe5ea" />
        <circle cx="200" cy="172" r="4" fill="#9ff5e0" />
        <circle cx="200" cy="172" r="12" fill="#1fd1b4" opacity=".25" />
      </g>
    </svg>`;
  }

  /** Kruh se střídajícími se fotkami výrobků; bez fotek ilustrace tiskárny. */
  function uvodniFotky() {
    const fotky = typeof UVODNI_FOTKY !== "undefined" ? UVODNI_FOTKY : [];
    if (!fotky.length) return ilustrace();
    return `<div class="hero-foto">${fotky
      .map((src, i) => `<img src="${esc(src)}" alt="" class="${i === 0 ? "aktivni" : ""}" />`)
      .join("")}</div>`;
  }

  // Každé 4 s přepne fotku v kruhu na úvodu (když úvod není otevřený, nic nedělá).
  setInterval(() => {
    const fotky = document.querySelectorAll(".hero-foto img");
    if (fotky.length < 2) return;
    const i = [...fotky].findIndex((f) => f.classList.contains("aktivni"));
    fotky[i].classList.remove("aktivni");
    fotky[(i + 1) % fotky.length].classList.add("aktivni");
  }, 4000);

  /** Poslední den trhu („14. 12. 2026“ i „28.–29. 11. 2026“) jako Date (konec dne), nebo null, když jde o jiný zápis. */
  function datumTrhu(text) {
    const m = [...String(text || "").matchAll(/(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})/g)].pop();
    return m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), 23, 59) : null;
  }

  /** Trhy, kde nás lidé potkají – proběhlé termíny se samy skryjí. */
  function sekceTrhy() {
    const trhy = (typeof TRHY !== "undefined" ? TRHY : []).filter((t) => {
      const d = datumTrhu(t.datum);
      return !d || d >= new Date();
    });
    // Bez nadcházejícího trhu se pruh vůbec neukáže.
    if (!trhy.length) return "";
    return `<section class="container markets-section">
        <div class="card market-banner">
          <div class="market-banner-head">
            <span class="market-banner-icon">${ikona("kalendar")}</span>
            <div><strong>Potkejte nás na trzích</strong><span>Výrobky si u nás můžete prohlédnout a rovnou koupit.</span></div>
          </div>
          <ul class="market-list">${trhy
            .map(
              (t) => `<li>
                <div><strong>${esc(t.nazev)}</strong><span>${[t.datum, t.cas, t.misto].filter(Boolean).map(esc).join(" · ")}</span></div>
                ${t.odkaz ? `<a class="link" href="${esc(t.odkaz)}" target="_blank" rel="noreferrer">Více o akci →</a>` : ""}
              </li>`,
            )
            .join("")}</ul>
        </div>
      </section>`;
  }

  /* ---------- Stránky ---------- */

  /** Místo stránky s výrobky, dokud se katalog načítá, nebo když se načíst nepodařil. */
  function stavKataloguHtml() {
    if (stavKatalogu === "nacita") return `<div class="container page"><p class="nacitani" role="status">Načítám…</p></div>`;
    const tel = String(OBCHOD.telefon || "");
    return `
      <div class="container page" style="text-align:center">
        <h1 class="chrome-text">Nabídku se nepodařilo načíst</h1>
        <p class="empty" style="margin:16px 0 24px">Spojení s naším obchodem teď nefunguje. Zkuste to prosím za chvíli znovu.<br />
          Pokud potíže trvají, napište nám na <a class="link" href="mailto:${esc(OBCHOD.email)}">${esc(OBCHOD.email)}</a>${tel ? ` nebo zavolejte na <a class="link" href="tel:${esc(tel.replace(/[^\d+]/g, ""))}">${esc(tel)}</a>` : ""}.</p>
        <button type="button" class="btn btn-primary" data-znovu-nacist>Zkusit znovu</button>
      </div>`;
  }

  function uvod() {
    // Úvod se ukáže hned; oblíbené výrobky se doplní, až se katalog načte.
    const doporucene = stavKatalogu === "ok" ? PRODUKTY.filter((p) => p.doporuceny) : [];
    const vyhody = [
      ["srdce", "Rodinná výroba", "Každý výrobek ručně dočistíme a zkontrolujeme."],
      ["barvy", "Barevné variace", "Většina výrobků k dispozici v několika barvách."],
      ["stetec", "Ruční práce", "Některé výrobky malujeme ručně akvarelem, a tak je každý kus originál."],
      ["vyzvednuti", "Osobní odběr", "Výrobky skladem si můžete vyzvednout v Salonu Clair v Úněticích."],
    ];
    return `
      <section class="hero">
        <div class="container hero-inner">
          <div>
            <h1><span class="chrome-text">Originální 3D výrobky</span><br /><span class="accent-text">vrstvu po vrstvě</span></h1>
            <p>Zvířátka, dekorace, květiny i pomocníky do domácnosti tiskneme na 3D tiskárně z PLA, ručně dočišťujeme a některé i malujeme akvarelem. Koupíte je u nás online s osobním odběrem v Úněticích nebo na trzích. Vyberte si, co vám udělá radost.</p>
          </div>
          <div class="hero-art">${uvodniFotky()}</div>
        </div>
      </section>
      ${sekceTrhy()}
      <section class="container benefits">
        ${vyhody.map(([ik, t, d]) => `<div class="card benefit"><div class="benefit-icon">${ikona(ik)}</div><h3>${t}</h3><p>${d}</p></div>`).join("")}
      </section>
      ${
        doporucene.length
          ? `<section class="container section">
        <div class="section-head">
          <h2 class="chrome-text">Oblíbené výrobky</h2>
          <a href="#nabidka" class="link">Celá nabídka →</a>
        </div>
        <div class="grid" style="margin-top:0">${doporucene.map(kartaProduktu).join("")}</div>
      </section>`
          : stavKatalogu === "nacita"
            ? `<section class="container section"><p class="nacitani" role="status">Načítám…</p></section>`
            : ""
      }`;
  }

  // Kategorie je součástí adresy (#nabidka/Zvířata), aby fungovalo tlačítko Zpět.
  // Celá nabídka se při každém otevření zamíchá (Náhodně), kategorie se otevírá seřazená Od nejnovějšího.
  const stavNabidky = { kategorie: "", razeni: "nahodne", poradi: [] };

  function zamichej() {
    const ids = PRODUKTY.map((p) => p.id);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    stavNabidky.poradi = ids;
  }

  function adresaKategorie(k) {
    return k ? `#nabidka/${encodeURIComponent(k)}` : "#nabidka";
  }

  /** Kategorie, ve kterých je aspoň jeden výrobek z webu (prázdné se nezobrazují, ukážou se samy, až do nich něco přibude). */
  function viditelneKategorie() {
    return KATEGORIE.map((k) => ({ k, pocet: PRODUKTY.filter((p) => kategorieProduktu(p).includes(k)).length })).filter((x) => x.pocet > 0);
  }

  function nabidka(kategorie) {
    const kategorieWebu = viditelneKategorie();
    stavNabidky.kategorie = kategorieWebu.some((x) => x.k === kategorie) ? kategorie : "";
    if (!stavNabidky.kategorie || stavNabidky.poradi.length !== PRODUKTY.length) zamichej();
    stavNabidky.razeni = stavNabidky.kategorie ? "nejnovejsi" : "nahodne";
    // Bez vybrané kategorie (klik na „Nabídka“) se ukáže vše; v seznamu jsou jen samotné kategorie.
    const odkazy = kategorieWebu
      .map(({ k, pocet }) => {
        const aktivni = stavNabidky.kategorie === k;
        return `<li><a href="${adresaKategorie(k)}" ${aktivni ? 'aria-current="page"' : ""}><span>${esc(k)}</span><small>${pocet}</small></a></li>`;
      })
      .join("");
    return `
      <div class="container page">
        <div class="shop-layout">
          <aside class="sidebar" aria-label="Kategorie">
            <p class="sidebar-title">Kategorie</p>
            <ul>${odkazy}</ul>
          </aside>
          <div>
            <div class="list-head">
              <h1 class="chrome-text">${stavNabidky.kategorie ? esc(stavNabidky.kategorie) : "Nabídka"}</h1>
              <label class="sort">Řadit:
                <select id="razeni">
                  <option value="nahodne">Náhodně</option>
                  <option value="cena-vzestupne">Cena: od nejnižší</option>
                  <option value="cena-sestupne">Cena: od nejvyšší</option>
                  <option value="nazev">Název: A–Z</option>
                  <option value="nejnovejsi">Od nejnovějšího</option>
                </select>
              </label>
            </div>
            <div id="vypis"></div>
          </div>
        </div>
      </div>`;
  }

  function vypisNabidky() {
    let seznam = PRODUKTY.filter((p) => !stavNabidky.kategorie || kategorieProduktu(p).includes(stavNabidky.kategorie));
    const razeni = {
      "cena-vzestupne": (a, b) => nejnizsiCena(a) - nejnizsiCena(b),
      "cena-sestupne": (a, b) => nejnizsiCena(b) - nejnizsiCena(a),
      nazev: (a, b) => a.nazev.localeCompare(b.nazev, "cs"),
      // Nejnovější = výrobky přidané na konec seznamu v produkty.js.
      nejnovejsi: (a, b) => PRODUKTY.indexOf(b) - PRODUKTY.indexOf(a),
      nahodne: (a, b) => stavNabidky.poradi.indexOf(a.id) - stavNabidky.poradi.indexOf(b.id),
    };
    // Vyprodané výrobky jsou vždy na konci, ať je zvolené jakékoli řazení.
    const podleRazeni = razeni[stavNabidky.razeni] || razeni.nahodne;
    seznam.sort((a, b) => vyprodano(a) - vyprodano(b) || podleRazeni(a, b));
    document.getElementById("vypis").innerHTML = seznam.length
      ? `<div class="grid">${seznam.map(kartaProduktu).join("")}</div>`
      : `<p class="empty">${PRODUKTY.length ? "V této kategorii zatím nic nemáme. Brzy přidáme!" : "Na nabídce právě pracujeme. Brzy tu najdete naše výrobky!"}</p>`;
  }

  function napojNabidku() {
    const select = document.getElementById("razeni");
    select.value = stavNabidky.razeni;
    select.addEventListener("change", () => {
      stavNabidky.razeni = select.value;
      vypisNabidky();
    });
    vypisNabidky();
  }

  /** Fotky výrobku vedle sebe; přepínají se šipkami nebo posunutím prstem. Tečky dole ukazují, kolikátá fotka je vidět. */
  function galerieHtml(p, fotky) {
    const seznam = fotky.length ? fotky : [null];
    const ovladani =
      seznam.length > 1
        ? `<button type="button" class="gallery-arrow prev" data-posun="-1" aria-label="Předchozí fotka">‹</button>
           <button type="button" class="gallery-arrow next" data-posun="1" aria-label="Další fotka">›</button>
           <div class="gallery-dots">${seznam.map((_, n) => `<i${n === 0 ? ' class="aktivni"' : ""}></i>`).join("")}</div>`
        : "";
    return `<div class="card gallery-main">
      <div class="gallery-track">${seznam.map((f) => `<div class="gallery-slide">${obrazek(f, p.nazev, PRODUKTY.indexOf(p))}</div>`).join("")}</div>
      ${ovladani}
    </div>`;
  }

  /** Kolečko s barvou; vyprodaná barva je přeškrtnutá. „data“ určuje, jestli jde o barvu výrobku, nebo kusu sady. */
  function swatchHtml(p, b, vybrana, data) {
    const nic = skladem(p, b.nazev) === 0;
    const popis = nic ? `${b.nazev} – vyprodáno` : b.nazev;
    return `<button type="button" class="swatch${nic ? " swatch-vyprodano" : ""}" ${data} aria-pressed="${vybrana}" aria-label="${esc(popis)}" title="${esc(popis)}" style="background:${esc(b.hex)}"></button>`;
  }

  /** Volba barvy pro každý kus sady – každý kus má vlastní řádek s kolečky. */
  function vyberSadyHtml(p, kusy, sadaBarvy) {
    return `<p class="swatches-label">Barvy v sadě</p>
      ${kusy
        .map(
          (kus, n) => `<div class="sada-radek" role="group" aria-label="Barva: ${esc(kus.nazev)}">
            <span class="sada-kus">${esc(kus.nazev)}</span>
            <div class="swatches">${barvyKusu(p, kus)
              .map((b) => swatchHtml(p, b, b.nazev === sadaBarvy[n], `data-kus="${n}" data-barva-kusu="${esc(b.nazev)}"`))
              .join("")}</div>
            <strong class="sada-barva">${esc(sadaBarvy[n])}</strong>
          </div>`,
        )
        .join("")}`;
  }

  function detail(id) {
    const p = najdiProdukt(id);
    if (!p) return nenalezeno();
    const barvy = barvyProduktu(p);
    // Předem se vybere první barva, která je skladem.
    const vychozi = barvy.find((b) => skladem(p, b.nazev) > 0) || barvy[0];
    const vyberBarvy = barvy.length
      ? `<div id="vyber-barvy">
           <p class="swatches-label">Barva: <strong id="nazev-barvy">${esc(vychozi.nazev)}</strong></p>
           <div class="swatches" role="group" aria-label="Barva">${barvy
             .map((b) => swatchHtml(p, b, b === vychozi, `data-barva="${esc(b.nazev)}"`))
             .join("")}</div>
         </div>
         <div id="vyber-sady" hidden></div>`
      : "";
    const velikosti = velikostiProduktu(p);
    const vyberVelikosti = velikosti.length > 1
      ? `<p class="swatches-label">${popisekVelikosti(p)}</p>
         <div class="sizes" role="group" aria-label="${popisekVelikosti(p)}">${velikosti
           .map((v, n) => `<button type="button" class="size" data-velikost="${esc(v.nazev)}" aria-pressed="${n === 0}"><span>${esc(v.nazev)}</span><small>${kc.format(Number(v.cena) || 0)}</small></button>`)
           .join("")}</div>`
      : "";
    // V drobečkové navigaci kategorie, ze které zákazník přišel (má-li výrobek víc kategorií).
    const kategorie = kategorieProduktu(p);
    const kat = kategorie.includes(stavNabidky.kategorie) ? stavNabidky.kategorie : kategorie[0];
    return `
      <div class="container page">
        <nav class="breadcrumb"><a href="#nabidka">Nabídka</a> / <a href="${adresaKategorie(kat)}">${esc(kat)}</a></nav>
        <div class="detail">
          <div id="galerie">${galerieHtml(p, fotkyProduktu(p, vychozi && vychozi.nazev))}</div>
          <div>
            ${p.rucneMalovano ? stitekMalovano() : ""}
            <h1 class="chrome-text">${esc(p.nazev)}</h1>
            ${p.rozmery || p.dobaVyroby
              ? `<dl class="specs">
                  ${p.rozmery ? `<div class="card"><dt>Rozměry</dt><dd>${esc(p.rozmery)}</dd></div>` : ""}
                  ${p.dobaVyroby ? `<div class="card"><dt>Doba výroby</dt><dd>${esc(p.dobaVyroby)}</dd></div>` : ""}
                </dl>`
              : ""}
            <div class="detail-desc">${p.popis ? popisHtml(p.popis) : ""}${peceHtml(p)}${upozorneniAVyrobceHtml(p)}</div>
            <div class="card buy">
              ${vyberVelikosti}
              ${vyberBarvy}
              <div class="buy-row">
                <p class="price" id="cena">${velikosti.length && !vyprodano(p) ? kc.format(cenaProduktu(p)) : cenaNeboVyprodano(p)}</p>
                <div class="qty" id="vyber-poctu">
                  <button type="button" data-zmena="-1" aria-label="Méně">−</button>
                  <output id="pocet" aria-live="polite">1</output>
                  <button type="button" data-zmena="1" aria-label="Více">+</button>
                </div>
                <button type="button" class="btn btn-primary" id="pridat">Přidat do košíku</button>
                <a href="#kontakt" class="btn btn-primary" id="do-vyroby" hidden>Objednat do výroby</a>
              </div>
              <p class="zasoba-stitek" id="zasoba-stitek" hidden></p>
              <p class="hint" id="sklad-info" aria-live="polite" hidden></p>
              <p class="hint" id="limit-info" aria-live="polite" hidden>${limitHtml()}</p>
            </div>
          </div>
        </div>
      </div>`;
  }

  function napojDetail(id) {
    const p = najdiProdukt(id);
    if (!p) return;
    document.title = `${p.nazev} – 3D tisk | ${OBCHOD.nazev}`;

    let barva = app.querySelector('[data-barva][aria-pressed="true"]')?.dataset.barva || null;
    const galerie = document.getElementById("galerie");
    // Šipky posunou o jednu fotku (z poslední zpět na první); tečky sledují posun i při tažení prstem.
    galerie.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-posun]");
      if (!btn) return;
      const pas = galerie.querySelector(".gallery-track");
      const pocetFotek = pas.children.length;
      const ted = Math.round(pas.scrollLeft / pas.clientWidth);
      const dalsi = (ted + Number(btn.dataset.posun) + pocetFotek) % pocetFotek;
      pas.scrollTo({ left: dalsi * pas.clientWidth, behavior: "smooth" });
    });
    galerie.addEventListener(
      "scroll",
      (e) => {
        if (!e.target.classList || !e.target.classList.contains("gallery-track")) return;
        const ted = Math.round(e.target.scrollLeft / e.target.clientWidth);
        galerie.querySelectorAll(".gallery-dots i").forEach((t, n) => t.classList.toggle("aktivni", n === ted));
      },
      true,
    );
    let velikost = velikostiProduktu(p)[0]?.nazev;
    let sadaBarvy = null; // u sady barva každého kusu, jinak null
    let pocet = 1;
    const vystupPoctu = document.getElementById("pocet");
    const tlacitko = document.getElementById("pridat");
    const doVyroby = document.getElementById("do-vyroby");
    const vyberPoctu = document.getElementById("vyber-poctu");
    const stitek = document.getElementById("zasoba-stitek");
    const info = document.getElementById("sklad-info");
    const limitInfo = document.getElementById("limit-info");

    // Počet kusů nepustí nad zásobu skladem ani nad limit kusů v objednávce (počítají se i kusy, které už jsou v košíku).
    function obnovPocet() {
      const vybrane = sadaBarvy || barva;
      const zasoba = zasobaVyberu(p, vybrane);
      const max = lzePridat(p, vybrane);
      const limit = omezujeLimit(p, vybrane);
      const malo = pocet > max && zasoba < Infinity && !limit;
      pocet = Math.max(1, Math.min(max, pocet));
      vystupPoctu.textContent = max ? pocet : 0;
      tlacitko.disabled = max === 0;

      // Vyprodaný výběr: místo košíku „Objednat do výroby“ (pokud ho u výrobku nabízíme).
      const vyroba = zasoba === 0 && nabizetVyrobu(p, vybrane);
      tlacitko.hidden = vyroba;
      vyberPoctu.hidden = vyroba;
      doVyroby.hidden = !vyroba;
      if (vyroba) doVyroby.href = adresaPoptavky(p, velikost, sadaBarvy || [barva], 1);

      // Štítek „poslední kusy“ – jen u výrobků, u kterých hlídáme zásoby.
      stitek.textContent = zasoba === 2 ? "Zbývají poslední 2 kusy" : "Zbývá poslední kus";
      stitek.hidden = zasoba !== 1 && zasoba !== 2;

      if (zasoba === 0) info.textContent = "Momentálně vyprodáno.";
      else if (max === 0 && sadaBarvy) info.textContent = "V téhle kombinaci barev teď tolik kusů skladem nemáme. Zkuste prosím jinou.";
      else if (max === 0) info.textContent = "Všechny kusy, které máme skladem, už máte v košíku.";
      else info.textContent = "Víc kusů teď skladem nemáme.";
      info.hidden = zasoba > 0 && (limit || (max > 0 && !malo));

      // Limit kusů v objednávce: věta s odkazem na Kontakt, jakmile na něj zákazník narazí.
      limitInfo.hidden = !(zasoba > 0 && limit && pocet >= max);
    }

    // Má-li výrobek fotky pro každou barvu (nebo variantu) zvlášť, ukážou se fotky té zvolené.
    function obnovGalerii() {
      if (p.obrazky && !Array.isArray(p.obrazky)) galerie.innerHTML = galerieHtml(p, fotkyProduktu(p, barva, velikost));
    }

    function vyberBarvu(nazev) {
      barva = nazev;
      document.getElementById("nazev-barvy").textContent = barva;
      app.querySelectorAll("[data-barva]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.barva === barva)));
    }

    // Vykreslí volbu barev podle velikosti: u sady řádek pro každý kus, u varianty jen barvy, které má k dispozici.
    function nastavBarvy() {
      const kusy = kusySady(p, velikost);
      const vyberSady = document.getElementById("vyber-sady");
      if (!vyberSady) return;
      const dostupne = barvyVelikosti(p, velikost);
      if (!dostupne.some((b) => b.nazev === barva)) vyberBarvu((dostupne.find((b) => skladem(p, b.nazev) > 0) || dostupne[0]).nazev);
      app.querySelectorAll("[data-barva]").forEach((b) => (b.hidden = !dostupne.some((d) => d.nazev === b.dataset.barva)));
      // Každý kus začne ve zvolené barvě; kus s vlastními barvami v první, kterou má skladem.
      sadaBarvy = kusy.length
        ? kusy.map((kus) => {
            const moznosti = barvyKusu(p, kus);
            return moznosti.some((b) => b.nazev === barva) ? barva : (moznosti.find((b) => skladem(p, b.nazev) > 0) || moznosti[0]).nazev;
          })
        : null;
      document.getElementById("vyber-barvy").hidden = kusy.length > 0;
      vyberSady.hidden = !kusy.length;
      vyberSady.innerHTML = kusy.length ? vyberSadyHtml(p, kusy, sadaBarvy) : "";
    }

    document.getElementById("vyber-sady")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-barva-kusu]");
      if (!btn) return;
      const radek = btn.closest(".sada-radek");
      sadaBarvy[Number(btn.dataset.kus)] = btn.dataset.barvaKusu;
      radek.querySelector(".sada-barva").textContent = btn.dataset.barvaKusu;
      radek.querySelectorAll("[data-barva-kusu]").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
      // Galerie ukáže barvu, na kterou zákazník právě klikl (kus s vlastními barvami, např. miska, fotky nepřepíná).
      if (!kusySady(p, velikost)[Number(btn.dataset.kus)].barvy) {
        vyberBarvu(btn.dataset.barvaKusu);
        obnovGalerii();
      }
      obnovPocet();
    });

    app.querySelectorAll("[data-barva]").forEach((btn) =>
      btn.addEventListener("click", () => {
        vyberBarvu(btn.dataset.barva);
        obnovGalerii();
        obnovPocet();
      }),
    );
    app.querySelectorAll("[data-velikost]").forEach((btn) =>
      btn.addEventListener("click", () => {
        velikost = btn.dataset.velikost;
        app.querySelectorAll("[data-velikost]").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
        if (!vyprodano(p)) document.getElementById("cena").textContent = kc.format(cenaProduktu(p, velikost));
        nastavBarvy();
        obnovGalerii();
        obnovPocet();
      }),
    );
    app.querySelectorAll("[data-zmena]").forEach((btn) =>
      btn.addEventListener("click", () => {
        pocet += Number(btn.dataset.zmena);
        obnovPocet();
      }),
    );
    tlacitko.addEventListener("click", () => {
      if (!lzePridat(p, sadaBarvy || barva)) return obnovPocet();
      const polozka = { id: p.id, velikost, barva: sadaBarvy ? null : barva, pocet, poznamka: "" };
      if (sadaBarvy) polozka.sadaBarvy = [...sadaBarvy];
      pridejDoKosiku(polozka);
      const upresneni = [velikost, polozka.barva, ...popisSady(p, polozka).map((c) => c.text)].filter(Boolean).join(", ");
      toast(`Přidáno do košíku: ${esc(p.nazev)}${upresneni ? ` (${esc(upresneni)})` : ""} × ${pocet} <a href="#kosik">Zobrazit košík →</a>`);
      pocet = 1;
      obnovPocet();
    });
    nastavBarvy();
    obnovPocet();
  }

  /* ---------- Košík a objednávka ---------- */

  // Rozepsané údaje zákazníka – zůstanou vyplněné i po změně počtu kusů.
  const udaje = { jmeno: "", email: "", telefon: "", doprava: 0, zasilkovna_id: "", zasilkovna_nazev: "", ulice: "", mesto: "", psc: "", poznamka: "" };

  // Na přání zákazníka si prohlížeč zapamatuje kontaktní údaje pro příští objednávku (jen v tomto prohlížeči, nikam se neposílají).
  const KLIC_UDAJU = "filara-udaje-v1";
  const PAMATOVANE_UDAJE = ["jmeno", "email", "telefon", "zasilkovna_id", "zasilkovna_nazev", "ulice", "mesto", "psc"];
  let zapamatovat = false;
  try {
    const ulozene = JSON.parse(localStorage.getItem(KLIC_UDAJU) || "null");
    if (ulozene && typeof ulozene === "object") {
      PAMATOVANE_UDAJE.forEach((k) => typeof ulozene[k] === "string" && (udaje[k] = ulozene[k]));
      zapamatovat = true;
    }
  } catch {
    /* úložiště nedostupné – údaje se jen nepředvyplní */
  }

  function ulozUdaje() {
    try {
      if (zapamatovat) localStorage.setItem(KLIC_UDAJU, JSON.stringify(Object.fromEntries(PAMATOVANE_UDAJE.map((k) => [k, udaje[k].trim()]))));
      else localStorage.removeItem(KLIC_UDAJU);
    } catch {
      /* úložiště nedostupné */
    }
  }

  function kosikStranka() {
    if (kosik.length === 0)
      return `
        <div class="container page" style="text-align:center">
          <h1 class="chrome-text">Košík je prázdný</h1>
          <p class="empty" style="margin:16px 0 32px">Vyberte si z naší nabídky.</p>
          <a href="#nabidka" class="btn btn-primary">Prohlédnout nabídku</a>
        </div>`;

    const dopravy = DOPRAVA.map(
      (d, n) => `<label class="radio"><span><input type="radio" name="doprava" value="${n}" ${udaje.doprava === n ? "checked" : ""} />${esc(d.nazev)}</span><strong>${d.cena ? kc.format(d.cena) : "Zdarma"}</strong></label>`,
    ).join("");

    return `
      <div class="container page">
        <h1 class="chrome-text">Košík</h1>
        <div class="cart-layout">
          <ul class="cart-items" id="polozky"></ul>
          <form class="card summary" id="objednavka" novalidate>
            <h2>Objednávka</h2>
            <div class="error-box" id="chyby" role="alert" hidden></div>
            <p class="hint" style="margin:0 0 12px">Údaje označené <span class="povinne">*</span> jsou povinné.</p>
            ${zapamatovat ? `<p class="hint ulozene-udaje">Vyplnili jsme vaše uložené údaje. <button type="button" class="link-button" id="zapomenout">Zapomenout údaje</button></p>` : ""}
            <label class="field"><span>Jméno a příjmení <span class="povinne">*</span></span><input class="input" name="jmeno" autocomplete="name" value="${esc(udaje.jmeno)}" /></label>
            <label class="field"><span>E-mail <span class="povinne">*</span></span><input class="input" name="email" type="email" autocomplete="email" placeholder="vas@email.cz" value="${esc(udaje.email)}" /></label>
            <label class="field"><span>Telefon <span class="povinne">*</span></span><input class="input" name="telefon" type="tel" autocomplete="tel" placeholder="+420 123 456 789" value="${esc(udaje.telefon)}" /></label>
            <fieldset class="radio-list" style="margin-top:16px"><legend>Doprava <span class="povinne">*</span></legend>${dopravy}</fieldset>
            <div id="adresa"></div>
            <label class="field"><span>Poznámka k objednávce</span><textarea class="input" name="poznamka" maxlength="1000">${esc(udaje.poznamka)}</textarea></label>
            <label class="checkbox"><input type="checkbox" name="zapamatovat" ${zapamatovat ? "checked" : ""} />Zapamatovat si moje údaje pro příští objednávku (uloží se jen v tomto prohlížeči)</label>
            <div class="totals" id="soucty"></div>
            <p class="hint kosik-blokace" id="blokace" role="alert" hidden></p>
            <div id="overeni-objednavky" style="margin:16px 0 12px"></div>
            <button type="submit" class="btn btn-primary btn-block" id="odeslat">${TEXT_ODESLAT}</button>
            <p class="hint">Po odeslání se vám hned ukážou platební údaje a QR kód pro platbu.</p>
            ${infoStranky.length ? `<p class="hint">Odesláním objednávky souhlasíte s <a class="link" href="#obchodni-podminky">obchodními podmínkami</a>. Jak nakládáme s vašimi údaji, najdete v <a class="link" href="#ochrana-osobnich-udaju">ochraně osobních údajů</a>.</p>` : ""}
          </form>
        </div>
      </div>`;
  }

  /** Stav položky košíku proti aktuálním zásobám: vyprodaná, víc kusů, než jde objednat, nebo v pořádku. */
  function stavPolozky(pol) {
    const p = najdiProdukt(pol.id);
    const barvy = barvyPolozky(pol);
    const pryc = zasobaVyberu(p, barvy) === 0;
    const max = lzePridat(p, barvy, pol);
    return { pryc, max, malo: !pryc && pol.pocet > max, limit: omezujeLimit(p, barvy, pol) };
  }

  /** Dokud je v košíku vyprodaná položka (nebo víc kusů, než máme), objednávka nejde odeslat. */
  function obnovBlokaci() {
    const stavy = kosik.map(stavPolozky);
    const box = document.getElementById("blokace");
    const odeslat = document.getElementById("odeslat");
    if (!box || !odeslat) return;
    const pryc = stavy.some((s) => s.pryc);
    const malo = stavy.some((s) => s.malo);
    box.textContent = pryc
      ? "V košíku je vyprodaná položka. Než objednávku odešlete, odeberte ji prosím."
      : malo
        ? "U některé položky máte víc kusů, než můžeme dodat. Upravte prosím počet."
        : "";
    box.hidden = !pryc && !malo;
    odeslat.disabled = pryc || malo;
  }

  function vykresliPolozky() {
    document.getElementById("polozky").innerHTML = kosik
      .map((pol, n) => {
        const p = najdiProdukt(pol.id);
        const b = najdiBarvu(pol.barva);
        const s = stavPolozky(pol);
        const upozorneni = s.malo
          ? `<div class="cart-item-upozorneni">${
              s.limit
                ? `V jedné objednávce může být nejvýš ${MAX_KUSU} ${kusy(MAX_KUSU)} tohoto výrobku, v košíku máte ${pol.pocet}.`
                : `Zbývá jen ${s.max} ks, v košíku máte ${pol.pocet}.`
            } <button type="button" class="link-button" data-upravit="${n}">Upravit na ${s.max} ks</button></div>`
          : "";
        const stitekPryc = s.pryc
          ? `<p class="cart-item-stav"><strong>Bohužel někdo byl rychlejší, kus je už pryč</strong>${
              nabizetVyrobu(p, barvyPolozky(pol)) ? ` <a href="${adresaPoptavky(p, pol.velikost, barvyPolozky(pol), pol.pocet)}">Můžeme ho vyrobit na zakázku</a>` : ""
            }</p>`
          : "";
        return `<li class="card cart-item${s.pryc ? " cart-item-pryc" : ""}">
          <a href="#produkt/${encodeURIComponent(p.id)}" class="cart-item-thumb">${obrazek(fotkyProduktu(p, barvyPolozky(pol)[0], pol.velikost)[0], p.nazev, PRODUKTY.indexOf(p))}</a>
          <div class="cart-item-body">
            <div class="cart-item-top"><a href="#produkt/${encodeURIComponent(p.id)}">${esc(p.nazev)}</a><span>${kc.format(cenaProduktu(p, pol.velikost) * pol.pocet)}</span></div>
            ${pol.velikost ? `<div class="cart-item-meta">${popisekVelikosti(p)}: ${esc(pol.velikost)}</div>` : ""}
            ${pol.barva ? `<div class="cart-item-meta"><i style="background:${esc(b ? b.hex : "#888")}"></i>${esc(pol.barva)}</div>` : ""}
            ${popisSady(p, pol).map((c) => `<div class="cart-item-meta"><i style="background:${esc(najdiBarvu(c.barva)?.hex || "#888")}"></i>${esc(c.text)}</div>`).join("")}
            ${pol.poznamka ? `<div class="cart-item-note">„${esc(pol.poznamka)}“</div>` : ""}
            ${upozorneni}
            <div class="cart-item-actions">
              ${
                s.pryc
                  ? "<span></span>"
                  : `<div class="qty qty-small">
                <button type="button" data-polozka="${n}" data-zmena="-1" aria-label="Méně">−</button>
                <output>${pol.pocet}</output>
                <button type="button" data-polozka="${n}" data-zmena="1" aria-label="Více" ${pol.pocet >= s.max ? `disabled title="${s.limit ? "Víc kusů v jedné objednávce nejde" : "Víc kusů skladem nemáme"}"` : ""}>+</button>
              </div>`
              }
              <button type="button" class="remove" data-odebrat="${n}">Odebrat</button>
            </div>
            ${!s.pryc && !s.malo && s.limit && pol.pocet >= s.max ? `<p class="hint">${limitHtml()}</p>` : ""}
          </div>
          ${stitekPryc}
        </li>`;
      })
      .join("");
    obnovBlokaci();
  }

  function vykresliAdresu() {
    const typ = DOPRAVA[udaje.doprava].adresa;
    const el = document.getElementById("adresa");
    if (typ === "vydejni-misto")
      el.innerHTML = `<div class="field"><span>Výdejní místo Zásilkovny <span class="povinne">*</span></span>
          ${udaje.zasilkovna_id ? `<p class="vydejni-misto" style="margin:6px 0 10px"><strong>${esc(udaje.zasilkovna_nazev)}</strong></p>` : `<p class="hint" style="margin:6px 0 10px">Zatím nemáte vybrané výdejní místo.</p>`}
          <button type="button" class="btn btn-secondary" name="misto" id="vybrat-misto">${udaje.zasilkovna_id ? "Změnit výdejní místo" : "Vybrat výdejní místo"}</button>
        </div>
        <p class="hint" id="misto-chyba" role="alert" hidden></p>`;
    else if (typ === "dorucovaci")
      el.innerHTML = `<label class="field"><span>Ulice a číslo popisné <span class="povinne">*</span></span><input class="input" name="ulice" autocomplete="street-address" value="${esc(udaje.ulice)}" /></label>
        <div style="display:grid;grid-template-columns:2fr 1fr;gap:10px;margin:14px 0">
          <label class="field" style="margin:0"><span>Město <span class="povinne">*</span></span><input class="input" name="mesto" autocomplete="address-level2" value="${esc(udaje.mesto)}" /></label>
          <label class="field" style="margin:0"><span>PSČ <span class="povinne">*</span></span><input class="input" name="psc" autocomplete="postal-code" inputmode="numeric" value="${esc(udaje.psc)}" /></label>
        </div>`;
    else el.innerHTML = "";
    if (typ !== "dorucovaci") el.insertAdjacentHTML("beforeend", '<div style="height:14px"></div>');
  }

  function vykresliSoucty() {
    const zbozi = mezisoucet();
    const d = DOPRAVA[udaje.doprava];
    document.getElementById("soucty").innerHTML = `
      <div><span>Zboží (${pocetKusu()} ks)</span><span>${kc.format(zbozi)}</span></div>
      <div><span>${esc(d.nazev)}</span><span>${d.cena ? kc.format(d.cena) : "Zdarma"}</span></div>
      <div class="total"><span>Celkem</span><span>${kc.format(zbozi + d.cena)}</span></div>`;
  }

  /* ---------- Zásilkovna: výběr výdejního místa (oficiální widget) ---------- */

  // ID výdejního místa Zásilkovny je číslo. Stejné pravidlo hlídá i databáze.
  const PLATNE_ID_MISTA = /^[0-9]{1,12}$/;
  const SKRIPT_ZASILKOVNY = "https://widget.packeta.com/v6/www/js/library.js";
  let nacitaniZasilkovny = null;

  function nactiWidgetZasilkovny() {
    if (window.Packeta?.Widget) return Promise.resolve();
    if (!nacitaniZasilkovny)
      nacitaniZasilkovny = new Promise((hotovo, chyba) => {
        const s = document.createElement("script");
        s.src = SKRIPT_ZASILKOVNY;
        s.async = true;
        s.onload = () => (window.Packeta?.Widget ? hotovo() : chyba(new Error("Widget Zásilkovny se nenačetl.")));
        s.onerror = () => chyba(new Error("Skript Zásilkovny se nepodařilo stáhnout."));
        document.head.append(s);
      }).catch((e) => {
        nacitaniZasilkovny = null; // příště zkusit znovu
        throw e;
      });
    return nacitaniZasilkovny;
  }

  /** Text výdejního místa pro zákazníka i admina: název a adresa. */
  function popisMista(m) {
    const adresa = [m.street, [m.zip, m.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    const text = m.formatedValue || [m.place, m.name, adresa].filter(Boolean).join(", ");
    return String(text).replace(/\s+/g, " ").trim().slice(0, 300);
  }

  /** Otevře mapu Zásilkovny. Vrátí { id, nazev } vybraného místa, nebo null, když zákazník okno zavřel. */
  async function vyberVydejniMisto() {
    const klic = window.FILARA_CONFIG?.zasilkovnaApiKey;
    if (!klic) throw new Error("Chybí zasilkovnaApiKey v js/config.js.");
    await nactiWidgetZasilkovny();
    return new Promise((hotovo) => {
      window.Packeta.Widget.pick(
        klic,
        (m) => {
          const id = m ? String(m.id ?? "").trim() : "";
          hotovo(m && PLATNE_ID_MISTA.test(id) ? { id, nazev: popisMista(m) || `Výdejní místo ${id}` } : null);
        },
        { language: "cs", country: "cz" },
      );
    });
  }

  /* ---------- Odeslání objednávky do databáze ---------- */

  const TEXT_ODESLAT = "Odeslat objednávku s povinností platby";

  // Náhodný klíč odeslání: když spojení vypadne až po uložení objednávky a zákazník dá „Odeslat“ znovu,
  // databáze vrátí tu první objednávku místo vytvoření druhé. Při změně košíku se klíč zahodí.
  let klicOdeslani = null;
  function novyKlic() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    const b = window.crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  /** Košík → položky pro vytvor_objednavku (jen co, v jaké velikosti/barvě a kolik – ceny bere databáze). */
  function polozkyProDatabazi() {
    return kosik.map((pol) => {
      const p = najdiProdukt(pol.id);
      const o = { produkt_id: p.id, pocet: pol.pocet };
      const v = najdiVelikost(p, pol.velikost);
      if (v) o.moznost_id = v.id;
      if (pol.sadaBarvy) o.sada_barvy = pol.sadaBarvy.map((n) => najdiBarvu(n)?.id ?? null);
      else if (pol.barva) o.barva_id = najdiBarvu(pol.barva)?.id ?? null;
      if (pol.poznamka) o.poznamka = pol.poznamka;
      return o;
    });
  }

  /** Srozumitelná hláška k chybě z databáze (texty vykáním). */
  function hlaskaChyby(chyba) {
    const kontakt = `<a class="link" href="#kontakt">kontaktujte nás</a>`;
    switch (chyba.kod) {
      case "nedostatek_zasob":
      case "vyprodano":
        return "Mezitím se změnily zásoby a některé kusy už nemáme. Položky, kterých se to týká, jsme v košíku označili. Upravte je prosím a objednávku odešlete znovu.";
      case "limit_nezaplacenych":
        return `Na tento e-mail nebo telefon u nás už čekají nezaplacené objednávky. Než odešlete další, zaplaťte je prosím, nebo ${kontakt}.`;
      case "limit_kusu": {
        const p = najdiProdukt(chyba.detail?.produkt_id);
        const limit = Number(chyba.detail?.limit) || MAX_KUSU;
        return `${p ? `Výrobek „${esc(p.nazev)}“` : "Jeden výrobek"} můžete v jedné objednávce koupit nejvýš ${limit}×. Pokud potřebujete víc kusů, <a class="link" href="#kontakt">napište nám</a>, domluvíme se.`;
      }
      case "neplatna_objednavka":
        if (/Zásilkovn/.test(String(chyba.detail ?? "")))
          return "Výdejní místo Zásilkovny se nepodařilo ověřit. Vyberte ho prosím znovu tlačítkem „Změnit výdejní místo“ a objednávku odešlete.";
        return `Objednávku se nepodařilo odeslat, protože se mezitím změnila nabídka. Obnovte prosím stránku a zkontrolujte košík. Pokud potíže trvají, ${kontakt}.`;
      case "turnstile_neovereno":
        return "Nepodařilo se ověřit, že nejste robot. Potvrďte prosím ověření nad tlačítkem a objednávku odešlete znovu.";
      case "limit_ip":
        return `Z vaší internetové adresy jsme v poslední hodině přijali příliš mnoho objednávek. Zkuste to prosím později nebo nám <a class="link" href="mailto:${esc(OBCHOD.email)}">napište</a>.`;
      default:
        return `Objednávku se teď nepodařilo odeslat, spojení s naším obchodem nefunguje. Košík zůstává uložený, zkuste to prosím za chvíli znovu. Pokud potíže trvají, napište nám na <a class="link" href="mailto:${esc(OBCHOD.email)}">${esc(OBCHOD.email)}</a>.`;
    }
  }

  /** Hláška, když ještě není token ověření „nejste robot“ (co = „objednávku“ / „poptávku“ / „zprávu“). */
  function hlaskaBezOvereni(overeni, co) {
    return overeni.nenacteno()
      ? `Ověření, že nejste robot, se nepodařilo načíst. Obnovte prosím stránku; pokud používáte blokování reklam, povolte pro tento web challenges.cloudflare.com. Případně nám <a class="link" href="mailto:${esc(OBCHOD.email)}">napište</a>.`
      : `Počkejte prosím na dokončení ověření nad tlačítkem (případně ho potvrďte) a ${co} odešlete znovu.`;
  }

  /* ---------- Stránka „Děkujeme za objednávku“ ---------- */

  // Údaje k právě odeslané objednávce zůstanou v této záložce i po obnovení stránky (sessionStorage).
  const KLIC_OBJEDNAVKY = "filara-objednavka-v1";
  let odeslanaObjednavka = null;
  function ulozOdeslanou(o) {
    odeslanaObjednavka = o;
    try {
      sessionStorage.setItem(KLIC_OBJEDNAVKY, JSON.stringify(o));
    } catch {
      /* úložiště nedostupné – údaje vydrží do obnovení stránky */
    }
  }
  function nactiOdeslanou() {
    if (odeslanaObjednavka) return odeslanaObjednavka;
    try {
      return JSON.parse(sessionStorage.getItem(KLIC_OBJEDNAVKY) || "null");
    } catch {
      return null;
    }
  }

  /** „2026-11-13“ → „13. 11. 2026“ */
  function datumCesky(iso) {
    const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${Number(m[3])}. ${Number(m[2])}. ${m[1]}` : "";
  }

  /** IBAN po čtveřicích, jak ho ukazují banky. */
  function ibanCitelne(iban) {
    return String(iban || "").replace(/(.{4})/g, "$1 ").trim();
  }

  /** QR platba (SPAYD) jako SVG, nebo prázdný řetězec, když to nejde. */
  function qrPlatbaSvg(spayd) {
    if (!spayd || typeof qrcode !== "function") return "";
    try {
      qrcode.stringToBytes = qrcode.stringToBytesFuncs["UTF-8"];
      const qr = qrcode(0, "M");
      qr.addData(spayd, "Byte");
      qr.make();
      return qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true, alt: "QR platba" });
    } catch (chyba) {
      console.warn("QR platbu se nepodařilo vytvořit:", chyba);
      return "";
    }
  }

  function dekujeme() {
    const o = nactiOdeslanou();
    if (!o)
      return `
        <div class="container page" style="text-align:center">
          <h1 class="chrome-text">Děkujeme za objednávku</h1>
          <p class="empty" style="margin:16px 0 32px">Údaje k objednávce už tu nejsou. Pokud jste si je neuložili, napište nám na <a class="link" href="mailto:${esc(OBCHOD.email)}">${esc(OBCHOD.email)}</a> a pošleme vám je.</p>
          <a href="#nabidka" class="btn btn-primary">Zpět na nabídku</a>
        </div>`;
    const qr = qrPlatbaSvg(o.spayd);
    const polozky = (o.polozky || [])
      .map((p) => {
        const upresneni = [
          p.nazev_moznosti ? `${p.typ_moznosti || "Velikost"}: ${p.nazev_moznosti}` : "",
          p.nazev_barvy ? `barva: ${p.nazev_barvy}` : "",
          (p.sada || []).length ? `barvy: ${p.sada.map((k) => `${k.kus}: ${k.barva}`).join(", ")}` : "",
        ].filter(Boolean);
        return `<li>
          <div><strong>${esc(p.nazev_produktu)}</strong>${upresneni.length ? `<span>${esc(upresneni.join(", "))}</span>` : ""}${p.poznamka ? `<span>„${esc(p.poznamka)}“</span>` : ""}</div>
          <div class="dekujeme-cena"><span>${p.pocet} × ${kc.format(p.cena_za_kus)}</span><strong>${kc.format(p.cena_celkem)}</strong></div>
        </li>`;
      })
      .join("");
    return `
      <div class="container page dekujeme">
        <h1 class="chrome-text">Děkujeme za objednávku</h1>
        <p class="dekujeme-cislo">Číslo vaší objednávky: <strong>${esc(o.cislo)}</strong></p>
        <div class="dekujeme-layout">
          <section class="card summary">
            <h2>Platební údaje</h2>
            <dl class="platba">
              <div><dt>Číslo účtu</dt><dd>${esc(o.cislo_uctu)}</dd></div>
              ${o.iban ? `<div><dt>IBAN</dt><dd>${esc(ibanCitelne(o.iban))}</dd></div>` : ""}
              <div><dt>Částka</dt><dd><strong>${kc.format(o.cena_celkem)}</strong></dd></div>
              <div><dt>Variabilní symbol</dt><dd>${esc(o.variabilni_symbol)}</dd></div>
              <div><dt>Zpráva pro příjemce</dt><dd>${esc(o.zprava_pro_prijemce)}</dd></div>
              <div><dt>Splatnost</dt><dd>${esc(datumCesky(o.datum_splatnosti))}</dd></div>
            </dl>
            ${
              qr
                ? `<div class="qr-platba">${qr}<p class="hint">QR platba – naskenujte ji v aplikaci své banky.</p></div>`
                : `<p class="hint">QR platbu se teď nepodařilo vytvořit. Zadejte prosím platbu ručně podle údajů výše.</p>`
            }
          </section>
          <section class="card summary">
            <h2>Souhrn objednávky</h2>
            <ul class="dekujeme-polozky">${polozky}</ul>
            <div class="totals">
              <div><span>Zboží</span><span>${kc.format(o.cena_zbozi)}</span></div>
              <div><span>${esc(o.doprava_nazev)}</span><span>${o.doprava_cena ? kc.format(o.doprava_cena) : "Zdarma"}</span></div>
              ${o.zasilkovna_nazev ? `<p class="hint" style="margin:0">Výdejní místo: ${esc(o.zasilkovna_nazev)}</p>` : ""}
              <div class="total"><span>Celkem</span><span>${kc.format(o.cena_celkem)}</span></div>
            </div>
          </section>
        </div>
        <p class="dekujeme-info">Jakmile platbu obdržíme, objednávku vám potvrdíme. Potvrzení e-mailem zatím neposíláme, proto si prosím tyto údaje uložte nebo vytiskněte.</p>
        <button type="button" class="btn btn-primary" id="tisk">Vytisknout / uložit jako PDF</button>
      </div>`;
  }

  function napojDekujeme() {
    document.getElementById("tisk")?.addEventListener("click", () => window.print());
  }

  function zkontrolujUdaje(form) {
    const chyby = [];
    const pole = [];
    const typ = DOPRAVA[udaje.doprava].adresa;
    if (udaje.jmeno.trim().length < 3) chyby.push("Vyplňte jméno a příjmení."), pole.push("jmeno");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(udaje.email.trim())) chyby.push("Zadejte platný e-mail."), pole.push("email");
    if (!/^\+?[0-9 ]{9,16}$/.test(udaje.telefon.trim())) chyby.push("Zadejte platné telefonní číslo."), pole.push("telefon");
    if (typ === "vydejni-misto" && !PLATNE_ID_MISTA.test(udaje.zasilkovna_id)) chyby.push("Vyberte prosím výdejní místo Zásilkovny."), pole.push("misto");
    if (typ === "dorucovaci") {
      if (udaje.ulice.trim().length < 3) chyby.push("Vyplňte ulici a číslo popisné."), pole.push("ulice");
      if (udaje.mesto.trim().length < 2) chyby.push("Vyplňte město."), pole.push("mesto");
      if (!/^\d{3} ?\d{2}$/.test(udaje.psc.trim())) chyby.push("Zadejte PSČ ve tvaru 123 45."), pole.push("psc");
    }
    form.querySelectorAll(".input").forEach((el) => el.setAttribute("aria-invalid", String(pole.includes(el.name))));
    const box = document.getElementById("chyby");
    box.innerHTML = chyby.map(esc).join("<br />");
    box.hidden = chyby.length === 0;
    if (pole.length) form.querySelector(`[name="${pole[0]}"]`).focus();
    return chyby.length === 0;
  }

  function napojKosik() {
    if (kosik.length === 0) return;
    const form = document.getElementById("objednavka");
    vykresliPolozky();
    vykresliAdresu();
    vykresliSoucty();

    // Při otevření košíku se porovná s čerstvými zásobami z databáze (někdo mohl mezitím poslední kus koupit).
    window.FilaraKatalog.obnovZasoby(PRODUKTY)
      .then(() => {
        if (!form.isConnected) return;
        vykresliPolozky();
        vykresliSoucty();
      })
      .catch((chyba) => console.warn("Zásoby se nepodařilo obnovit, košík ukazuje stav z načtení stránky.", chyba));

    document.getElementById("polozky").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      if (btn.dataset.odebrat !== undefined) {
        kosik.splice(Number(btn.dataset.odebrat), 1);
        ulozKosik();
        if (kosik.length === 0) return zobraz();
      } else if (btn.dataset.zmena) {
        const pol = kosik[Number(btn.dataset.polozka)];
        const max = lzePridat(najdiProdukt(pol.id), barvyPolozky(pol), pol);
        // Ubrat jde vždy (i když je kusů víc, než máme); přidat jen do zásoby a limitu.
        pol.pocet = Number(btn.dataset.zmena) < 0 ? Math.max(1, pol.pocet - 1) : Math.max(1, Math.min(max, pol.pocet + 1));
        ulozKosik();
      } else if (btn.dataset.upravit !== undefined) {
        const pol = kosik[Number(btn.dataset.upravit)];
        pol.pocet = Math.max(1, lzePridat(najdiProdukt(pol.id), barvyPolozky(pol), pol));
        ulozKosik();
      }
      vykresliPolozky();
      vykresliSoucty();
    });

    form.addEventListener("input", (e) => {
      if (e.target.name in udaje && e.target.name !== "doprava") udaje[e.target.name] = e.target.value;
    });
    form.addEventListener("change", (e) => {
      if (e.target.name === "zapamatovat") zapamatovat = e.target.checked;
      if (e.target.name !== "doprava") return;
      udaje.doprava = Number(e.target.value);
      vykresliAdresu();
      vykresliSoucty();
    });

    // Výběr výdejního místa: mapa Zásilkovny (widget) se načte až po kliknutí.
    form.addEventListener("click", async (e) => {
      if (!e.target.closest("#vybrat-misto")) return;
      const chyba = document.getElementById("misto-chyba");
      chyba.hidden = true;
      try {
        const misto = await vyberVydejniMisto();
        if (!misto) return; // zákazník okno zavřel bez výběru
        udaje.zasilkovna_id = misto.id;
        udaje.zasilkovna_nazev = misto.nazev;
        if (!form.isConnected) return;
        vykresliAdresu();
        document.getElementById("vybrat-misto")?.focus();
      } catch (err) {
        console.error("Mapu výdejních míst se nepodařilo otevřít:", err);
        chyba.textContent = "Mapu výdejních míst se nepodařilo načíst. Zkuste to prosím znovu, nebo zvolte osobní odběr.";
        chyba.hidden = false;
      }
    });

    // Ověření „nejste robot“ (Cloudflare Turnstile) nad tlačítkem; token ověří Edge Function na serveru.
    const overeni = window.FilaraOvereni.vloz(document.getElementById("overeni-objednavky"), "objednavka");

    let odesilam = false;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (odesilam) return;
      if (kosik.some((pol) => stavPolozky(pol).pryc || stavPolozky(pol).malo)) return obnovBlokaci();
      if (!zkontrolujUdaje(form)) return;
      const box = document.getElementById("chyby");
      const doprava = DOPRAVA[udaje.doprava];
      if (doprava.kod !== "osobni" && doprava.kod !== "zasilkovna") {
        box.innerHTML = "Tento způsob dopravy zatím nejde objednat online. Vyberte prosím jiný.";
        box.hidden = false;
        return;
      }
      const sZasilkovnou = doprava.kod === "zasilkovna";
      const token = overeni.token();
      if (!token) {
        box.innerHTML = hlaskaBezOvereni(overeni, "objednávku");
        box.hidden = false;
        return;
      }
      ulozUdaje();
      odesilam = true;
      const tlacitko = document.getElementById("odeslat");
      tlacitko.disabled = true;
      tlacitko.textContent = "Odesílám…";
      klicOdeslani = klicOdeslani || novyKlic();
      try {
        const objednavka = await window.FilaraKatalog.vytvorObjednavku(
          {
            jmeno: udaje.jmeno.trim(),
            email: udaje.email.trim(),
            telefon: udaje.telefon.trim(),
            doprava: doprava.kod,
            ...(sZasilkovnou ? { zasilkovna_id: udaje.zasilkovna_id, zasilkovna_nazev: udaje.zasilkovna_nazev } : {}),
            poznamka: udaje.poznamka.trim(),
            klic_odeslani: klicOdeslani,
          },
          polozkyProDatabazi(),
          token,
        );
        // Hotovo: údaje k platbě uložit, košík vyprázdnit, ukázat „Děkujeme“.
        ulozOdeslanou(sZasilkovnou ? { zasilkovna_nazev: udaje.zasilkovna_nazev, ...objednavka } : objednavka);
        kosik = [];
        ulozKosik();
        klicOdeslani = null;
        udaje.poznamka = "";
        location.hash = "#dekujeme";
        return;
      } catch (chyba) {
        console.error("Objednávku se nepodařilo odeslat:", chyba);
        if (chyba.kod === "nedostatek_zasob" || chyba.kod === "vyprodano") {
          // Znovu porovnat košík se zásobami a ukázat stav (černobílá fotka, „Zbývá jen…“).
          try {
            await window.FilaraKatalog.obnovZasoby(PRODUKTY);
          } catch {
            /* ukáže se aspoň hláška */
          }
          if (form.isConnected) {
            vykresliPolozky();
            vykresliSoucty();
          }
        }
        box.innerHTML = hlaskaChyby(chyba);
        box.hidden = false;
        box.scrollIntoView({ behavior: "smooth", block: "center" });
        // Token jde použít jen jednou – pro další pokus (se stejným klic_odeslani) nové ověření.
        overeni.reset();
      } finally {
        odesilam = false;
      }
      if (form.isConnected) {
        tlacitko.textContent = TEXT_ODESLAT;
        tlacitko.disabled = false;
        obnovBlokaci();
      }
    });

    document.getElementById("zapomenout")?.addEventListener("click", () => {
      zapamatovat = false;
      ulozUdaje();
      PAMATOVANE_UDAJE.forEach((k) => (udaje[k] = ""));
      zobraz();
      toast("Uložené údaje jsme z tohoto prohlížeče smazali.");
    });
  }

  function oNas() {
    return `
      <div class="container page prose">
        <h1 class="chrome-text">O nás</h1>
        <div class="o-nas">
          <div class="o-nas-foto"><img src="obrazky/o-nas.jpg" alt="Klára a Filip z dílny FILARA s rodinou" /></div>
          <div class="o-nas-text">
            <p>Jsme malá česká značka, která vznikla z nadšení pro 3D tisk a touhy přenášet do bězných dnů trochu radosti, hravosti a stylové elegance.</p>
            <p>Každý kousek, který u nás najdete od roztomilých flexibilních zvířátek přes svítící dekorace až po minimalistické doplňky, prochází našima rukama. Záleží nám na tom, aby naše výrobky nebyly jen obyčejnými plastovými předměty. Proto si dáváme záležet s výběrem materiálů, dolaďujeme detaily a u mnoha modelů osobně ručně malujeme oči i drobné prvky, aby měl každou kousek svou vlastní duši a charakter.</p>
            <p>Záleží nám i na přírodě, proto tiskneme výhradně z PLA plastu, který se vyrábí z obnovitelných zdrojů, jako je kukuřičný škrob. Je lehký a pevný.</p>
            <p>Filara je náš srdeční projekt a největší odměnou pro nás je, když náš výrobek vykouzlí úsměv na tváři vám nebo někomu, komu ho darujete.</p>
            <p>Děkujeme, že jste součástí našeho příběhu! ✨</p>
          </div>
        </div>
      </div>`;
  }

  /** Odkaz na Instagram – jen bílá ikonka (jméno účtu je v popisku pro myš a čtečky); v produkty.js stačí jméno účtu (s @ i bez, nebo celá adresa). */
  function odkazInstagram() {
    const ucet = String(OBCHOD.instagram || "")
      .trim()
      .replace(/^@/, "")
      .replace(/^(https?:\/\/)?(www\.)?instagram\.com\//i, "")
      .replace(/\/.*$/, "");
    return `<a class="instagram" aria-label="Instagram @${esc(ucet)}" title="Instagram @${esc(ucet)}" href="https://www.instagram.com/${encodeURIComponent(ucet)}/" target="_blank" rel="noreferrer"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" /></svg></a>`;
  }

  function kontakt() {
    const adresaMapy = encodeURIComponent("Salon Clair, " + OBCHOD.adresa);
    // Na mobilu se po klepnutí na číslo rovnou volá.
    const telefonOdkaz = "tel:" + String(OBCHOD.telefon).replace(/[^\d+]/g, "");
    return `
      <div class="container page prose">
        <h1 class="chrome-text">Kontakt</h1>
        <div class="card kontakt">
          <div class="kontakt-udaje">
            <div><strong>Filara 3D print</strong><br />${esc(OBCHOD.adresa)}${OBCHOD.provozovatel ? `<br />Provozovatel: ${esc(OBCHOD.provozovatel)}${OBCHOD.ico ? `, IČO ${esc(OBCHOD.ico)}` : ""}` : ""}</div>
            <div><strong>Telefon</strong><br /><a href="${telefonOdkaz}">${esc(String(OBCHOD.telefon).replace(/^\+420\s*/, ""))}</a></div>
            <div><strong>E-mail</strong><br /><a href="mailto:${esc(OBCHOD.email)}">${esc(OBCHOD.email)}</a></div>
            ${OBCHOD.instagram ? `<div><strong>Instagram</strong><br />${odkazInstagram()}</div>` : ""}
          </div>
          <div class="mapa">
            <iframe src="https://maps.google.com/maps?q=${adresaMapy}&output=embed" title="Mapa – Salon Clair, ${esc(OBCHOD.adresa)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe>
          </div>
        </div>
        <div class="kontakt-formular">${formularPoptavkyHtml(null)}</div>
      </div>`;
  }

  /* ---------- Poptávka („Objednat do výroby“ a formulář na stránce Kontakt) ---------- */

  /** Adresa stránky poptávky: #poptavka/id-vyrobku?velikost=…&barva=…&pocet=…
      Velikost a barvy jsou jen nabídka pro formulář, databáze si je ověří sama. */
  function adresaPoptavky(p, velikost, barvy, pocet) {
    const q = new URLSearchParams();
    if (velikost && velikostiProduktu(p).length > 1) q.set("velikost", velikost);
    [...new Set([].concat(barvy).filter(Boolean))].forEach((b) => q.append("barva", b));
    if (pocet > 1) q.set("pocet", String(pocet));
    const s = q.toString();
    return `#poptavka/${encodeURIComponent(p.id)}${s ? "?" + s : ""}`;
  }

  /** Upřesnění z adresy poptávky – jen hodnoty, které výrobek opravdu má. */
  function vyberZAdresy(p) {
    let q;
    try {
      q = new URLSearchParams(location.hash.split("?")[1] || "");
    } catch {
      q = new URLSearchParams();
    }
    const velikost = velikostiProduktu(p).length > 1 ? najdiVelikost(p, q.get("velikost"))?.nazev || null : null;
    const barvy = q.getAll("barva").map(najdiBarvu).filter((b) => b && barvyProduktu(p).includes(b));
    const pocet = Math.min(99, Math.max(1, Math.floor(Number(q.get("pocet"))) || 1));
    return { velikost, barvy: [...new Set(barvy)], pocet };
  }

  function formularPoptavkyHtml(p, vyber) {
    const zprava = p ? `Dobrý den, prosím o výrobu ${vyber.pocet} ks.` : "";
    return `
      <form class="card summary poptavka-form" id="poptavka" novalidate>
        <h2>${p ? "Poptávka" : "Napište nám"}</h2>
        <div class="error-box" id="chyby-poptavky" role="alert" hidden></div>
        <p class="hint" style="margin:0 0 12px">Údaje označené <span class="povinne">*</span> jsou povinné.</p>
        <label class="field"><span>Jméno a příjmení <span class="povinne">*</span></span><input class="input" name="jmeno" autocomplete="name" maxlength="120" value="${esc(udaje.jmeno)}" /></label>
        <label class="field"><span>E-mail <span class="povinne">*</span></span><input class="input" name="email" type="email" autocomplete="email" maxlength="254" placeholder="vas@email.cz" value="${esc(udaje.email)}" /></label>
        <label class="field"><span>Telefon</span><input class="input" name="telefon" type="tel" autocomplete="tel" maxlength="20" placeholder="+420 123 456 789" value="${esc(udaje.telefon)}" /></label>
        <label class="field"><span>Zpráva <span class="povinne">*</span></span><textarea class="input" name="zprava" maxlength="3000" rows="5" placeholder="${p ? "Kolik kusů potřebujete, do kdy, případně jiné přání" : "S čím vám můžeme pomoci?"}">${esc(zprava)}</textarea></label>
        <div id="overeni-poptavky" style="margin-top:18px"></div>
        <button type="submit" class="btn btn-primary btn-block" id="odeslat-poptavku" style="margin-top:18px">${p ? "Odeslat poptávku" : "Odeslat zprávu"}</button>
        <p class="hint">Odpovíme vám na zadaný e-mail${p ? ", poptávka vás k ničemu nezavazuje" : ""}.</p>
        ${infoStranky.some((s) => s.adresa === "ochrana-osobnich-udaju") ? `<p class="hint">Jak nakládáme s vašimi údaji, najdete v <a class="link" href="#ochrana-osobnich-udaju">ochraně osobních údajů</a>.</p>` : ""}
      </form>`;
  }

  /** Stránka „Objednat do výroby“: výrobek se zvolenou barvou a velikostí, text z nastavení a formulář. */
  function poptavkaStranka(id) {
    const p = najdiProdukt(id);
    if (!p)
      return `
        <div class="container page">
          <h1 class="chrome-text">Napište nám</h1>
          <p class="empty" style="margin:16px 0 0">Tento výrobek už v nabídce nemáme. Napište nám, co byste potřebovali, a domluvíme se.</p>
          <div class="kontakt-formular">${formularPoptavkyHtml(null)}</div>
        </div>`;
    const vyber = vyberZAdresy(p);
    const fotka = fotkyProduktu(p, vyber.barvy[0]?.nazev, vyber.velikost)[0];
    return `
      <div class="container page">
        <nav class="breadcrumb"><a href="#nabidka">Nabídka</a> / <a href="#produkt/${encodeURIComponent(p.id)}">${esc(p.nazev)}</a></nav>
        <h1 class="chrome-text">Objednat do výroby</h1>
        <div class="cart-layout">
          <div class="cart-items">
            <div class="card cart-item">
              <a href="#produkt/${encodeURIComponent(p.id)}" class="cart-item-thumb">${obrazek(fotka, p.nazev, PRODUKTY.indexOf(p))}</a>
              <div class="cart-item-body">
                <div class="cart-item-top"><a href="#produkt/${encodeURIComponent(p.id)}">${esc(p.nazev)}</a></div>
                ${vyber.velikost ? `<div class="cart-item-meta">${popisekVelikosti(p)}: ${esc(vyber.velikost)}</div>` : ""}
                ${vyber.barvy.map((b) => `<div class="cart-item-meta"><i style="background:${esc(b.hex)}"></i>${esc(b.nazev)}</div>`).join("")}
                <p class="poptavka-vyroba">${esc(TEXT_VYROBA)}</p>
              </div>
            </div>
          </div>
          ${formularPoptavkyHtml(p, vyber)}
        </div>
      </div>`;
  }

  /** Odeslání poptávky do databáze (funkce vytvor_poptavku). p = výrobek, nebo null (stránka Kontakt). */
  function napojPoptavku(p) {
    const form = document.getElementById("poptavka");
    if (!form) return;
    const vyber = p ? vyberZAdresy(p) : null;
    const box = document.getElementById("chyby-poptavky");
    const tlacitko = document.getElementById("odeslat-poptavku");
    const textTlacitka = tlacitko.textContent;

    function zkontroluj() {
      const h = Object.fromEntries(["jmeno", "email", "telefon", "zprava"].map((k) => [k, form.elements[k].value.trim()]));
      const chyby = [];
      const pole = [];
      if (h.jmeno.length < 2) chyby.push("Vyplňte jméno a příjmení."), pole.push("jmeno");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(h.email)) chyby.push("Zadejte platný e-mail."), pole.push("email");
      if (h.telefon && !/^\+?[0-9 ]{9,20}$/.test(h.telefon)) chyby.push("Zadejte platné telefonní číslo, nebo pole nechte prázdné."), pole.push("telefon");
      if (!h.zprava) chyby.push("Napište nám prosím zprávu."), pole.push("zprava");
      form.querySelectorAll(".input").forEach((el) => el.setAttribute("aria-invalid", String(pole.includes(el.name))));
      box.innerHTML = chyby.map(esc).join("<br />");
      box.hidden = chyby.length === 0;
      if (pole.length) form.elements[pole[0]].focus();
      return chyby.length ? null : h;
    }

    // Ověření „nejste robot“ (Cloudflare Turnstile) nad tlačítkem; token ověří Edge Function na serveru.
    const overeni = window.FilaraOvereni.vloz(document.getElementById("overeni-poptavky"), "poptavka");

    let odesilam = false;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (odesilam) return;
      const h = zkontroluj();
      if (!h) return;
      const token = overeni.token();
      if (!token) {
        box.innerHTML = hlaskaBezOvereni(overeni, p ? "poptávku" : "zprávu");
        box.hidden = false;
        return;
      }
      odesilam = true;
      tlacitko.disabled = true;
      tlacitko.textContent = "Odesílám…";
      try {
        await window.FilaraKatalog.vytvorPoptavku({
          ...h,
          produkt_id: p ? p.id : null,
          moznost: vyber?.velikost || null,
          barvy: vyber ? vyber.barvy.map((b) => b.nazev) : [],
        }, token);
      } catch (chyba) {
        console.error("Poptávku se nepodařilo odeslat:", chyba);
        box.innerHTML =
          (chyba.kod === "neplatna_poptavka" || chyba.kod === "limit_poptavek") && chyba.hint
            ? esc(chyba.hint)
            : chyba.kod === "turnstile_neovereno"
              ? `Nepodařilo se ověřit, že nejste robot. Potvrďte prosím ověření nad tlačítkem a ${p ? "poptávku" : "zprávu"} odešlete znovu.`
              : chyba.kod === "limit_ip"
                ? `Z vaší internetové adresy jsme v poslední hodině přijali příliš mnoho zpráv. Zkuste to prosím později nebo nám <a class="link" href="mailto:${esc(OBCHOD.email)}">napište</a>.`
                : `Zprávu se teď nepodařilo odeslat, spojení s naším obchodem nefunguje. Zkuste to prosím za chvíli znovu, nebo nám napište na <a class="link" href="mailto:${esc(OBCHOD.email)}">${esc(OBCHOD.email)}</a>.`;
        box.hidden = false;
        box.scrollIntoView({ behavior: "smooth", block: "center" });
        overeni.reset(); // token jde použít jen jednou
        tlacitko.disabled = false;
        tlacitko.textContent = textTlacitka;
        odesilam = false;
        return;
      }
      // Poděkování místo formuláře (e-mailem zatím nic neposíláme).
      const dekujeme = document.createElement("div");
      dekujeme.className = "card summary poptavka-form poptavka-dekujeme";
      dekujeme.setAttribute("role", "status");
      dekujeme.innerHTML = `
        <h2>Děkujeme, ${p ? "poptávku" : "zprávu"} jsme přijali</h2>
        <p>Ozveme se vám co nejdříve na e-mail <strong>${esc(h.email)}</strong>.</p>
        <p class="hint">Potvrzení e-mailem zatím neposíláme.</p>
        ${p ? `<a href="#nabidka" class="btn btn-secondary">Zpět na nabídku</a>` : ""}`;
      form.replaceWith(dekujeme);
      dekujeme.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  /* ---------- Obchodní podmínky, reklamace, ochrana údajů (texty v data/podminky.js) ---------- */

  const infoStranky = typeof INFO_STRANKY !== "undefined" ? INFO_STRANKY : [];

  /** Text z podminky.js: {ico} apod. nahradí údaji z OBCHOD, [DOPLNIT: …] zvýrazní žlutě. */
  function infoText(text) {
    // Značky pro [DOPLNIT …] – znaky, které se v textu jinak nevyskytují (přežijí esc i odrážky s dvojtečkou).
    // Dvojtečka uvnitř [DOPLNIT: …] se dočasně schová, jinak by ji popisHtml vzal za „tučný text: popis“.
    const doplnit = (t) => String(t).replace(/\[(DOPLNIT[^\]]*)\]/g, (_, obsah) => "" + obsah.replace(/:/g, "") + "");
    const s = doplnit(text).replace(/\{(\w+)\}/g, (cela, klic) => (klic in OBCHOD ? doplnit(OBCHOD[klic]) : cela));
    return popisHtml(s).replace(//g, '<mark class="doplnit">').replace(//g, "</mark>").replace(//g, ":");
  }

  function infoStranka(adresa) {
    const s = infoStranky.find((x) => x.adresa === adresa);
    return `
      <div class="container page prose">
        <h1 class="chrome-text">${esc(s.nadpis)}</h1>
        <div class="card detail-desc info-text">${infoText(s.text)}</div>
      </div>`;
  }

  function nenalezeno() {
    return `<div class="container page" style="text-align:center"><h1 class="chrome-text">Stránka nenalezena</h1><p class="empty" style="margin:16px 0 32px">Tahle stránka se asi ještě tiskne… nebo neexistuje.</p><a href="#nabidka" class="btn btn-primary">Zpět na nabídku</a></div>`;
  }

  /* ---------- Přepínání stránek ---------- */

  function aktualniStranka() {
    // Poškozená adresa (např. ručně přepsané %) nesmí shodit celý web – ukáže se „Stránka nenalezena“.
    try {
      // Část za „?“ (upřesnění poptávky) čte jen stránka poptávky, viz vyberZAdresy().
      return decodeURIComponent(location.hash.replace(/^#\/?/, "").split("?")[0]).split("/");
    } catch {
      return ["nenalezeno"];
    }
  }

  // Stránky, které bez katalogu z databáze nejdou ukázat.
  const STRANKY_S_KATALOGEM = ["nabidka", "produkty", "produkt", "kosik", "poptavka"];

  function zobraz(volby = {}) {
    const [stranka, param] = aktualniStranka();
    document.title = `${OBCHOD.nazev} – 3D tisk Únětice | dekorace, zvířátka a dárky z 3D tiskárny`;

    if (STRANKY_S_KATALOGEM.includes(stranka) && stavKatalogu !== "ok") app.innerHTML = stavKataloguHtml();
    else if (!stranka) app.innerHTML = uvod();
    else if (stranka === "nabidka" || stranka === "produkty") {
      app.innerHTML = nabidka(param);
      napojNabidku();
    } else if (stranka === "produkt") {
      app.innerHTML = detail(param);
      napojDetail(param);
    } else if (stranka === "kosik") {
      app.innerHTML = kosikStranka();
      napojKosik();
    } else if (stranka === "o-nas") app.innerHTML = oNas();
    else if (stranka === "kontakt") {
      app.innerHTML = kontakt();
      napojPoptavku(null);
    } else if (stranka === "poptavka") {
      app.innerHTML = poptavkaStranka(param);
      napojPoptavku(najdiProdukt(param) || null);
    }
    else if (stranka === "dekujeme") {
      app.innerHTML = dekujeme();
      napojDekujeme();
    }
    else if (infoStranky.some((s) => s.adresa === stranka)) app.innerHTML = infoStranka(stranka);
    else app.innerHTML = nenalezeno();

    const aktivni = stranka === "produkt" || stranka === "produkty" ? "nabidka" : stranka;
    document.querySelectorAll(".nav a, .cart-link").forEach((a) => {
      if (a.getAttribute("href") === `#${aktivni}`) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    if (!volby.zachovatPosun) window.scrollTo(0, 0);
  }

  /** Načte katalog z databáze; pak překreslí stránku, která na něj čekala. */
  async function nactiKatalog() {
    stavKatalogu = "nacita";
    try {
      if (!window.FilaraKatalog) throw new Error("Soubor js/katalog.js se nenačetl.");
      prevezmiKatalog(await window.FilaraKatalog.nacti());
      kosik = nactiKosik();
      stavKatalogu = "ok";
      aktualizujPocet();
    } catch (chyba) {
      console.error("Katalog z databáze se nepodařilo načíst:", chyba);
      stavKatalogu = "chyba";
    }
    const [stranka] = aktualniStranka();
    if (!stranka || STRANKY_S_KATALOGEM.includes(stranka)) zobraz({ zachovatPosun: true });
  }

  app.addEventListener("click", (e) => {
    if (!e.target.closest("[data-znovu-nacist]")) return;
    nactiKatalog(); // hned přepne stav na „nacita“, takže zobraz() ukáže „Načítám…“
    zobraz({ zachovatPosun: true });
  });

  document.querySelectorAll("[data-shop-name]").forEach((el) => (el.textContent = OBCHOD.nazev));
  document.querySelectorAll("[data-shop-email]").forEach((el) => {
    el.textContent = OBCHOD.email;
    el.href = `mailto:${OBCHOD.email}`;
  });
  document.querySelectorAll("[data-shop-phone]").forEach((el) => (el.textContent = OBCHOD.telefon));
  document.querySelectorAll("[data-shop-instagram]").forEach((el) => {
    el.hidden = !OBCHOD.instagram;
    if (OBCHOD.instagram) el.innerHTML = odkazInstagram();
  });
  document.getElementById("info-odkazy").innerHTML = infoStranky.map((s) => `<a href="#${esc(s.adresa)}">${esc(s.nadpis)}</a>`).join("");

  // Klik na logo/název vždy vrátí na úvod – i když už na úvodu jsme (odroluje nahoru).
  document.querySelectorAll(".brand").forEach((a) =>
    a.addEventListener("click", (e) => {
      e.preventDefault();
      if (location.hash) history.pushState(null, "", location.pathname + location.search);
      posledniAdresa = location.href;
      zobraz();
    }),
  );
  // Změna # vyvolá „popstate“ i „hashchange“ – vykreslíme jen jednou.
  let posledniAdresa = location.href;
  function priZmeneAdresy() {
    if (location.href === posledniAdresa) return;
    posledniAdresa = location.href;
    zobraz();
  }
  // Opakovaný klik na „Nabídka“ v liště, když už nabídku máme otevřenou, ji znovu zamíchá a zruší filtr.
  document.querySelector('.nav a[href="#nabidka"]').addEventListener("click", (e) => {
    if (location.hash !== "#nabidka") return;
    e.preventDefault();
    zobraz();
  });
  window.addEventListener("popstate", priZmeneAdresy);
  window.addEventListener("hashchange", priZmeneAdresy);
  aktualizujPocet();
  zobraz();
  nactiKatalog();
})();
