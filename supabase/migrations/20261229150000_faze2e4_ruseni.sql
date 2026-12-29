-- =====================================================================
-- Filara – fáze 2, krok 2e-4: automatické rušení a mazání objednávek
--
-- Pouští se po 20261229140000_faze2e3c_upozorneni.sql (SQL Editor → vložit → Run).
-- Celý skript běží v jedné transakci. Žádná data nemaže (mazat bude až naplánovaná úloha).
--
-- !!! PŘED SPUŠTĚNÍM NA OSTRÉM PROJEKTU (Filip) !!!
--   Zapněte rozšíření pg_cron: Dashboard → Database → Extensions → vyhledat „pg_cron“ → Enable
--   (schéma nechte výchozí, pg_catalog). Bez něj skript skončí chybou „chybi_pg_cron“
--   a neprovede se nic; po zapnutí ho stačí pustit znovu.
--   Kontrola po spuštění:  select jobname, schedule, command, active from cron.job;
--   Historie běhů:         select * from cron.job_run_details order by start_time desc limit 20;
--
-- 1. Nové sloupce objednávky (zapisuje je jen trigger, admin je přes API měnit nemůže):
--    zruseno           – kdy objednávka přešla do stavu „zrusena“ (od toho se počítají 3 měsíce)
--    zaplaceno_poprve  – kdy byla objednávka POPRVÉ zaplacená; zapíše se při prvním přechodu
--                        do stavu zaplacena / ve_vyrobe / odeslana / vyrizena a už se nikdy nesmaže
--                        (ani když admin vrátí stav na „nova“). Sloupec zaplaceno se při návratu
--                        na „nova“ maže a při přechodu rovnou do „ve_vyrobe“ se nevyplní, proto
--                        na rozpoznání „někdy zaplacená“ nestačí.
-- 2. zrus_nezaplacene_objednavky(): objednávka ve stavu „nova“ se zruší, až skončí celý den
--    splatnosti podle pražského času (i když admin splatnost prodloužil nebo nastavil ručně).
--    Kusy vrátí stávající trigger pri_zmene_stavu_objednavky() – jen jednou.
--    Do poznámky admina se připíše „Zrušeno automaticky: nezaplaceno do splatnosti“.
-- 3. smaz_stare_zrusene_objednavky(): smaže (i s položkami) objednávky zrušené před víc než
--    3 měsíci, které NIKDY nebyly zaplacené. Zaplacená a pak zrušená objednávka je účetní
--    doklad a zůstává. Objednávky zrušené před touto migrací nemají čas zrušení a automaticky
--    se nesmažou nikdy (nejde u nich spolehlivě poznat, jestli byly zaplacené).
-- 4. Naplánování přes pg_cron: rušení každých 15 minut, mazání denně v 1:30 UTC
--    (= 2:30 v zimě / 3:30 v létě pražského času).
--    Obě funkce smí spustit jen vlastník databáze (postgres, pod kterým běží pg_cron),
--    ne nepřihlášený, přihlášený ani admin přes API.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Čas zrušení a čas prvního zaplacení
-- ---------------------------------------------------------------------

alter table public.objednavky
  add column zruseno          timestamptz,
  add column zaplaceno_poprve timestamptz;
comment on column public.objednavky.zruseno is
  'Kdy objednávka přešla do stavu zrusena. Zapisuje trigger. Null u objednávek zrušených před krokem 2e-4.';
comment on column public.objednavky.zaplaceno_poprve is
  'Kdy byla objednávka poprvé zaplacená (první přechod do zaplacena/ve_vyrobe/odeslana/vyrizena). '
  'Zapisuje trigger, nikdy se nemaže. Vyplněné = účetní doklad, automaticky se nesmaže.';

-- Stávající objednávky: zaplacené (nebo dál zpracované) dostanou čas prvního zaplacení.
-- Kde chybí zaplaceno (stav změněn rovnou na „ve výrobě“ apod.), použije se čas této migrace.
update public.objednavky
   set zaplaceno_poprve = coalesce(zaplaceno, now())
 where zaplaceno is not null
    or stav in ('zaplacena', 've_vyrobe', 'odeslana', 'vyrizena');

create function public.zaznamenej_zaplaceni_a_zruseni()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.stav is distinct from old.stav then
    if new.stav in ('zaplacena', 've_vyrobe', 'odeslana', 'vyrizena') and old.zaplaceno_poprve is null then
      new.zaplaceno_poprve := coalesce(new.zaplaceno, now());
    end if;
    if new.stav = 'zrusena' and old.zruseno is null then
      new.zruseno := now();
    end if;
  end if;
  -- Tyto dva sloupce mění jen tento trigger (admin na ně nemá právo, ale pro jistotu):
  if old.zaplaceno_poprve is not null then
    new.zaplaceno_poprve := old.zaplaceno_poprve;
  end if;
  if old.zruseno is not null then
    new.zruseno := old.zruseno;
  end if;
  return new;
end;
$$;
revoke execute on function public.zaznamenej_zaplaceni_a_zruseni() from public, anon, authenticated, service_role;

-- Název řadí trigger až za objednavky_zmena_stavu (spouští se podle abecedy),
-- takže už vidí zaplaceno, které tam zapsal on.
create trigger objednavky_zmena_stavu_zaznam
  before update of stav on public.objednavky
  for each row execute function public.zaznamenej_zaplaceni_a_zruseni();

-- Pro mazání starých zrušených objednávek
create index objednavky_zrusene on public.objednavky (zruseno) where stav = 'zrusena';

-- ---------------------------------------------------------------------
-- 2. Automatické zrušení nezaplacených objednávek po splatnosti
--
-- Zruší se objednávka, jejíž den splatnosti (pražský čas) už celý skončil – tedy až od půlnoci
-- po dni splatnosti. Splatnost z vytvor_objednavku() i z prodluz_splatnost() je 23:59:59
-- posledního pracovního dne; pokud admin zapíše jiný čas, rozhoduje stejně jen datum.
-- Objednávka, se kterou zrovna pracuje admin (zamčený řádek), se přeskočí a zruší se
-- při dalším běhu. Zaplacená mezitím už není ve stavu „nova“, takže se nezruší.
--
-- p_ted jen pro testy; pg_cron volá bez parametru. Vrací počet zrušených objednávek.
-- ---------------------------------------------------------------------

create function public.zrus_nezaplacene_objednavky(p_ted timestamptz default now())
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_pocet integer;
  v_text  constant text := 'Zrušeno automaticky: nezaplaceno do splatnosti';
begin
  update public.objednavky o
     set stav = 'zrusena',
         poznamka_admin = case when trim(o.poznamka_admin) = '' then v_text
                               else o.poznamka_admin || E'\n' || v_text end
   where o.cislo in (
           select x.cislo
             from public.objednavky x
            where x.stav = 'nova'
              and (x.splatnost at time zone 'Europe/Prague')::date
                  < (p_ted at time zone 'Europe/Prague')::date
            order by x.cislo
              for update skip locked)
     and o.stav = 'nova';
  get diagnostics v_pocet = row_count;
  return v_pocet;
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Mazání nezaplacených objednávek zrušených před víc než 3 měsíci
-- Položky se smažou s nimi (on delete cascade). Vrací počet smazaných objednávek.
-- ---------------------------------------------------------------------

create function public.smaz_stare_zrusene_objednavky(p_ted timestamptz default now())
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_pocet integer;
begin
  delete from public.objednavky o
   where o.stav = 'zrusena'
     and o.zruseno is not null
     and o.zruseno < p_ted - interval '3 months'
     and o.zaplaceno_poprve is null
     and o.zaplaceno is null;
  get diagnostics v_pocet = row_count;
  return v_pocet;
end;
$$;

-- Jen vlastník (postgres / pg_cron). Ne nepřihlášený, přihlášený ani admin.
revoke execute on function public.zrus_nezaplacene_objednavky(timestamptz),
                           public.smaz_stare_zrusene_objednavky(timestamptz)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. Naplánování (pg_cron)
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

select cron.schedule('filara-zrus-nezaplacene',   '*/15 * * * *', 'select public.zrus_nezaplacene_objednavky()');
select cron.schedule('filara-smaz-stare-zrusene', '30 1 * * *',   'select public.smaz_stare_zrusene_objednavky()');

-- <<< pg_cron

commit;
