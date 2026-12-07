# TODO

## Następne kroki

Lista bieżąca (zaczęta 28.10.2026, uzupełniana; daty przy pozycjach). Stan całej suity: dbqm45/pdi
`docs/plan-budowy-suity.md` §8.

- [ ] **Zamknięta beta Quorum** — plan w [`docs/BETA-PLAN.md`](docs/BETA-PLAN.md): prace T1–T9 (hosting w UE,
      aplikacja Atlassian na produkcji, Figma per przestrzeń, limit AI per przestrzeń, kopie, monitoring, usuwanie
      danych, raport użycia, przegląd bezpieczeństwa), potem 3–5 zespołów przez ok. 12 tygodni. Czeka na decyzje
      właściciela z §10 planu. T10 (zapisy, ankiety, wstrzymanie, maile) zrobione (#114–#117); uruchomienie na
      serwerze: [`docs/SETUP-BETA.md`](docs/SETUP-BETA.md).
- [ ] **Refinement ciągły: pytania od ludzi i wynik per historyjka** — plan w
      [`docs/REFINEMENT-PLAN.md`](docs/REFINEMENT-PLAN.md) (zapisany 2026-11-21, z koncepcji „Refinement Intelligence”
      właściciela). Dziś wszystkie pytania pochodzą z reguł albo z AI; plan dodaje pytania zespołu (R1–R4: zgłoszenie
      w aplikacji i jedną akcją z komunikatora, przeredagowanie, łączenie, stany), widok refinementu i wynik per
      historyjka (R5–R6), a zapis do Jiry, pełny kanał w komunikatorze i miary (R7–R9) zostawia na później. Sama
      aplikacja Slack/Teams jest usługą wspólną suity (dbqm45/pdi, plan programu §3.7). Czeka na decyzje właściciela
      z końca planu.
- [ ] **Sprawdzenia przed wysłaniem [`docs/TRUST.md`](docs/TRUST.md) klientowi** (właściciel):
  - [ ] warunki AWS Bedrock: dane wejściowe i wyniki nie są używane do trenowania modeli ani udostępniane dostawcy
        modelu (Anthropic); gdzie dokładnie są przetwarzane dla profilu `eu.`; jak długo AWS je przechowuje;
  - [ ] cennik Bedrocka dla eu-central-1 i profilu `eu.` — jeśli inny niż cennik Anthropic, ustawić `CI_AI_PRICES`
        ([`docs/AI-PLATFORM.md`](docs/AI-PLATFORM.md));
  - [ ] czy Render szyfruje dysk Postgresa i kopie (PITR) — wpisać do `TRUST.md` §3;
  - [ ] retencja logów u Resend (adresat, temat) i jak je usuwać ([`docs/DATA-DELETION.md`](docs/DATA-DELETION.md) §3);
  - [ ] aktualne certyfikaty dostawców (SOC 2 / ISO 27001: Render, AWS, Backblaze) — linki do raportów w `TRUST.md` §8;
  - [ ] lista podprzetwarzających w DPA zgodna z `TRUST.md` §2;
  - [ ] wersja angielska `TRUST.md` dla klientów spoza Polski.
- [x] **Lokalny przebieg całej bety** — `npm run local -- --beta` (logowanie dowolną osobą, skrzynka maili
      w aplikacji, przesuwany zegar), scenariusz ręczny i test e2e `npm run test:e2e:beta-local`:
      [`docs/BETA-LOCAL.md`](docs/BETA-LOCAL.md). Pierwsze przejście: 5 błędów poprawionych od razu, reszta niżej.
- [x] **Poprawki bety z lokalnego przejścia** (`docs/BETA-LOCAL.md` §4): baner danych przykładowych z „Connect Jira”,
      link do formularza bety na ekranie logowania, „bez reakcji” jako liczby, nowa strona od góry, bez zapytań przed
      zalogowaniem. Język tekstów bety: zostaje angielski (decyzja właściciela 2026-11-09).
- [x] **`CI_TRUST_PROXY`** — liczba pośredników przed serwerem (Render: `1`, `render.yaml`).
- [ ] **MCP: sprawdzenie zlecenia przed pracą (prekontrola dla fabryki tf).** Cel (właściciel, 2026-11-09): gdy
      zlecam coś do zrobienia w fabryce tf, Quorum przez MCP wykrywa niejasności, sprzeczności i braki **zanim**
      persona zacznie pracę, a fabryka pokazuje je i pyta. Strona tf: `docs/todo.md` w dbqm45/tf („Prekontrola
      zlecenia przez Quorum”). Po stronie ci_for_sdlc (2026-11-30: wszystko poza ostatnim punktem):
  - [x] **Element z kluczem** (TSK-n, CHG-n, klucz Jiry): istniejące narzędzia `get_item_readiness` i
        `list_decisions` — opisane w [`packages/mcp/README.md`](packages/mcp/README.md) („Before work”).
  - [x] **Zlecenie bez klucza (sam tekst):** narzędzie MCP `check_task` (tylko do odczytu) nad trasą
        `POST /api/check` (i `/api/w/:ws/check`; bezstanowa: tytuł, opis, kryteria, typ, klucze powiązanych elementów,
        `ai`) — szkic `DRAFT-n` w kontekście przestrzeni przechodzi przez te same reguły i politykę
        (`checkTask()` w `packages/core/src/check-task.ts`), a to, co zlecenie stwierdza, porównywane jest z
        aktywnymi decyzjami; recenzja AI tylko szkicu (historyjka, błąd), w limicie AI przestrzeni (beta T4).
        Niczego nie zapisuje (bez decyzji, migawki, dryfu i historii); jedynie wywołanie AI trafia do audytu, jak
        każde. Uprawnienie: token odczytu (`CI_READ_TOKEN`) albo sesja z rolą Viewer; 30 sprawdzeń na minutę na
        klienta.
  - [x] Odpowiedź w kształcie, który fabryka pokaże człowiekowi bez przeróbek: `readiness`, `blocking[]` (reguła,
        waga, opis, pytanie, dowody z cytatem), `attention[]`, `questions[]` (z opcjami), `conflicts[]` (decyzja,
        cytat, cytat zlecenia, dlaczego), `notes[]`.
  - [x] Testy: kontrakt narzędzia MCP (`packages/mcp/test`), trasa bez zapisu — pliki magazynu przed i po identyczne
        (`packages/server/test/check.test.ts`).
  - [ ] Przypadki z [`docs/AI-QUALITY-PLAN.md`](docs/AI-QUALITY-PLAN.md) jako zlecenia tekstowe (do zestawu
        `npm run eval:ai`).
- [ ] **Pierwszy płatny przebieg ewaluacji recenzenta AI (wstrzymany).** Telemetria i zestaw 14 przypadków są w
      `main` (#91, `docs/AI-QUALITY-PLAN.md`). Brakuje klucza `ANTHROPIC_API_KEY` w środowisku, w którym uruchamiamy
      przebieg. Po dodaniu klucza: `npm run eval:ai -- --paid --config anthropic:claude-haiku-5-5:low --config
      anthropic:claude-opus-5-5:high` (szacunek 0,1–0,2 USD), raport i surowe wyniki do `docs/evals/`. Z wyniku:
      wybór modelu i `effort` dla recenzenta oraz decyzja o embeddingach (czy TF-IDF gubi ustalenia).
- [ ] **Fragmenty źródeł dobrane do historyjki zamiast obcinania** (po pierwszym przebiegu ewaluacji; źródło: artykuł
      „Stop feeding your AI agent everything: The case for selective context”, M. K., 2026-10). Dziś `semanticPass`
      (`packages/core/src/project.ts`, `clean()`) obcina każde źródło do pierwszych `maxCharsPerSource` znaków
      (domyślnie 6000), więc w długiej stronie fragment o danej historyjce może zostać odcięty, a do modelu trafia
      wstęp. Zmiana: w tym samym limicie akapity i zdania najbardziej podobne do wymagania (TF-IDF z `text.ts`) oraz
      te ze wzmianką klucza; cytat nadal sprawdzany względem całego źródła. Przyjąć tylko, jeśli zestaw ewaluacyjny
      (`npm run eval:ai`) pokaże co najmniej tę samą czułość i poprawność cytatów przy niższej liczbie tokenów;
      w zestawie dopisać przypadek z długą stroną, w której istotny fragment jest za limitem.
- [ ] **Pierwszy przebieg ewaluacji z granicami i jedną zmienną naraz** (źródło: artykuł „Structuring 40 Million
      Documents into an Agentic Knowledge Graph”, F. Khan, 2026-08-26 — jedna nieruszana stała obcinająca dokumenty
      do 1100 znaków kosztowała 14 punktów trafności, bo odcinała zdanie z wnioskiem). W `npm run eval:ai`:
      (1) przebieg `maxCharsPerSource` jako jedynej zmiennej (np. 3000 / 6000 / 12000 / bez limitu) — dopiero wynik
      mówi, czy 6000 coś odcina i czy pozycja o fragmentach wyżej jest potrzebna; (2) dwa ramiona odniesienia:
      „ślepe” (bez źródeł) i „wyrocznia” (tylko fragment z dowodem z `expected`) — wynik systemu ma sens tylko między
      nimi; (3) stały punkt odniesienia „brak ustaleń”. Przy 14 przypadkach nie wybierać spośród wielu konfiguracji
      (wybór najlepszej z wielu na małym zbiorze daje zysk z samego szumu) — najpierw powiększyć zestaw albo
      rozdzielić przypadki na dobór i ocenę.
- [ ] **Recenzent AI wskazuje akapit zamiast przepisywać cytat** (po pierwszym przebiegu ewaluacji, jeśli
      `badQuotes` jest istotne; źródło: Netflix „Making Failure Diagnosis Reliable with Pensive AI”, 2026-10 — model
      zwraca numery linii, tekst składa kod z własnej kopii). Dziś recenzent zwraca dosłowny cytat, a
      `isVerbatimQuote` odrzuca nietrafione — ustalenie ginie przez literówkę w cytacie. Wariant: źródła w prompcie
      z numerami akapitów (`[S3¶12]`), model zwraca identyfikator, cytat bierzemy ze źródła. Przyjąć, jeśli zestaw
      `npm run eval:ai` pokaże co najmniej tę samą czułość i trafność przy mniej odrzuconych dowodach i tokenach
      wyjścia. Przy okazji: wejścia przypadków ewaluacyjnych trzymane jako niezmienne kopie (dziś fiksury w repo — sprawdzić,
      czy żaden przypadek nie czyta źródła na żywo).
- [ ] **Ocena recenzenta AI jedną liczbą z karą i „podwójnym zapisem”** (po pierwszym przebiegu ewaluacji; źródło:
      F. Khan, „Engineering Multi-Agent AI for a 100 GB Data Warehouse”, 2026-10 — dwie niezależne drogi do odpowiedzi,
      ich zgodność jako pewność; cele i kara ustalone przed pierwszą zmianą). W `npm run eval:ai`: (1) użyteczność obok
      czułości i fałszywych alarmów: +1 trafione ustalenie, 0 pominięte, −2 fałszywe `critical` na poprawnej historyjce
      — zmiana promptu lub modelu przyjęta tylko, gdy użyteczność rośnie na tych samych przypadkach (para przed/po);
      (2) ramię „na ślepo”: recenzent bez listy ustaleń reguł (`types.ts`, dziś dostaje je, żeby nie dublować) —
      odsetek ustaleń reguł, które AI znajduje samo, pokazuje, czy recenzent czyta historyjkę, czy zgaduje; ustalenie
      znalezione i przez regułę, i przez AI na ślepo może dostać wyższą pewność w UI. Bez zmiany zachowania produktu,
      dopóki wynik ewaluacji tego nie uzasadni.
- [ ] **Wzorzec wizualny `e2e/__screenshots__/settings.png` (ręcznie, właściciel repo).** W *Settings → Integrations*
      doszły bloki *Tests (JUnit XML)* (#77) i *API contract (OpenAPI)*, więc nocny test wizualny strony *Settings* jest
      czerwony do czasu nowego wzorca. *Actions → Regression (nightly) → Run workflow* z `update_snapshots`, obejrzeć artefakt
      `visual-baselines`, scommitować (procedura: `docs/TESTING-REGRESSION.md`).
- [ ] **G5 — dane o użyciu.** Konektor analityki produktu jako źródło metryki sukcesu MVP dla oceny skutku w pdi.
      Najpierw decyzja: które narzędzie (Amplitude, Mixpanel, GA, Segment).
- [ ] **G8 — incydenty.** Incydent jako nowe zgłoszenie PRB w pdi. Najpierw decyzja: które narzędzie (PagerDuty,
      Opsgenie, …).
- [ ] **G3 — kalibracja prognozy automatu** (od D-E1 prognozę liczy automat, sprintdeck głosuje nad ryzykiem):
      - [x] ShipScope: czas przepływu zmiany i cięcia (pierwszy commit → pierwsze wydanie na PROD) w API usług
            (dbqm45/evdt-service-shipscope#119);
      - [x] pdi: prognoza (cięcia × mediana dni na cięcie) i porównanie z wynikiem po wydaniu (dbqm45/pdi#37);
      - [ ] sprintdeck, po jego MVP (konta, import z Jiry): prognoza przy zadaniu w pokoju.
- [ ] **G6, G7, P1, P2** (jedno wejście dla ludzi, miary przepływu, wspólna platforma, Jira czy repo) — decyzje
      architektoniczne do podjęcia, nie pojedyncze PR-y.
- [x] **Tabele z Confluence z nagłówkami przy komórkach** (zrobione 2026-12-07: wiersz z nagłówkiem jako „Plan: Pro; Limit EU: 5”, `colspan` i `rowspan` powtarzają nagłówek albo wartość, tabela bez nagłówka jak dawniej; `max_items` czyta też „Max saved cards: 5”) (źródło: artykuł „Why Your RAG Pipeline Dies on Real
      Documents”, P. Perrone, 2026-10-01 — tabela spłaszczona do ciągu liczb bez nagłówków, bez żadnego błędu).
      Dziś `htmlToText` (`packages/core/src/text.ts`) zamienia `</tr>` na nową linię, a komórki skleja spacjami:
      w tabeli „Plan | Limit EU | Limit US” wiersz „Pro 5 10” traci powiązanie liczby z kolumną, więc ekstraktory
      twierdzeń (`analysis/claims.ts`), reguły konfliktów i recenzent AI dostają liczby bez znaczenia.
      - Zmiana (TDD): wiersz tabeli z nagłówkiem `<th>` (albo pierwszym wierszem) jako „Plan: Pro; Limit EU: 5;
        Limit US: 10”; tabela bez nagłówka jak dziś; scalone komórki (`colspan`) powtarzają nagłówek.
      - Sprawdzenie: test na stronie Confluence z tabelą parametrów (twierdzenie `max_items` / `timeout` z wiersza
        tabeli i konflikt z historyjką), przypadek w zestawie ewaluacyjnym recenzenta AI; zmiana `meaningHash`
        stron z tabelami da jednorazowy dryf — opisać w notatce wydania.
      - Źródła PDF i skany nie dotyczą ci_for_sdlc (czyta HTML Confluence, Figmę, Markdown i OpenAPI).
- [x] **Reguła: PR rusza obszar przyjętej decyzji** (zrobione 2026-11-24 w wersji informującej: `analyze --base` wypisuje decyzje suity, których `applies_to` obejmuje pliki PR-a, z pytaniem; ostrzeżenia i tabela w podsumowaniu; szablon PR „Wpływ na decyzje”; od 2026-11-25 blokuje po odpowiedzi z opisu PR: brak odpowiedzi albo „tak” bez decyzji zastępującej; [plan](docs/DECISION-SCOPE-PLAN.md)) (źródło: artykuł „Teaching AI Agents to Remember: ADRs, Specs,
      Engineering Decisions”, A. Kokane, 2026-10-19 — dwa poprawne PR-y razem odwracają decyzję, bo drugi agent jej
      nie znał). Zależy od pola `applies_to` decyzji w kontrakcie pdi (pozycja w `pdi/TODO.md`).
      - Bramka na PR (`npm run analyze -- --repo …`) dostaje listę zmienionych plików (np. `--changed-files` z
        `git diff --name-only` w `docs/templates/change-check.yml`) i przyjęte decyzje z rejestru pdi.
      - Reguła (TDD, sprawdzenie na danych demo i w strażniku pokrycia reguł): zmieniony plik trafia w `applies_to`
        przyjętej decyzji → ustalenie z decyzją, jej `why` i założeniami jako dowodem i pytaniem „Czy ten PR zmienia
        decyzję X?” (opcje: nie / tak — nowa decyzja zastępująca / nie wiem). Nie blokuje sam z siebie; blokuje, gdy
        autor zaznaczy „tak” bez decyzji zastępującej.
      - Założenie z `invalidated_if` spełnione albo minął `review_by` → osobne ustalenie „rozważ decyzję ponownie”.
      - Szablon PR z sekcją „Wpływ na decyzje” (`.github/pull_request_template.md`), ten sam co w pdi i tf.
      - Bez osobnego `INDEX.md` decyzji w repo: katalogiem jest rejestr pdi.
- [x] **Reguła: próg w historyjce bez scenariusza na granicy** (zrobione 2026-12-07: AC-005, `packages/core/src/analysis/boundary.ts`; pytanie o kontrprzykład nadal czeka) (źródło: artykuł „Failing Example as the Start of a
      Spec”, J. Wąsowski, 2026-10-28 — „rabat od 100,00” zaimplementowany jako `>` zamiast `>=`; błąd złapał tylko
      przykład dokładnie na progu). Dziś AC-001…004 sprawdzają format, obserwowalny wynik i jedną akcję, a
      `release-plan.ts` ma już wzorzec progu (`THRESHOLD`), ale tylko dla sekcji MVP eposu.
      - Reguła (TDD, np. AC-005, `MISSING_COVERAGE`, warning): kryterium albo reguła biznesowa z progiem liczbowym
        („co najmniej / powyżej / do N”, `≥`, `>`) i żaden scenariusz nie podaje wartości N ani wartości tuż po drugiej
        stronie → ustalenie z pytaniem „Czy dokładnie N spełnia warunek?” (opcje: tak / nie / nie wiem). Słowa
        „powyżej” i „do” bez doprecyzowania to też pytanie o granicę.
      - [ ] Później, osobno: pytanie o kontrprzykład (czy reguła łączy się z innymi rabatami, zwrotem, wartością ujemną)
        — tylko jeśli pierwsza reguła nie da szumu na danych demo.
      - Sprawdzenie: strażnik pokrycia reguł (demo z progiem), test na polskim i angielskim brzmieniu, brak ustalenia,
        gdy scenariusze mają 99,99 / 100,00.
- [ ] **W tym repo:** OpenAPI — dalsze kroki z „Poza zakresem” w `docs/OPENAPI-PLAN.md` (pozytywny sygnał spójności,
      pola formularza vs schemat, Swagger 2.0).
  - [x] Konta i role w przestrzeniach roboczych (krok 3 `docs/SAAS.md`): tryb `accounts` z kontem Atlassian
        (`docs/ACCOUNTS-PLAN.md`, role Owner/Admin/Member/Viewer w `packages/server/src/roles.ts`) i logowanie przez
        suitę z rolą z organizacji (#154, #161, #162).
  - [x] Wiele przestrzeni roboczych w jednej instalacji (#86, #88), w Postgresie z `CI_DATABASE_URL` (#89).
  - [x] Ramki Figmy z tabeli `design.md` zmiany (kontrakt pdi 0.9.0, #87).
  - [x] Telemetria wywołań AI (tokeny, koszt, czas, `GET /api/ai/usage`) i zestaw ewaluacyjny recenzenta (#91).
  - [x] OpenAPI 3 jako źródło: konektor, twierdzenia z kontraktu, reguła API-001, `--openapi`, ustawienie w UI.

## Plan: przyciski „Connect” dla Figma/Jira/Confluence (OAuth zamiast/obok env-secret)

> Status (2026-12-01): Atlassian zrobiony — **Connect Atlassian** z OAuth, jedno połączenie dla Jiry i Confluence
> (`docs/CONNECT-ATLASSIAN.md`, `packages/server/src/connections.ts`). Figma dalej na `FIGMA_TOKEN`; dla niej plan
> poniżej i otwarte pytania na końcu zostają aktualne. Opis „stanu obecnego” jest sprzed wdrożenia Atlassiana.

### Stan obecny (ustalony przez przegląd kodu)

`Settings` nigdy nie przechowuje sekretów (`packages/core/src/settings.ts:4` — explicit komentarz
„Secrets are never part of it”). Tokeny (`FIGMA_TOKEN`, `JIRA_API_TOKEN`, `CONFLUENCE_API_TOKEN`) są
czytane wyłącznie ze zmiennych środowiskowych serwera (`packages/server/src/engine.ts:59-60`), a
`GET /api/settings` zwraca tylko booleany `secrets: { FIGMA_TOKEN: !!process.env.FIGMA_TOKEN, ... }`
(`packages/server/src/app.ts:233-243`), żeby UI wiedział „skonfigurowane / nie” bez widzenia wartości.
To jest dobry, bezpieczny wzorzec — plan go rozszerza, nie zastępuje.

### 0. Decyzja do podjęcia przed startem (go/no-go)

OAuth wymaga **publicznego URL przekierowania** (redirect URI), zarejestrowanego z góry u dostawcy
(Figma, Atlassian). To nie gryzie się z modelem self-hosted/loopback-first (admin token do zmian
zdalnych) **tylko jeśli** aplikacja jest już wystawiona na publiczny HTTPS. Jeśli to czysto lokalny
`docker compose` bez domeny — OAuth-callback od Figmy/Atlassiana nie dobije do `127.0.0.1`.

→ Pytanie: **czy ta instancja ma (lub będzie mieć) publiczny adres HTTPS?** Jeśli nie — tryb
`env_secret` zostaje jedyną opcją dla czysto lokalnego dev.

### 1. Odpowiedź na pytanie o „zmienną decydującą”

Dwa poziomy, nie jeden:

| Poziom | Co decyduje | Gdzie żyje |
|---|---|---|
| **A. Dostępność OAuth w ogóle** | Czy serwer ma zarejestrowaną aplikację OAuth (`CI_FIGMA_OAUTH_CLIENT_ID`/`_SECRET`, `CI_ATLASSIAN_OAUTH_CLIENT_ID`/`_SECRET` jako env vars) | Zmienne środowiskowe serwera — **nie** w `settings.json` (sekret aplikacji, nie użytkownika) |
| **B. Wybór trybu per integracja** | `authMode: 'env_secret' \| 'oauth'` | Nowe pole w `Settings.integrations.<provider>` |

Dlaczego dwa poziomy: jeśli admin nie skonfigurował OAuth-app na serwerze, przycisk „Connect” po
prostu się nie pojawia (fallback na dotychczasowe instrukcje env var) — zero regresji dla obecnych
wdrożeń. Jeśli OAuth *jest* skonfigurowane, `authMode` daje wybór, gdyby ktoś mimo to chciał użyć
starego tokenu (np. debug, serwis bez przeglądarki).

**Ważna nieoczywistość**: Jira i Confluence dziś współdzielą jeden token Atlassiana (Basic Auth:
email+apiToken, `engine.ts:59`). OAuth 2.0 (3LO) Atlassiana działa tak samo — **jedno** połączenie
OAuth obsługuje oba produkty. Czyli `authMode` sensowniej żyje na poziomie „Atlassian” (jedna
sekcja), nie osobno dla `jira` i `confluence` — inaczej dwa niezależne „Connect” zrobiłyby dwa
osobne granty do tego samego konta.

### 2. Nowe endpointy serwera

```
POST   /api/integrations/figma/connect       → generuje state+PKCE, zwraca authorizeUrl
GET    /api/integrations/figma/callback      → wymienia code→token, zapisuje, redirect do /settings
DELETE /api/integrations/figma/connect       → revoke + usunięcie zapisanych tokenów
POST   /api/integrations/atlassian/connect   → analogicznie, jeden flow dla Jira+Confluence
GET    /api/integrations/atlassian/callback
DELETE /api/integrations/atlassian/connect
```

**Problem do rozwiązania w `registerGuards` (`packages/server/src/http.ts`)**: `/callback` to
przekierowanie z przeglądarki przez Figma/Atlassiana — nie przyjdzie z naszym `Origin`/admin-tokenem.
Trzeba dodać wyjątek analogiczny do istniejącego `/api/webhooks/` (http.ts:51), ale z własną
ochroną: **`state`** generowany w `/connect` (losowy, jednorazowy, krótkoterminowy, zapisany
server-side w pamięci z TTL) jest tym, co udowadnia, że callback jest kontynuacją flow zaczętego
przez zalogowanego admina — nie samym faktem trafienia na URL.

### 3. Przechowywanie tokenów OAuth

Nowy plik stanu (np. `oauth-tokens.json`), **zawsze szyfrowany** AES-256-GCM — reużywam istniejącego
mechanizmu z `packages/server/src/store.ts` (`createCipheriv('aes-256-gcm', ...)`, już używanego dla
`encryptStoredContext`), ale w odróżnieniu od tamtego **nie opcjonalnie**: refresh token to
długożyjący sekret, więc `CI_ENCRYPTION_KEY` staje się wymagany, gdy jakikolwiek provider jest w
trybie `oauth` (analogicznie do istniejącego guard-a przy `encryptStoredContext` w `app.ts:269`).

Kształt: `{ figma: { accessToken, refreshToken, expiresAt, accountName }, atlassian: { ..., cloudId } }`.

### 4. Odświeżanie tokenu — bez zmian w connectorach

`figma.ts`/`atlassian.ts` dziś przyjmują gotowy `token: string` — to się nie zmienia (zero ryzyka dla
już przetestowanego kodu retry/429). Zmiana wchodzi wyłącznie w `engine.ts`, w miejscu gdzie dziś
robi `token('FIGMA_TOKEN')`: nowa funkcja `resolveFigmaToken()` sprawdza `authMode`, i w trybie
`oauth` zwraca `accessToken` (odświeżając przez `refreshToken`, jeśli `expiresAt` minął), zapisując
nowy token do store przed wywołaniem connectora.

### 5. Frontend (`Settings.tsx`)

Per integracja, branch na podstawie nowego pola w odpowiedzi `GET /api/settings` (np.
`oauth: { figma: { available: boolean, connected: boolean, accountName?: string } }`):
- `available === false` → bez zmian, dzisiejsze instrukcje „ustaw FIGMA_TOKEN”.
- `available === true, connected === false` → przycisk **„Connect to Figma”** (POST `/connect`,
  `window.location = authorizeUrl`).
- `connected === true` → status „Połączono jako X” + **„Disconnect”**.

### 6. Bezpieczeństwo (checklist przed implementacją)

- PKCE nawet dla confidential client (obrona w głąb) — Figma i Atlassian obie je wspierają.
- `state`: losowy, jednorazowy, TTL ~10 min, usuwany po użyciu.
- Zakres (`scope`) minimalny: tylko odczyt (`file_read` dla Figmy; `read:jira-work`,
  `read:confluence-content.all`, `offline_access` dla Atlassiana).
- **Nigdy nie logować** `access_token`/`refresh_token` — przy ostatniej zmianie dodaliśmy
  `req.log.warn` dla `FigmaRateLimitError`; trzeba pilnować, żeby podobny log przy OAuth-errorach nie
  wyciekł tokenu.
- Revoke przy „Disconnect” (oba dostawcy mają endpoint rewokacji).
- Redirect URI zarejestrowany dokładnie (bez wildcardów) u dostawcy — musi odpowiadać realnemu
  publicznemu hostowi.

### 7. Kolejność wdrożenia (małe, testowalne kroki — TDD jak dotychczas)

1. Schemat: `authMode` w `Settings` + walidacja + test migracji ustawień.
2. `GET /api/settings` rozszerzony o `oauth.*` status (bez realnego flow jeszcze) — test.
3. Magazyn tokenów w `store.ts` (szyfrowany, wymagany `CI_ENCRYPTION_KEY` w trybie oauth) — test.
4. `/connect` + `/callback` dla **jednego** dostawcy najpierw (sugeruję Figma — prostszy OAuth niż
   Atlassianowe 3LO z `cloudId`) — testy z mockowanym `fetch` do providera.
5. Wyjątek w `registerGuards` dla `/callback` + test na `state`.
6. Odświeżanie tokenu w `engine.ts` — test.
7. Frontend: przycisk Connect/Disconnect dla Figmy.
8. Powtórzyć 4-7 dla Atlassiana (Jira+Confluence razem).

### Otwarte pytania

1. Publiczny HTTPS już jest, czy to jeszcze do zrobienia (pkt 0)?
2. Jira+Confluence jako jedno połączenie Atlassian, czy dwa niezależne (naruszając wzorzec
   współdzielonego tokenu)?
3. Czy `authMode` ma być widoczny/zmieniany przez użytkownika w UI, czy wystarczy automatyczny
   fallback (poziom A z sekcji 1) bez ręcznego przełącznika?
