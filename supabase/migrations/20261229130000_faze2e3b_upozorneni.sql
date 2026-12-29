-- =====================================================================
-- Filara – fáze 2, krok 2e-3b: sjednocení textů upozornění (nic se neopakuje)
--
-- Pouští se po 20261229120000_faze2e3_kategorie.sql (SQL Editor → vložit → Run).
-- Celý skript běží v jedné transakci. Mění jen texty upozornění, nic nemaže, tabulky ani práva nemění.
-- Co udělal, vypíše v záložce Messages / Notices (řádky „2e-3b: …“).
-- Pořadí vůči webu nevadí: starý i nový web s novými texty funguje (nový web je jen poskládá lépe).
--
-- Upozornění na detailu výrobku je od 2e-3b jeden odstavec (js/app.js, pravidla u OBCHOD v data/produkty.js):
--   1. věta o věku: upozornění kategorie výrobku, nebo když žádné nemá, OBCHOD.upozorneniVek
--      („Nevhodné pro děti do 3 let.“) – nikdy obojí,
--   2. OBCHOD.upozorneni („Obsahuje drobné díly. Nedávejte do úst. PLA měkne od cca 55 °C.“),
--   3. vlastní upozornění výrobku.
-- Proto se z textů v databázi odstraní, co už říká jiná část:
--   a) kategorie (Sběratelské figurky, Antistres): „Nevhodné pro děti do 14 let.“ (věk je už v „od 14 let“),
--   b) ohební hadi a drak: „drobné“ (drobné díly jsou ve společném upozornění),
--   c) podtácky: teplota PLA (je ve společném upozornění).
-- Mění se jen přesně původní texty z migrací 2e-1 a 2e-3; ručně upravený text zůstane, jak je.
-- =====================================================================

begin;

comment on column public.kategorie.upozorneni is
  'Upozornění kategorie (nepovinné, veřejné). Na webu u každého výrobku v kategorii NAHRADÍ větu o věku ze společného upozornění (OBCHOD.upozorneniVek), proto má obsahovat věk, např. „Sběratelský předmět, není hračka, od 14 let.“';

comment on column public.produkty.upozorneni is
  'Vlastní upozornění výrobku (nepovinné, veřejné), na webu na konci odstavce Upozornění. Neopakovat, co je ve společném upozornění (věk, drobné díly, teplota PLA).';

do $$
declare
  r record;
begin
  -- a) Kategorie
  for r in
    update public.kategorie
       set upozorneni = 'Sběratelský předmět, není hračka, od 14 let.'
     where upozorneni = 'Sběratelský předmět, není hračka, od 14 let. Nevhodné pro děti do 14 let.'
    returning nazev, upozorneni
  loop
    raise notice '2e-3b: kategorie % → „%“', r.nazev, r.upozorneni;
  end loop;

  -- b), c) Výrobky
  for r in
    update public.produkty
       set upozorneni = trim(replace(replace(upozorneni,
             'Obsahuje pohyblivé a drobné části.', 'Obsahuje pohyblivé části.'),
             'Nedávejte horké hrnky, PLA se deformuje od cca 55 °C.', 'Nedávejte na ně horké hrnky.')),
           upraveno = now()
     where position('Obsahuje pohyblivé a drobné části.' in upozorneni) > 0
        or position('Nedávejte horké hrnky, PLA se deformuje od cca 55 °C.' in upozorneni) > 0
    returning id, upozorneni
  loop
    raise notice '2e-3b: výrobek % → „%“', r.id, r.upozorneni;
  end loop;

  -- Kontrola: texty, které by se s novým skládáním mohly opakovat (ručně upravené), jen vypsat k ruční kontrole.
  for r in
    select 'výrobek ' || id as kde, upozorneni from public.produkty
     where upozorneni ~* '(let|drobn|°C|hračka)'
    union all
    select 'kategorie ' || nazev, upozorneni from public.kategorie
     where upozorneni ~* '(do 3 let|drobn|°C)' or (upozorneni ~* 'let' and upozorneni ~* 'nevhodné')
  loop
    raise notice '2e-3b: ZKONTROLUJTE ručně (může se opakovat se společným upozorněním): % – „%“', r.kde, r.upozorneni;
  end loop;
end $$;

commit;
