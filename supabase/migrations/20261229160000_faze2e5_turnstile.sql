-- =====================================================================
-- Filara – fáze 2, krok 2e-5: ověření Turnstile a limit z jedné IP adresy
--
-- Pouští se po 20261229150000_faze2e4_ruseni.sql (SQL Editor → vložit → Run).
-- Celý skript běží v jedné transakci. Žádná data nemaže ani nepřepisuje.
--
-- Objednávka a poptávka teď vznikají JEN přes Edge Function „odeslani“
-- (supabase/functions/odeslani/index.ts). Ta ověří token Cloudflare Turnstile, zkontroluje
-- limit 5 objednávek a 5 poptávek za hodinu z jedné IP adresy a teprve pak zavolá
-- vytvor_objednavku / vytvor_poptavku jako service_role.
--
-- !!! POŘADÍ NASAZENÍ NA OSTRÉM PROJEKTU (Filip) !!!
--   Po tomto skriptu starý web (volá vytvor_objednavku přímo) objednávky NEODEŠLE.
--   Proto v tomto pořadí a rychle za sebou:
--   1. Cloudflare → Turnstile → widget: v Hostname Management musí být filara3dtisk.cz
--      a www.filara3dtisk.cz. Site key 0x4AAAAAAGGubu4fq9vsyBAt, secret key si zkopírujte.
--   2. Supabase (ostrý projekt) → Edge Functions → Secrets: přidat
--        TURNSTILE_SECRET_KEY = secret key widgetu z Cloudflare (NE testovací 1x000…AA)
--        IP_HASH_SALT         = dlouhý náhodný text (aspoň 32 znaků, jiný než na vývojovém projektu)
--   3. Nahrát funkci „odeslani“ (obsah supabase/functions/odeslani/index.ts),
--      s VYPNUTÝM „Verify JWT“ (Enforce JWT verification). Postup je v hlavičce index.ts.
--   4. Zapnuté pg_cron (už je z kroku 2e-4) – jinak skript skončí chybou „chybi_pg_cron“.
--   5. Pustit tento skript.
--   6. Nasadit web: v js/config.js turnstileSiteKey = "0x4AAAAAAGGubu4fq9vsyBAt"
--      (a supabaseUrl/supabaseKey ostrého projektu).
--   7. Vyzkoušet jednu objednávku a jednu poptávku na filara3dtisk.cz.
--   Kontrola úlohy:  select jobname, schedule, command, active from cron.job;
--
-- 1. limity_ip: jeden řádek = jeden pokus o objednávku / poptávku, který prošel Turnstile.
--    IP adresa se NEUKLÁDÁ: jen SHA-256 z (sůl + IP), sůl je v Secret IP_HASH_SALT
--    (zná ji jen Edge Function). Tabulku nesmí číst nikdo přes API (anon, přihlášený, admin
--    ani service_role); vidět je jen v SQL Editoru.
-- 2. zapis_pokus_ip(): atomicky zkontroluje limit (5 za poslední hodinu na IP a druh)
--    a zapíše pokus. Opakované odeslání téže objednávky (stejný klic_odeslani) se nepočítá
--    znovu, takže ochrana proti dvojímu odeslání funguje i po dosažení limitu.
--    uvolni_pokus_ip(): když databáze objednávku/poptávku odmítne (např. vyprodáno),
--    nic nevzniklo a pokus se z limitu vrátí. Obě smí volat jen service_role (Edge Function).
-- 3. smaz_stare_limity_ip(): maže záznamy starší 24 hodin, pg_cron každou hodinu.
-- 4. vytvor_objednavku a vytvor_poptavku už nesmí volat anon ani authenticated
--    (ani admin), jen service_role. Ostatní práva (katalog, admin, nastavení) se nemění.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Tabulka pokusů
-- ---------------------------------------------------------------------

create table public.limity_ip (
  id        bigint generated always as identity primary key,
  ip_hash   text not null check (ip_hash ~ '^[0-9a-f]{64}$'),
  druh      text not null check (druh in ('objednavka', 'poptavka')),
  klic      text check (length(klic) <= 100),
  vytvoreno timestamptz not null default now()
);
comment on table public.limity_ip is
  'Pokusy o objednávku/poptávku pro limit z jedné IP. Jen hash IP se solí (Secret IP_HASH_SALT), '
  'žádná čitelná IP. Přes API nečitelné. Záznamy starší 24 h maže pg_cron.';

create index limity_ip_hledani on public.limity_ip (ip_hash, druh, vytvoreno);
create index limity_ip_stari on public.limity_ip (vytvoreno);

-- RLS bez jediného pravidla = přes API nic. Navíc žádná práva (Supabase je u nových tabulek
-- rozdává anon, authenticated i service_role automaticky, proto je výslovně odebíráme).
alter table public.limity_ip enable row level security;
revoke all on public.limity_ip from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2. Kontrola a zápis pokusu
--
-- Vrací {"povoleno": true, "id": 123}  – pokus zapsán (id pro případné uvolnění),
--        {"povoleno": true, "id": null} – opakované odeslání se stejným klíčem, nepočítá se,
--        {"povoleno": false}            – limit vyčerpán.
-- ---------------------------------------------------------------------

create function public.zapis_pokus_ip(p_ip_hash text, p_druh text, p_klic text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_limit constant integer  := 5;
  c_okno  constant interval := interval '1 hour';
  v_pocet integer;
  v_id    bigint;
begin
  if p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'neplatny_pokus' using detail = 'Neplatný hash IP.';
  end if;
  if p_druh is null or p_druh not in ('objednavka', 'poptavka') then
    raise exception 'neplatny_pokus' using detail = 'Neplatný druh.';
  end if;
  p_klic := nullif(left(trim(coalesce(p_klic, '')), 100), '');

  -- Zámek na IP a druh do konce transakce: dva souběžné pokusy nespočítají stejný stav.
  perform pg_advisory_xact_lock(hashtextextended('filara-limit-ip:' || p_druh || ':' || p_ip_hash, 0));

  if p_klic is not null and exists (
       select 1 from public.limity_ip l
        where l.ip_hash = p_ip_hash and l.druh = p_druh and l.klic = p_klic
          and l.vytvoreno > now() - c_okno) then
    return jsonb_build_object('povoleno', true, 'id', null);
  end if;

  select count(*) into v_pocet from public.limity_ip l
   where l.ip_hash = p_ip_hash and l.druh = p_druh and l.vytvoreno > now() - c_okno;
  if v_pocet >= c_limit then
    return jsonb_build_object('povoleno', false);
  end if;

  insert into public.limity_ip (ip_hash, druh, klic) values (p_ip_hash, p_druh, p_klic)
  returning id into v_id;
  return jsonb_build_object('povoleno', true, 'id', v_id);
end;
$$;

-- Databáze objednávku/poptávku odmítla (nic nevzniklo) → pokus se do limitu nepočítá.
create function public.uvolni_pokus_ip(p_id bigint)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  delete from public.limity_ip where id = p_id;
$$;

revoke execute on function public.zapis_pokus_ip(text, text, text), public.uvolni_pokus_ip(bigint)
  from public, anon, authenticated;
grant execute on function public.zapis_pokus_ip(text, text, text), public.uvolni_pokus_ip(bigint)
  to service_role;

-- ---------------------------------------------------------------------
-- 3. Mazání záznamů starších 24 hodin (p_ted jen pro testy). Vrací počet smazaných.
-- ---------------------------------------------------------------------

create function public.smaz_stare_limity_ip(p_ted timestamptz default now())
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_pocet integer;
begin
  delete from public.limity_ip where vytvoreno < p_ted - interval '24 hours';
  get diagnostics v_pocet = row_count;
  return v_pocet;
end;
$$;

-- Jen vlastník (postgres / pg_cron).
revoke execute on function public.smaz_stare_limity_ip(timestamptz)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. Objednávku a poptávku smí vytvořit jen Edge Function (service_role)
-- ---------------------------------------------------------------------

revoke execute on function public.vytvor_objednavku(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.vytvor_poptavku(jsonb) from public, anon, authenticated;
grant execute on function public.vytvor_objednavku(jsonb, jsonb) to service_role;
grant execute on function public.vytvor_poptavku(jsonb) to service_role;

comment on function public.vytvor_poptavku(jsonb) is
  'Poptávka z webu (i bez přihlášení). Volá jen Edge Function „odeslani“ (service_role) po ověření Turnstile '
  'a limitu IP. Kontroluje údaje, výrobek bere z databáze, nejvýš 3 nevyřízené na e-mail. Nic nevrací.';

-- ---------------------------------------------------------------------
-- 5. Naplánování mazání (pg_cron), každou hodinu v 17. minutě.
-- cron.schedule se stejným názvem úlohu přepíše, skript jde tedy pustit i znovu.
-- ---------------------------------------------------------------------
-- >>> pg_cron

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise exception 'chybi_pg_cron'
      using hint = 'Nejdřív zapněte rozšíření pg_cron: Dashboard → Database → Extensions → pg_cron → Enable. Pak skript pusťte znovu.';
  end if;
end;
$$;

select cron.schedule('filara-smaz-limity-ip', '17 * * * *', 'select public.smaz_stare_limity_ip()');

-- <<< pg_cron

commit;
