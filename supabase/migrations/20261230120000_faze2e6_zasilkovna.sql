-- =====================================================================
-- Filara – fáze 2, krok 2e-6: výdejní místo Zásilkovny
--
-- Pouští se po 20261229160000_faze2e5_turnstile.sql (SQL Editor → vložit → Run).
-- Celý skript běží v jedné transakci. Žádná data nemění ani nemaže.
--
-- Co dělá:
--   Košík teď posílá výdejní místo vybrané v oficiálním widgetu Zásilkovny
--   (zasilkovna_id = číslo místa, zasilkovna_nazev = název a adresa).
--   vytvor_objednavku už dřív hlídala, že místo není prázdné a příliš dlouhé.
--   Nově kontrola před uložením objednávky navíc odmítne:
--     - ID místa, které není číslo (1–12 číslic),
--     - prázdný název místa (jen mezery).
--   Chyba má stejný tvar jako ostatní chyby objednávky (neplatna_objednavka),
--   takže web ukáže českou hlášku.
--
--   Kontrola platí jen pro NOVÉ objednávky (trigger před vložením),
--   starší testovací objednávky se nemění.
--
-- Pro ostrý projekt (Filip): stačí pustit tento skript v pořadí podle data.
-- Nic dalšího se nenastavuje. Veřejný API klíč widgetu je v js/config.js
-- (zasilkovnaApiKey). API heslo Zásilkovny se nikam nezapisuje.
-- =====================================================================

begin;

create or replace function public.kontrola_vydejniho_mista()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.doprava = 'zasilkovna' then
    if coalesce(new.zasilkovna_id, '') !~ '^[0-9]{1,12}$' then
      raise exception 'neplatna_objednavka' using detail = 'Neplatné výdejní místo Zásilkovny. Vyberte ho prosím znovu.';
    end if;
    if length(trim(coalesce(new.zasilkovna_nazev, ''))) = 0 then
      raise exception 'neplatna_objednavka' using detail = 'Chybí název výdejního místa Zásilkovny. Vyberte ho prosím znovu.';
    end if;
  end if;
  return new;
end;
$$;

comment on function public.kontrola_vydejniho_mista() is
  'Před uložením nové objednávky se Zásilkovnou zkontroluje ID (číslo) a název výdejního místa (2e-6).';

-- Funkci spouští jen trigger, přes API ji volat nejde.
revoke execute on function public.kontrola_vydejniho_mista() from public, anon, authenticated;

drop trigger if exists kontrola_vydejniho_mista on public.objednavky;
create trigger kontrola_vydejniho_mista
  before insert on public.objednavky
  for each row execute function public.kontrola_vydejniho_mista();

do $$ begin raise notice '2e-6: kontrola výdejního místa Zásilkovny je zapnutá.'; end $$;

commit;
