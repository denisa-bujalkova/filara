// =====================================================================
// Filara – Edge Function „odeslani“ (krok 2e-5)
//
// Jediná cesta, jak z webu vytvořit objednávku nebo poptávku:
//   1. povolí jen volání z webu Filary (CORS + kontrola hlavičky Origin),
//   2. ověří token Cloudflare Turnstile u Cloudflare (siteverify) se Secret TURNSTILE_SECRET_KEY,
//   3. zkontroluje limit 5 objednávek a 5 poptávek za hodinu z jedné IP adresy
//      (do databáze jde jen SHA-256 ze soli IP_HASH_SALT a IP, nikdy čitelná IP),
//   4. zavolá vytvor_objednavku / vytvor_poptavku a vrátí jejich odpověď beze změny.
// Databázové funkce smí od migrace 20261229160000_faze2e5_turnstile.sql volat jen service_role,
// takže ochranu nejde obejít voláním databáze napřímo.
//
// Požadavek (POST, JSON):
//   { "druh": "objednavka", "token": "<Turnstile>", "zakaznik": {…}, "polozky": […] }
//   { "druh": "poptavka",   "token": "<Turnstile>", "poptavka": {…} }
// Chyby této funkce mají tvar jako chyby databáze: { code: "FILARA", message: "<kód>", hint: "<česky>" }
//   turnstile_neovereno (403), limit_ip (429), nepovoleny_puvod (403), neplatny_pozadavek (400),
//   chyba_nastaveni (500), spojeni_s_databazi (502/504, code prázdný = web ukáže „spojení nefunguje“).
//
// Proměnné prostředí:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (příp. SUPABASE_SECRET_KEYS) – dává Supabase sám,
//     nikam se nezadávají a v repu ani v prohlížeči nejsou.
//   TURNSTILE_SECRET_KEY – Secret, zadává se ručně (Edge Functions → Secrets).
//   IP_HASH_SALT         – Secret, zadává se ručně: dlouhý náhodný text (aspoň 32 znaků).
//
// !!! NA OSTRÉM PROJEKTU (Filip) !!!  Pořadí viz i hlavička migrace 20261229160000_faze2e5_turnstile.sql.
//   1. Cloudflare dashboard → Turnstile → widget Filara → Hostname Management:
//      filara3dtisk.cz a www.filara3dtisk.cz. Zkopírovat jeho Secret Key.
//   2. Supabase (ostrý projekt) → Edge Functions → Secrets → Add new secret:
//        TURNSTILE_SECRET_KEY = Secret Key ostrého widgetu (ne testovací 1x000…AA!)
//        IP_HASH_SALT         = nový náhodný text, např. z: openssl rand -hex 32
//                               (jiný než na vývojovém projektu; po změně se limity „vynulují“)
//   3. Edge Functions → Deploy a new function → Via Editor → název „odeslani“ →
//      vložit celý tento soubor → Deploy. V nastavení funkce (Details) VYPNOUT
//      „Enforce JWT verification“ (Verify JWT) – funkce je veřejná, chrání ji Turnstile a limit.
//      Nebo přes CLI:  npx supabase functions deploy odeslani --no-verify-jwt --project-ref <ref>
//   4. Pustit migraci 20261229160000_faze2e5_turnstile.sql.
//   5. Web: v js/config.js turnstileSiteKey = "0x4AAAAAAGGubu4fq9vsyBAt" a nasadit.
//   6. Zkusit objednávku a poptávku na https://filara3dtisk.cz.
//   Při přidání další domény webu ji doplňte do POVOLENE_PUVODY níže i do Cloudflare.
// =====================================================================

const POVOLENE_PUVODY = [
  "https://filara3dtisk.cz",
  "https://www.filara3dtisk.cz",
  "http://127.0.0.1:5500", // vývoj (Live Server)
  "http://localhost:5500", // vývoj (Live Server)
];

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const MAX_TELO = 100_000; // znaků JSONu; objednávka má nejvýš desítky položek
const CEKANI_CLOUDFLARE_MS = 10_000;
const CEKANI_DATABAZE_MS = 25_000;

type Env = (nazev: string) => string | undefined;

const HLASKY: Record<string, string> = {
  turnstile_neovereno: "Nepodařilo se ověřit, že nejste robot. Potvrďte prosím ověření a odešlete formulář znovu.",
  limit_ip: "Z vaší internetové adresy jsme přijali příliš mnoho požadavků. Zkuste to prosím později nebo nám napište.",
  nepovoleny_puvod: "Formulář lze odeslat jen z webu filara3dtisk.cz.",
  neplatny_pozadavek: "Formulář se nepodařilo odeslat. Obnovte prosím stránku a zkuste to znovu.",
  chyba_nastaveni: "Formulář se teď nepodařilo odeslat. Zkuste to prosím později nebo nám napište.",
};

function corsHlavicky(puvod: string | null): Record<string, string> {
  const h: Record<string, string> = { Vary: "Origin" };
  if (puvod && POVOLENE_PUVODY.includes(puvod)) {
    h["Access-Control-Allow-Origin"] = puvod;
    h["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    h["Access-Control-Allow-Headers"] = "authorization, x-client-info, apikey, content-type";
    h["Access-Control-Max-Age"] = "86400";
  }
  return h;
}

function chyba(cors: Record<string, string>, status: number, kod: string, code = "FILARA"): Response {
  return new Response(JSON.stringify({ code, message: kod, hint: HLASKY[kod] || "", details: null }), {
    status,
    headers: { ...cors, "Content-Type": "application/json; charset=utf-8" },
  });
}

/** IP klienta. cf-connecting-ip a x-real-ip nastavuje proxy před funkcí; x-forwarded-for až jako poslední možnost. */
export function ipKlienta(req: Request): string {
  const cf = req.headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  const real = req.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const xff = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return xff || "";
}

export async function hashIp(sul: string, ip: string): Promise<string> {
  const data = new TextEncoder().encode(`${sul}|${ip}`);
  const otisk = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(otisk)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Klíč k databázi – jen z proměnných, které Supabase funkci dává sám. */
function klicDatabaze(env: Env): string {
  const stary = env("SUPABASE_SERVICE_ROLE_KEY");
  if (stary) return stary;
  try {
    const nove = JSON.parse(env("SUPABASE_SECRET_KEYS") || "{}");
    if (typeof nove?.default === "string") return nove.default;
  } catch {
    /* níže chyba nastavení */
  }
  return "";
}

const jeObjekt = (x: unknown) => typeof x === "object" && x !== null && !Array.isArray(x);

export async function zpracuj(req: Request, env: Env, fetchFn: typeof fetch = fetch): Promise<Response> {
  const puvod = req.headers.get("origin");
  const cors = corsHlavicky(puvod);

  // Prohlížeč posílá Origin vždy; jiný web než Filara dostane odmítnutí (a bez CORS odpověď nepřečte).
  if (puvod !== null && !POVOLENE_PUVODY.includes(puvod)) return chyba(cors, 403, "nepovoleny_puvod");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return chyba({ ...cors, Allow: "POST, OPTIONS" }, 405, "neplatny_pozadavek");

  // --- Nastavení ---
  const tajnyTurnstile = env("TURNSTILE_SECRET_KEY") || "";
  const sul = env("IP_HASH_SALT") || "";
  const url = (env("SUPABASE_URL") || "").replace(/\/+$/, "");
  const klic = klicDatabaze(env);
  const chybi = [
    !tajnyTurnstile && "TURNSTILE_SECRET_KEY",
    sul.length < 16 && "IP_HASH_SALT (aspoň 16 znaků)",
    !url && "SUPABASE_URL",
    !klic && "SUPABASE_SERVICE_ROLE_KEY",
  ].filter(Boolean);
  if (chybi.length) {
    console.error("Chybí nastavení funkce:", chybi.join(", "));
    return chyba(cors, 500, "chyba_nastaveni");
  }

  // --- Požadavek ---
  let telo: Record<string, unknown>;
  try {
    const text = await req.text();
    if (text.length > MAX_TELO) return chyba(cors, 413, "neplatny_pozadavek");
    telo = JSON.parse(text);
  } catch {
    return chyba(cors, 400, "neplatny_pozadavek");
  }
  if (!jeObjekt(telo)) return chyba(cors, 400, "neplatny_pozadavek");

  const druh = telo.druh;
  let funkce: string;
  let parametry: Record<string, unknown>;
  let klicOdeslani: string | null = null;
  if (druh === "objednavka" && jeObjekt(telo.zakaznik) && Array.isArray(telo.polozky)) {
    funkce = "vytvor_objednavku";
    parametry = { zakaznik: telo.zakaznik, polozky: telo.polozky };
    const k = (telo.zakaznik as Record<string, unknown>).klic_odeslani;
    if (typeof k === "string" && /^[0-9a-f-]{36}$/i.test(k)) klicOdeslani = k.toLowerCase();
  } else if (druh === "poptavka" && jeObjekt(telo.poptavka)) {
    funkce = "vytvor_poptavku";
    parametry = { poptavka: telo.poptavka };
  } else {
    return chyba(cors, 400, "neplatny_pozadavek");
  }

  const token = telo.token;
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) {
    return chyba(cors, 403, "turnstile_neovereno");
  }

  // --- 1. Turnstile ---
  const ip = ipKlienta(req);
  try {
    const form = new URLSearchParams({ secret: tajnyTurnstile, response: token });
    if (ip) form.set("remoteip", ip);
    const r = await fetchFn(SITEVERIFY, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(CEKANI_CLOUDFLARE_MS),
    });
    const vysledek = await r.json();
    if (vysledek?.success !== true) {
      console.warn("Turnstile neověřil:", JSON.stringify(vysledek?.["error-codes"] ?? []));
      return chyba(cors, 403, "turnstile_neovereno");
    }
  } catch (e) {
    console.error("Turnstile siteverify nedostupné:", String(e));
    return chyba(cors, 503, "turnstile_neovereno");
  }

  // --- Volání databáze (PostgREST) jako service_role ---
  const hlavicky: Record<string, string> = { apikey: klic, "Content-Type": "application/json" };
  if (!klic.startsWith("sb_")) hlavicky.Authorization = `Bearer ${klic}`; // starý klíč (JWT)
  const rpc = (nazev: string, args: unknown, cekani = CEKANI_DATABAZE_MS) =>
    fetchFn(`${url}/rest/v1/rpc/${nazev}`, {
      method: "POST",
      headers: hlavicky,
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(cekani),
    });

  // --- 2. Limit z jedné IP ---
  if (!ip) console.warn("Požadavek bez IP adresy v hlavičkách – limit se počítá společně pro všechny takové.");
  let idPokusu: number | null = null;
  try {
    const r = await rpc("zapis_pokus_ip", {
      p_ip_hash: await hashIp(sul, ip || "neznama"),
      p_druh: druh,
      p_klic: klicOdeslani,
    }, CEKANI_CLOUDFLARE_MS);
    if (!r.ok) throw new Error(`zapis_pokus_ip HTTP ${r.status}: ${await r.text()}`);
    const v = await r.json();
    if (v?.povoleno !== true) return chyba(cors, 429, "limit_ip");
    idPokusu = typeof v.id === "number" ? v.id : null;
  } catch (e) {
    console.error("Limit IP nejde zkontrolovat:", String(e));
    return chyba(cors, 502, "spojeni_s_databazi", "");
  }

  // --- 3. Objednávka / poptávka ---
  let odpoved: Response;
  try {
    odpoved = await rpc(funkce, parametry);
  } catch (e) {
    // Nevíme, jestli objednávka vznikla – pokus zůstává započtený. Opakované odeslání
    // se stejným klic_odeslani vrátí tu první a do limitu se nepočítá.
    console.error(`${funkce} bez odpovědi:`, String(e));
    return chyba(cors, 504, "spojeni_s_databazi", "");
  }
  const text = await odpoved.text();
  if (!odpoved.ok && idPokusu !== null) {
    // Databáze požadavek odmítla (transakce se vrátila, nic nevzniklo) → do limitu se nepočítá.
    try {
      await rpc("uvolni_pokus_ip", { p_id: idPokusu }, CEKANI_CLOUDFLARE_MS);
    } catch (e) {
      console.warn("Pokus se nepodařilo uvolnit:", String(e));
    }
  }
  const prazdna = odpoved.status === 204 || odpoved.status === 205 || odpoved.status === 304;
  return new Response(prazdna ? null : text, {
    status: odpoved.status,
    headers: { ...cors, "Content-Type": odpoved.headers.get("content-type") || "application/json; charset=utf-8" },
  });
}

// V Supabase (Deno) se funkce spustí; v testech (Node) se jen importuje zpracuj().
const deno = (globalThis as { Deno?: { serve: (h: (r: Request) => Promise<Response>) => unknown; env: { get: (n: string) => string | undefined } } }).Deno;
if (deno) deno.serve((req) => zpracuj(req, (n) => deno.env.get(n)));
