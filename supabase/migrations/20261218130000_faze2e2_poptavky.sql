-- =====================================================================
-- Filara – fáze 2, krok 2e-2: poptávky („Objednat do výroby“ a formulář na stránce Kontakt)
--
-- Pouští se po 20261218120000_faze2e1_upozorneni.sql (SQL Editor → vložit → Run).
-- Celý skript běží v jedné transakci. Žádná data nemaže ani nepřepisuje.
--
-- POZOR na pořadí: skript pusťte DŘÍV, než se nasadí nový web (formulář volá vytvor_poptavku).
--
-- 1. poptavky.upresneni: barva a velikost/varianta, o kterou zákazník žádá (ověřené v databázi).
--    Kontroly délky poznámky admina a indexy pro seznam v adminu a pro limit poptávek.
-- 2. vytvor_poptavku(jsonb): jediná cesta, jak může nepřihlášený poptávku vložit.
--    security definer = zapisuje mimo RLS, ale jen to, co sama zkontroluje:
--     * délky jména, e-mailu, telefonu a zprávy, tvar e-mailu a telefonu,
--     * název výrobku (a barvu, velikost/variantu) bere z databáze podle id, prohlížeči nevěří,
--     * nejvýš 3 nevyřízené poptávky na jeden e-mail (zámek, aby limit neobešlo souběžné odeslání).
--    Nic nevrací (ani id), takže z ní nejde nic vyčíst.
-- 3. Práva: role anon na tabulku poptavky dál nemá žádné právo (číst, měnit ani mazat).
--    Admin (je_admin() = zapsaný v admini + aal2, hlídá RLS z 2a) smí číst, mazat a měnit
--    jen sloupce vyrizeno a poznamka_admin.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Tabulka poptavky: nový sloupec, kontroly, indexy
-- ---------------------------------------------------------------------

alter table public.poptavky
  add column upresneni text not null default '' check (length(upresneni) <= 500);
comment on column public.poptavky.upresneni is
  'Barva a velikost/varianta výrobku, např. „Velikost: L, barva: Bílá“ (názvy ověřené v databázi).';

alter table public.poptavky
  add constraint poptavky_poznamka_admin_delka check (length(poznamka_admin) <= 2000),
  add constraint poptavky_nazev_produktu_delka check (length(nazev_produktu) <= 200);

-- Seznam v adminu: nevyřízené nahoře, od nejnovějších.
create index poptavky_seznam on public.poptavky (vyrizeno, vytvoreno desc);
-- Limit nevyřízených poptávek na e-mail.
create index poptavky_nevyrizene_email on public.poptavky (lower(email)) where not vyrizeno;

-- ---------------------------------------------------------------------
-- 2. Vytvoření poptávky
-- ---------------------------------------------------------------------

-- Vstup (JSON):
-- { "jmeno": "…", "email": "…", "telefon": "" (nepovinný), "zprava": "…",
--   "produkt_id": "drak" | null (formulář na stránce Kontakt),
--   "moznost": "L" | null       (název velikosti/varianty),
--   "barvy": ["Bílá"] | []       (u sady barva každého kusu) }
-- Chyba = výjimka s kódem v message (neplatna_poptavka, limit_poptavek) a českou větou v hint.
create function public.vytvor_poptavku(poptavka jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_max_nevyrizenych constant integer := 3;
  v_jmeno     text;
  v_email     text;
  v_telefon   text;
  v_zprava    text;
  v_produkt   text;
  v_moznost   text;
  v_p         record;
  v_nazev     text := '';
  v_upresneni text[] := '{}';
  v_mnazev    text;
  v_barvy     text[] := '{}';
  v_barva     text;
  v_bnazev    text;
  v_pocet     integer;
begin
  if poptavka is null or jsonb_typeof(poptavka) <> 'object' then
    raise exception 'neplatna_poptavka' using hint = 'Poptávku se nepodařilo odeslat. Obnovte prosím stránku a zkuste to znovu.';
  end if;

  -- Hodnoty jen jako text (číslo nebo pole místo textu = prázdné → hláška níže).
  v_jmeno   := trim(case when jsonb_typeof(poptavka -> 'jmeno')   = 'string' then poptavka ->> 'jmeno'   else '' end);
  v_email   := trim(case when jsonb_typeof(poptavka -> 'email')   = 'string' then poptavka ->> 'email'   else '' end);
  v_telefon := trim(case when jsonb_typeof(poptavka -> 'telefon') = 'string' then poptavka ->> 'telefon' else '' end);
  v_zprava  := trim(case when jsonb_typeof(poptavka -> 'zprava')  = 'string' then poptavka ->> 'zprava'  else '' end);
  v_produkt := nullif(trim(case when jsonb_typeof(poptavka -> 'produkt_id') = 'string' then poptavka ->> 'produkt_id' else '' end), '');
  v_moznost := nullif(trim(case when jsonb_typeof(poptavka -> 'moznost') = 'string' then poptavka ->> 'moznost' else '' end), '');

  if length(v_jmeno) < 2 or length(v_jmeno) > 120 then
    raise exception 'neplatna_poptavka' using hint = 'Vyplňte prosím jméno (nejvýš 120 znaků).';
  end if;
  if length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'neplatna_poptavka' using hint = 'Zadejte prosím platný e-mail.';
  end if;
  if v_telefon <> '' and v_telefon !~ '^\+?[0-9 ]{9,20}$' then
    raise exception 'neplatna_poptavka' using hint = 'Zadejte prosím platné telefonní číslo, nebo pole nechte prázdné.';
  end if;
  if v_zprava = '' then
    raise exception 'neplatna_poptavka' using hint = 'Napište nám prosím zprávu.';
  end if;
  if length(v_zprava) > 3000 then
    raise exception 'neplatna_poptavka' using hint = 'Zpráva může mít nejvýš 3000 znaků.';
  end if;

  -- Výrobek: název, velikost/varianta a barvy jen z databáze.
  if v_produkt is not null then
    select p.id, p.nazev, p.typ_moznosti into v_p from public.produkty p where p.id = v_produkt;
    if not found then
      raise exception 'neplatna_poptavka'
        using hint = 'Tento výrobek už v nabídce nemáme. Napište nám prosím přes formulář na stránce Kontakt.';
    end if;
    v_nazev := left(v_p.nazev, 200);

    if v_moznost is not null then
      select m.nazev into v_mnazev from public.moznosti m
       where m.produkt_id = v_p.id and lower(m.nazev) = lower(v_moznost);
      if found then
        v_upresneni := v_upresneni || ((case when v_p.typ_moznosti = 'varianta' then 'Varianta' else 'Velikost' end) || ': ' || v_mnazev);
      end if;
    end if;

    if jsonb_typeof(poptavka -> 'barvy') = 'array' then
      -- Nejvýš 20 položek, jen texty; každá barva se musí u výrobku prodávat. Pořadí zůstane, opakování se vynechá.
      for v_barva in
        select trim(t.e #>> '{}')
          from jsonb_array_elements(poptavka -> 'barvy') with ordinality as t(e, n)
         where jsonb_typeof(t.e) = 'string'
         order by t.n
         limit 20
      loop
        select b.nazev into v_bnazev from public.produkt_barvy pb join public.barvy b on b.id = pb.barva_id
         where pb.produkt_id = v_p.id and lower(b.nazev) = lower(v_barva);
        if found and not (v_bnazev = any (v_barvy)) then
          v_barvy := v_barvy || v_bnazev;
        end if;
      end loop;
      if cardinality(v_barvy) > 0 then
        v_upresneni := v_upresneni || ((case when cardinality(v_barvy) = 1 then 'barva: ' else 'barvy: ' end) || array_to_string(v_barvy, ', '));
      end if;
    end if;
  end if;

  -- Limit nevyřízených poptávek na e-mail. Zámek na daný e-mail do konce transakce,
  -- aby dvě souběžná odeslání nespočítala stejný stav.
  perform pg_advisory_xact_lock(hashtextextended('poptavka:' || lower(v_email), 0));
  select count(*) into v_pocet from public.poptavky q where lower(q.email) = lower(v_email) and not q.vyrizeno;
  if v_pocet >= c_max_nevyrizenych then
    raise exception 'limit_poptavek'
      using hint = 'Z tohoto e-mailu u nás už čekají nevyřízené poptávky. Ozveme se vám co nejdříve. '
                   'Pokud spěcháte, zavolejte nám nebo napište e-mail (kontakt najdete na stránce Kontakt).';
  end if;

  insert into public.poptavky (jmeno, email, telefon, zprava, produkt_id, nazev_produktu, upresneni)
  values (v_jmeno, v_email, v_telefon, v_zprava, v_produkt, v_nazev, array_to_string(v_upresneni, ', '));
end;
$$;

comment on function public.vytvor_poptavku(jsonb) is
  'Poptávka z webu (i bez přihlášení). Kontroluje údaje, výrobek bere z databáze, nejvýš 3 nevyřízené na e-mail. Nic nevrací.';

-- ---------------------------------------------------------------------
-- 3. Práva
-- ---------------------------------------------------------------------

revoke execute on function public.vytvor_poptavku(jsonb) from public, anon, authenticated;
grant execute on function public.vytvor_poptavku(jsonb) to anon, authenticated;

-- Anon na tabulku nic (pro jistotu znovu, kdyby Supabase práva někdy doplnil).
revoke all on public.poptavky from anon;
-- Admin: číst a mazat celé řádky (RLS „jen admin“), měnit jen vyřízení a poznámku.
-- Vkládat přímo nesmí nikdo, jen funkcí vytvor_poptavku.
revoke all on public.poptavky from authenticated;
grant select, delete on public.poptavky to authenticated;
grant update (vyrizeno, poznamka_admin) on public.poptavky to authenticated;

commit;
