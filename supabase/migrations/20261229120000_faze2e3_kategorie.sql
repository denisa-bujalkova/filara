-- =====================================================================
-- Filara – fáze 2, krok 2e-3: kategorie Sběratelské figurky a Antistres, upozornění kategorie,
-- upozornění u výrobků z Domácnosti
--
-- Pouští se po 20261218130000_faze2e2_poptavky.sql (SQL Editor → vložit → Run).
-- Celý skript běží v jedné transakci: když cokoli selže, nezmění se nic.
-- Funguje na databázi, kde už výrobky jsou (mění je podle id). Co udělal, vypíše v záložce
-- Messages / Notices (řádky „2e-3: …“).
--
-- POZOR na pořadí: skript pusťte DŘÍV, než se nasadí nový web (js/katalog.js už sloupec
-- kategorie.upozorneni načítá; bez něj by se katalog na webu nenačetl).
--
-- 1. kategorie.upozorneni: nepovinný text (nejvýš 500 znaků). Na detailu výrobku se ukáže za
--    společným upozorněním (OBCHOD.upozorneni) u každého výrobku v kategorii, i u nově přidaných.
--    Tabulku kategorie čte každý, text je tedy veřejný. Měnit ho smí jen admin (stávající RLS „admin meni“).
-- 2. Nové kategorie „Sběratelské figurky“ a „Antistres“ (na konec nabídky) s upozorněním
--    „Sběratelský předmět, není hračka, od 14 let. Nevhodné pro děti do 14 let.“
-- 3. Kategorie „Fidgety“ se smaže. Výrobky v ní (v testovacích datech žádné nejsou) se nejdřív
--    přidají do kategorie Antistres; skript zkontroluje, že žádný nezůstal bez náhrady.
-- 4. Ohební hadi a draci: ze Zvířat do Sběratelských figurek (seznam id níže).
-- 5. Vlastní upozornění u hadů a draka: věta „Nevhodné pro děti do 14 let“ je teď v upozornění
--    kategorie, u výrobku se zkrátí (jen tam, kde je text beze změny z 2e-1).
-- 6. Vlastní upozornění u podtácků, váz a misky (přidá se, pokud tam text ještě není).
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Nový sloupec
-- ---------------------------------------------------------------------

alter table public.kategorie
  add column upozorneni text not null default '' check (length(upozorneni) <= 500);

comment on column public.kategorie.upozorneni is
  'Upozornění kategorie (nepovinné), na webu u každého výrobku v kategorii za společným upozorněním z OBCHOD.upozorneni. Veřejné.';

-- ---------------------------------------------------------------------
-- 2.–4. Kategorie
-- ---------------------------------------------------------------------

do $$
declare
  c_text      constant text := 'Sběratelský předmět, není hračka, od 14 let. Nevhodné pro děti do 14 let.';
  -- Ohební hadi a draci, kteří patří do Sběratelských figurek (zadání 2e-3, odsouhlaseno 29. 12. 2026).
  -- Sporné (Hadí vejce, Dračí vejce, chameleoni, Leguán) zůstávají ve Zvířatech.
  c_figurky   constant text[] := array['had', 'had-trnity', 'had-trnity-se-stromem', 'had-hladky-se-stromem', 'had-kogi', 'drak'];
  v_figurky   integer;
  v_antistres integer;
  v_zvirata   integer;
  v_fidgety   integer;
  v_seznam    text;
  v_id        text;
begin
  -- Nové kategorie (pořadí se nastaví níže, až zmizí Fidgety)
  insert into public.kategorie (nazev, poradi) values ('Sběratelské figurky', 0), ('Antistres', 0)
    on conflict (nazev) do nothing;
  select id into strict v_figurky   from public.kategorie where nazev = 'Sběratelské figurky';
  select id into strict v_antistres from public.kategorie where nazev = 'Antistres';
  update public.kategorie set upozorneni = c_text where id in (v_figurky, v_antistres);

  -- Fidgety → Antistres, pak smazat
  select id into v_fidgety from public.kategorie where nazev = 'Fidgety';
  if v_fidgety is null then
    raise notice '2e-3: kategorie Fidgety neexistuje, není co mazat.';
  else
    select string_agg(p.nazev || ' (' || p.id || ')', ', ' order by p.nazev) into v_seznam
      from public.produkt_kategorie x join public.produkty p on p.id = x.produkt_id
     where x.kategorie_id = v_fidgety;
    raise notice '2e-3: výrobky v kategorii Fidgety: %', coalesce(v_seznam, 'žádné');

    insert into public.produkt_kategorie (produkt_id, kategorie_id)
      select produkt_id, v_antistres from public.produkt_kategorie where kategorie_id = v_fidgety
      on conflict do nothing;
    -- Kontrola: žádný výrobek z Fidgety nesmí zůstat bez náhrady.
    if exists (select 1 from public.produkt_kategorie x
                where x.kategorie_id = v_fidgety
                  and not exists (select 1 from public.produkt_kategorie y
                                   where y.produkt_id = x.produkt_id and y.kategorie_id = v_antistres)) then
      raise exception '2e-3: některý výrobek z Fidgety se nepřesunul do Antistres, nic se nemění.';
    end if;
    if v_seznam is not null then
      raise notice '2e-3: přesunuto do Antistres: %', v_seznam;
    end if;
    delete from public.produkt_kategorie where kategorie_id = v_fidgety;
    delete from public.kategorie where id = v_fidgety;   -- trigger pred_smazanim_kategorie ještě jednou ověří, že ji nic nepoužívá
    raise notice '2e-3: kategorie Fidgety smazána.';
  end if;

  -- Nové kategorie na konec nabídky
  update public.kategorie set poradi = (select coalesce(max(poradi), -1) + 1 from public.kategorie where id not in (v_figurky, v_antistres))
   where id = v_figurky;
  update public.kategorie set poradi = (select poradi + 1 from public.kategorie where id = v_figurky)
   where id = v_antistres;

  -- Hadi a draci: Zvířata → Sběratelské figurky
  select id into v_zvirata from public.kategorie where nazev = 'Zvířata';
  foreach v_id in array c_figurky loop
    if not exists (select 1 from public.produkty where id = v_id) then
      raise notice '2e-3: výrobek % v databázi není, přeskočen.', v_id;
      continue;
    end if;
    insert into public.produkt_kategorie (produkt_id, kategorie_id) values (v_id, v_figurky)
      on conflict do nothing;
    delete from public.produkt_kategorie where produkt_id = v_id and kategorie_id = v_zvirata;
    raise notice '2e-3: % → Sběratelské figurky (ze Zvířat odebrán)', (select nazev || ' (' || id || ')' from public.produkty where id = v_id);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 5. Zkrácení vlastního upozornění u výrobků v kategoriích s upozorněním „od 14 let“
--    (jen přesně původní text z 2e-1; ručně upravený text zůstane, jak je)
-- ---------------------------------------------------------------------

do $$
declare
  r record;
begin
  for r in
    update public.produkty p
       set upozorneni = case p.upozorneni
             when 'Nevhodné pro děti do 14 let, obsahuje pohyblivé a drobné části.'
               then 'Obsahuje pohyblivé a drobné části.'
             when 'Nevhodné pro děti do 14 let, obsahuje pohyblivé a drobné části. Pozor na špičaté části.'
               then 'Obsahuje pohyblivé a drobné části. Pozor na špičaté části.'
           end,
           upraveno = now()
     where p.upozorneni in ('Nevhodné pro děti do 14 let, obsahuje pohyblivé a drobné části.',
                            'Nevhodné pro děti do 14 let, obsahuje pohyblivé a drobné části. Pozor na špičaté části.')
       and exists (select 1 from public.produkt_kategorie x join public.kategorie k on k.id = x.kategorie_id
                    where x.produkt_id = p.id and k.upozorneni like '%Nevhodné pro děti do 14 let%')
    returning p.id, p.upozorneni
  loop
    raise notice '2e-3: zkráceno upozornění % → „%“', r.id, r.upozorneni;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 6. Vlastní upozornění u podtácků, váz a misky
--    Text se přidá na konec stávajícího upozornění; je-li už v něm, nic se nemění.
-- ---------------------------------------------------------------------

do $$
declare
  c_podtacky constant text := 'Nedávejte horké hrnky, PLA se deformuje od cca 55 °C.';
  c_vaza     constant text := 'Nenaplňujte vodou, použijte vložku se sklenicí.';
  c_miska    constant text := 'Není určeno ke styku s potravinami, neumývat v myčce.';
  r          record;
begin
  for r in
    select * from (values
      ('podtacky', c_podtacky, 1),
      ('podtacky', c_miska, 2),            -- sada „Podtácky 4 ks + miska“ obsahuje i misku
      ('vaza', c_vaza, 1),                 -- Váza žebrovaná
      ('vaza-strukturovana', c_vaza, 1),   -- Váza
      ('miska-na-pistacie', c_miska, 1)
    ) as t(id, text, poradi) order by id, poradi
  loop
    if not exists (select 1 from public.produkty where id = r.id) then
      raise notice '2e-3: výrobek % v databázi není, upozornění přeskočeno.', r.id;
    elsif exists (select 1 from public.produkty where id = r.id and position(r.text in upozorneni) > 0) then
      raise notice '2e-3: % už upozornění „%“ má.', r.id, r.text;
    else
      update public.produkty
         set upozorneni = trim(upozorneni || ' ' || r.text), upraveno = now()
       where id = r.id;
      raise notice '2e-3: % ← „%“', r.id, r.text;
    end if;
  end loop;
end $$;

commit;
