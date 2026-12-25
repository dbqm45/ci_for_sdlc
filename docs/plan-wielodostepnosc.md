# DI Definition dla wielu firm (wielodostępność): plan

Stan: 2026-12-24, plan przyjęty (decyzje 1–11 potwierdził właściciel 2026-12-24). Kroki 1–8 i 10 zrobione, krok 9
w PR (kontrakt pdi 0.44.1). Źródło: `dbqm45/pdi`
`docs/plan-pilot-uzytkownikow.md`, decyzja 5 (wielodostępność w każdej aplikacji, jedna instalacja, test izolacji w CI)
i etap 1, punkt 4 (po Sprintdecku, DI Channels i DI Release Control). Wzór: `dbqm45/evdt-shipscope-flags` `docs/plan-wielodostepnosc.md`.

## Po co

Kilka firm ma używać suity w jednej instalacji. Każda firma to organizacja w DI Identity. Osoba pracuje w DI Definition
w organizacjach ze swojego ID tokenu, w jednej naraz, z rolą, którą ma w bieżącej. Żadna organizacja nie widzi, nie
zmienia i nie wylicza niczego z innej. `CI_SUITE_ORGANIZATION` przestaje ograniczać logowanie; zostaje jako organizacja
domyślna, do której należą dzisiejsze dane. Przy jednej organizacji wszystko działa jak dziś.

## Co jest dziś (sprawdzone 2026-12-24 na `main`, wersja 0.1.94)

**Gotowe, nie robimy od nowa:**
- organizacje w trybie kont, `orgId` przestrzeni, trasy cudzej przestrzeni dają 404
  ([`ORGANIZATIONS-PLAN.md`](ORGANIZATIONS-PLAN.md), ORG-01–11);
- przestrzenie na plikach i w Postgresie, RLS z `FORCE` po `ci.workspace` ([`WORKSPACES-F5-PLAN.md`](WORKSPACES-F5-PLAN.md));
- Jira i Confluence przez OAuth osobno dla każdej przestrzeni (`CI_CONNECT_MODE=oauth`, tak jest na serwerze suity);
- logowanie suity czyta role tylko z `organization.<alias>.resource_access.<klient>.roles`
  ([`SUITE-LOGIN-PLAN.md`](SUITE-LOGIN-PLAN.md)).

**Brakuje:**

| Obszar | Stan w kodzie |
|---|---|
| Logowanie | `SuiteLoginConfig.organization` jest wymagane; `Accounts.suiteLogin()` wpuszcza tylko do pierwszej organizacji i usuwa inne członkostwa osoby |
| Sesja | `Session` nie zna organizacji; `session()` bierze pierwsze członkostwo osoby |
| Organizacja | `Org` nie ma aliasu suity |
| pdi | jeden `PdiLink`, jedna kolejka i jedna kopia decyzji (`SuiteDecisions`), wszystko w przestrzeni `default` |
| Model AI z suity | jeden `SuiteModel`, tylko dla pierwszej organizacji |
| Trasy konsoli i DI Quality | odpowiadają tylko dla `CI_SUITE_ORGANIZATION` |
| Test izolacji | brak testu dwóch organizacji z tymi samymi nazwami i kluczami, który obejmuje każdą trasę |

**GitHub:** DI Definition nie ma połączenia ani tokenu GitHuba. Jest adres repozytorium w ustawieniach przestrzeni
(`integrations.code.repoUrl`), a pliki z dysku serwera są w trybie kont wyłączone. Adres należy więc już do jednej
organizacji. Plan to tylko sprawdza testem, niczego nie dodaje.

**Miejsca, przez które dane mogłyby przejść między organizacjami** (z lektury kodu, bez próby wykorzystania):

| # | Miejsce | Skutek | Krok |
|---|---|---|---|
| P1 | `FIGMA_TOKEN` wspólny dla instalacji (`engine.ts`, `loadSources`) | Admin innej organizacji wpisuje klucz cudzego pliku i czyta go | 4 |
| P2 | `JIRA_API_TOKEN`, `CONFLUENCE_API_TOKEN`, `CUSTOM_AI_API_KEY` idą pod adres z ustawień przestrzeni | klucz instalacji trafia na adres wpisany przez Admina; na serwerze suity Atlassian działa przez OAuth | 4 |
| P3 | `POST /api/webhooks/channels` bierze przestrzeń z treści i nie sprawdza organizacji | pytanie trafia do cudzej przestrzeni | 6 |
| P4 | wspólny `CI_WEBHOOK_SECRET` działa dla każdej przestrzeni | kto go zna, uruchomi analizę w cudzej przestrzeni | 6 |
| P5 | identyfikatory przestrzeni wspólne dla instalacji | 409 zdradza, że cudza przestrzeń istnieje | 2 |
| P6 | `GET /events` sprawdza dostęp tylko przy otwarciu | strumień działa dalej po zmianie organizacji albo odebraniu roli | 3 |
| P7 | `GET /api/health` podaje publicznie, czy analiza `default` trwa i czy się nie udała | stan jednej organizacji widzi każdy | 3 |
| P8 | `CI_ADMIN_TOKEN` czyta i zmienia każdą przestrzeń | poświadczenie bez organizacji | 6 |

## Decyzje

Wszystkie potwierdził właściciel 2026-12-24, w tym dwie szczególne: decyzja 5 to wyjątek od zasady „organizacja nigdy
z treści żądania, nagłówka ani adresu”, a decyzja 8 zmienia dzisiejsze działanie dla maszyn. „Wariant” to opcja odrzucona.

1. **Organizacja osoby tylko z podpisanego ID tokenu.** Logowanie wpuszcza osobę z rolą klienta `di-definition` w co
   najmniej jednej organizacji. Każde logowanie zapisuje jej członkostwa od nowa: organizacje i role z tokenu, bez tych,
   których już w nim nie ma. Sesja pamięta tylko organizację bieżącą, a rola to zawsze rola członkostwa w niej.
   Odebrana rola przestaje działać przy następnym logowaniu, najpóźniej po 7 dniach, jak dziś.
2. **Organizacja domyślna** = `CI_SUITE_ORGANIZATION`, czyli dzisiejsza pierwsza organizacja (`homeOrgId`). Do niej
   należą wszystkie przestrzenie bez `orgId`, połączenie z pdi i wspólne sekrety. Osoba, która jest jej członkiem,
   zaczyna w niej; inna w pierwszej ze swoich (alfabetycznie po aliasie). Tryb `token` i konta Atlassian bez zmian.
3. **Przełącznik obok menu suity**, tylko przy co najmniej dwóch organizacjach. `POST /api/session/organization`
   przyjmuje wyłącznie organizację, w której osoba ma członkostwo; każda inna daje 403, także nieistniejąca.
4. **Nowa organizacja suity powstaje przy pierwszym logowaniu osoby z rolą `admin`.** Osoba zostaje Ownerem, a organizacja
   dostaje pierwszą przestrzeń w trybie demo. Pozostali do tego czasu widzą odmowę „not set up yet”. To dzisiejsza zasada
   pustej instalacji. Wariant: organizację zakłada operator (ręczny krok przy każdej firmie).
5. **Podpisane wiadomości usług suity mogą nieść organizację** (wyjątek od zasady). Podpis obejmuje organizację, a nadawca
   to usługa suity, nie osoba:
   - trasy konsoli DI Identity (`/api/suite/connections`, `/api/suite/model-connection/*`): `organization` w podpisanym
     adresie, bo tak każe kontrakt;
   - `POST /api/webhooks/channels`: opcjonalne `organization` w podpisanej treści, bez niego organizacja domyślna.
     Przestrzeń musi należeć do tej organizacji. Bez kont (`CI_AUTH_MODE` inny niż `accounts`) wskazana organizacja daje 404
     `No organization <alias>`, a pytanie nie trafia do domyślnej przestrzeni instalacji. Tak samo DI Channels przyjmuje wiadomości od DI Decision;
   - `POST /api/webhooks/pdi`: `organization` w podpisanym zdarzeniu (kontrakt pdi 0.44.0, krok 9).

   Wariant: osobny sekret dla każdej pary organizacja–usługa. Ściślejszy, ale każda firma to ręczne sekrety w trzech
   aplikacjach.
6. **DI Quality czyta kryteria tokenem jednej organizacji.** Token konta usługowego suity nie mówi, w czyim imieniu
   usługa pyta, a `organization` w adresie nie jest podpisane, więc wyjątek z decyzji 5 tu nie pasuje. Admin organizacji
   wystawia w DI Definition token tylko do odczytu kryteriów, a DI Quality trzyma go przy swojej organizacji. Dzisiejszy
   token konta usługowego działa dalej, tylko dla organizacji domyślnej. Wariant: osobny klient w realmie na organizację.
7. **Wspólne sekrety ze środowiska należą do organizacji domyślnej:** `FIGMA_TOKEN`, `JIRA_API_TOKEN`,
   `CONFLUENCE_API_TOKEN`, klucze własnych dostawców AI, `CI_AI_GATEWAY_KEY`, `CI_READ_TOKEN` i ogólny
   `CI_WEBHOOK_SECRET`. Inna organizacja łączy Jirę i Confluence przez OAuth, a Figmę własnym tokenem przestrzeni. Model
   platformy (`CI_AI_*`) z limitem na przestrzeń zostaje dla wszystkich: jego klucz idzie tylko pod adres operatora.
8. **`CI_ADMIN_TOKEN` w trybie kont to token operatora instalacji.** Trasy operatora (organizacje, beta, usuwanie danych,
   limity AI) działają jak dziś, ale treść przestrzeni tylko w organizacji domyślnej. Do pomocy firmie jej Admin wystawia
   token odczytu (decyzja 6) i może go odebrać. To zmiana zachowania dla maszyn, więc commit ma `!`. Wariant: zostawić
   dostęp do każdej przestrzeni z wpisem w jej audycie, jak dziś obiecuje [`TRUST.md`](TRUST.md).
9. **Identyfikator przestrzeni poza organizacją domyślną ma końcówkę `~<alias>`**, np. `mobile~globex` (jak wiersze
   w DI Release Control). Dwie firmy mogą więc założyć `mobile`, 409 dotyczy tylko własnej organizacji, a adresy stron,
   webhooki i tabele mają nadal jeden niepowtarzalny klucz. Dzisiejsze identyfikatory się nie zmieniają.
10. **Izolacja w dwóch miejscach.** Każdy dostęp do przestrzeni idzie przez jedną funkcję, która zna organizację żądania.
    Drugi raz pilnuje tego magazyn: kolumna `organization` i RLS w Postgresie, to samo sprawdzenie w kodzie na plikach.
    Pomyłka w trasie daje pusty wynik albo błąd, nie cudze dane.
11. **pdi: jeden adres i sekret, osobna kolejka i stan każdej organizacji.** DI Decision to też jedna instalacja, więc
    firmy rozróżnia organizacja w zdarzeniu, nie osobny sekret. Do kroku 9 z pdi łączyła się tylko domyślna; od niego
    każda organizacja z aliasem suity (404 ma tylko organizacja bez aliasu).

## Kroki

Każdy krok to osobny PR po sygnale właściciela, najpierw testy. Logowanie innych organizacji otwiera dopiero krok 7, gdy
izolacja, połączenia i poświadczenia są gotowe. Do tego czasu kroki 2–6 można wydawać po kolei. Każdy krok z kodem uruchamia
wszystkie bramki, a test „jedna organizacja działa jak dziś” (niżej) jest w każdym.

1. **Plan** (zrobione, PR 188): tylko ten plik.

2. **Model kont i przestrzeni.** Pliki: `accounts.ts`, `workspaces.ts`, `schemas.ts`, `app.ts`.
   - `Org.suite` (alias, niepowtarzalny); przy starcie pierwsza organizacja dostaje `CI_SUITE_ORGANIZATION`. Gdy ma już
     inny alias, serwer nie startuje i mówi dlaczego: cicha zamiana oddałaby dane innej firmie.
   - `Session.orgId`; sesja bez niego pracuje w jedynym członkostwie osoby. Sesja, której członkostwo zniknęło, wygasa.
   - Członkostwo na parę osoba–organizacja: `remove()`, `admit()` i `suiteLogin()` nie ruszają innych organizacji; konto
     i sesje znikają dopiero z ostatnim członkostwem.
   - Identyfikatory z końcówką (decyzja 9, P5): `~` dodaje tylko serwer, `POST /api/workspaces` go nie przyjmuje.
     Organizacja bez aliasu (zespół bety) dostaje skrót swojego id.
   - Migracja: tylko nowe, opcjonalne pola w dokumentach JSON. Bez zmian w bazie.
   - Testy: dwa członkostwa jednej osoby, usunięcie z jednej organizacji, zajęty identyfikator w innej, stara sesja,
     zmieniony `CI_SUITE_ORGANIZATION`.
   - Zrobione w PR kroku 2 (`test/multi-org.test.ts`), także:
     - Decyzje innej organizacji nie trafiają do pdi organizacji domyślnej. Do 0.1.94 trafiały. To, co czekało już w
       kolejce, zostaje w niej: nie jest wysyłane ani pokazywane w `GET /api/pdi`, dopóki krok 5 nie da każdej
       organizacji osobnej kolejki.
     - Identyfikator, który inna organizacja ma jeszcze bez końcówki, w organizacji domyślnej też dostaje końcówkę
       zamiast 409. `default` jest zastrzeżony wszędzie.

3. **Izolacja, RLS i test w CI.** Pliki: `app.ts`, `routes-workspace.ts`, `backend.ts`, `workspaces.ts`, `backup.ts`,
   `db-import.ts`, `test/isolation.test.ts`, `test/postgres.test.ts`.
   - Jedna funkcja daje przestrzeń żądania; trasy przestają same porównywać organizacje. Praca w tle działa w organizacji
     swojej przestrzeni. Dane instalacji (lista przestrzeni, `_platform`) czyta osobny, jawnie nazwany pomocnik.
   - Migracja 2 w `MIGRATIONS`: `organization text not null default 'default'` w `ci_documents` i `ci_log_entries`,
     polityki po `ci.workspace` **i** `ci.organization`. `default` oznacza organizację domyślną, więc jej wiersze są
     przypisane od razu. Wiersze przestrzeni innych organizacji, także usuniętych (`deleted:…`), serwer przenosi przy
     starcie jak `archiveWorkspace()` i zapisuje w logu ich liczbę. Drugi start niczego nie przenosi.
   - Strumień zdarzeń sprawdza dostęp przed każdą wiadomością i zamyka się, gdy go nie ma (P6). `GET /api/health`
     w instalacji z kilkoma organizacjami nie podaje stanu analizy (P7).
   - Testy: ISO (niżej) na plikach i w Postgresie, polityki rolą bez uprawnień superużytkownika, migracja z danymi sprzed
     zmiany, wycofanie, kopia zapasowa i odtworzenie z dwiema organizacjami.
   - Zrobione w PR kroku 3 (`access.ts`, `test/isolation.test.ts`, `test/organizations-postgres.test.ts`), także:
     - Wpisy operatora, które wymieniają inne firmy (otwarcie organizacji, zgłoszenia i zaproszenia do bety), leżą
       w audycie organizacji domyślnej. Widzi je teraz tylko operator; wcześniej widziała je każda osoba z tej organizacji.
     - Usunięcie, przywrócenie i wymazanie przestrzeni oraz kopia zapasowa działają w zakresie jej organizacji.
     - `npm run db:import` przenosi też `_platform` (konta i organizacje), bo bez nich nie wiadomo, czyje są przestrzenie.

4. **Połączenia ze źródłami.** Pliki: `engine.ts`, `connections.ts`, `routes-workspace.ts`, `suite-connections.ts`,
   `packages/core/src/connectors/figma.ts`, strona Settings.
   - Wspólne tokeny tylko dla organizacji domyślnej (decyzja 7, P1, P2). W innej brak własnego połączenia to czytelny
     komunikat, nie próba z cudzym tokenem.
   - Token Figmy przestrzeni: wpisuje go Admin, zapis zaszyfrowany razem z połączeniami, API oddaje tylko „jest / nie ma”.
     Organizacja domyślna bez własnego używa `FIGMA_TOKEN` jak dziś. Pamięć odpowiedzi Figmy czyszczona per token.
   - Ustawienia pokazują stan wspólnych tokenów tylko organizacji domyślnej.
   - Testy: żaden wspólny token nie wychodzi z żądaniem innej organizacji (podstawione serwery Jiry, Figmy i AI zapisują
     nagłówki); adres repozytorium GitHuba widoczny tylko we własnej organizacji.
   - Zrobione w PR 192.

5. **pdi, decyzje i model AI organizacji.** Pliki: `pdi.ts`, `suite-decisions.ts`, `suite-model.ts`, `suite-apps.ts`,
   `app.ts`.
   - Kolejka, stan i gotowość zmian `CHG-n` osobno dla organizacji; dzisiejsze dokumenty zostają kolejką domyślnej. Ta
     sama zmiana `CHG-1` w dwóch organizacjach to dwie różne zmiany (decyzja 11).
   - Kopia decyzji suity osobno dla organizacji; `CI_PDI_URL` i `CI_SUITE_DECISIONS_CMD` zasilają tylko domyślną.
   - Osobny `SuiteModel` na organizację ze wspólnymi limitami zapytań; `CI_AI_GATEWAY_KEY` tylko dla domyślnej.
   - Menu aplikacji i trasy konsoli odpowiadają dla każdej znanej organizacji; nieznana dostaje to, co dziś obca.
   - Testy: dwie organizacje z tym samym `CHG-1`, inny model w każdej, konsola widzi tylko połączenia pytanej organizacji.
   - Zrobione w PR 194. Do kroku 9 kolejka innej organizacji leży w jej pierwszej przestrzeni i nie jest wysyłana.

6. **Poświadczenia jednej organizacji.** Pliki: nowy `api-tokens.ts`, `http.ts`, `roles.ts`, `suite-criteria.ts`, `app.ts`,
   `routes-workspace.ts`, strona Settings, `packages/mcp/README.md`, [`TRUST.md`](TRUST.md).
   - Tokeny organizacji: `GET`, `POST` i `DELETE /api/tokens` (Admin). Zakres `criteria` (DI Quality) albo `read` (MCP,
     `qa story show`, pomoc operatora). Token widać raz, w bazie jest tylko skrót SHA-256, użycie trafia do audytu.
   - `GET /api/suite/criteria`: organizacja z tokenu; `organization` w adresie musi się z nim zgadzać, inaczej 403.
     Token konta usługowego tylko dla domyślnej (decyzja 6).
   - Webhook DI Channels (decyzja 5, P3), ogólny `CI_WEBHOOK_SECRET` tylko dla domyślnej (P4), zakres `CI_ADMIN_TOKEN`
     (decyzja 8, P8).
   - Testy: token A nie czyta niczego z B, odebrany nie działa, przestrzeń innej organizacji w treści od DI Channels daje
     404 i nic nie zapisuje.
   - Zrobione w PR 195.

7. **Logowanie i sesja.** Pliki: `suite-login.ts`, `accounts.ts`, `app.ts`, `http.ts`, `roles.ts`, `contracts/openapi.json`.
   - `suiteClaims()` zwraca role w każdej organizacji tokenu (tylko poprawne aliasy). Bez członkostwa i bez roli w żadnej:
     dzisiejsze dwa komunikaty.
   - Zakładanie organizacji (decyzja 4), organizacja startowa (decyzja 2), `POST /api/session/organization` (decyzja 3),
     `GET /api/auth/me` z organizacją bieżącą i listą.
   - Karta otwarta przed przełączeniem: interfejs dołącza do zmian organizację, którą pokazuje, a serwer odmawia (409), gdy
     sesja jest już w innej. Ta wartość może tylko zablokować zmianę, nigdy nie wybiera organizacji.
   - Testy: SL-04, SL-09 i SL-10 zmieniają znaczenie (organizacja nie jest już bramką); trzy organizacje, w tym jedna bez
     roli; inna rola w każdej; 403 poza listą; Owner w jednej nie jest Ownerem w drugiej.
   - Zrobione w PR 196 (wersja 0.5.0).

8. **Przełącznik w interfejsie.** Pliki: `App.tsx`, nowy `components/OrganizationSwitcher.tsx`, `lib/account.ts`,
   `lib/workspace.ts`, `e2e/`.
   - Nazwa bieżącej organizacji i lista z rolą w każdej, obok menu suity, z klas `dis-*`. Po przełączeniu aplikacja wczytuje
     się od nowa w przestrzeni startowej, bez danych poprzedniej organizacji w pamięci.
   - Testy: przełączenie klawiaturą, axe, brak przełącznika przy jednej organizacji, e2e z dwiema.
   - Zrobione w PR 197 (`e2e/organizations.spec.ts`).

9. **Zdarzenia z organizacją.** Warunek: nowa wersja di-contract i DI Decision, które przyjmuje pole (niżej). Pliki:
   `packages/core/src/pdi.ts`, `pdi.ts`, `app.ts`, `scripts/pdi-contract.json`.
   - Wysyłane zdarzenia niosą organizację przestrzeni; odbierane trafiają tylko do niej. Zdarzenie dla nieznanej organizacji
     albo dla zmiany, której w niej nie ma, jest odrzucone bez śladu w innych. Bez pola: organizacja domyślna.
   - Połączenie z pdi włącza się wtedy także dla pozostałych organizacji.
   - Zrobione (`packages/server/test/org-pdi-events.test.ts`, OE-01–08; kontrakt przypięty na 0.44.1):
     - Zdarzenie organizacji domyślnej i trybu `token` wychodzi bez `organization`, jak dziś. Zdarzenie innej
       organizacji niesie jej alias suity i `contract_version` co najmniej 0.44.0.
     - Każda organizacja z aliasem ma własne połączenie: kolejkę i stan w pierwszej przestrzeni, `/api/pdi`,
       `/api/changes` i prośbę o zatwierdzenie tylko ze swoimi zmianami. Organizacja bez aliasu nadal ma 404.
       `/api/suite-decisions` zostaje przy domyślnej.
     - `gate.decided` bez `organization` (albo z aliasem domyślnej) trafia do domyślnej, z aliasem innej organizacji
       tylko do niej, z audytem w niej. Para id i organizacja to klucz duplikatu.
     - Alias nieznany, niepoprawny albo organizacji bez połączenia: ten sam 403 bez zapisu i bez nazw organizacji.
     - Migracja danych niepotrzebna: kolejki innych organizacji leżą w ich przestrzeniach od kroku 5.
     - Na prod DI Decision przyjmuje drugie organizacje dopiero po `PDI_REGISTRIES_PATH`; do tego czasu odpowiada im 403,
       a zdarzenia czekają w kolejce (widać to w `/api/pdi` tej organizacji).

10. **Dokumentacja i wdrożenie.** README, [`ORGANIZATIONS-PLAN.md`](ORGANIZATIONS-PLAN.md),
    [`SUITE-LOGIN-PLAN.md`](SUITE-LOGIN-PLAN.md), [`DATA-DELETION.md`](DATA-DELETION.md), [`CHANNELS.md`](CHANNELS.md),
    [`DEPLOYMENT.md`](DEPLOYMENT.md): organizacje, role, tokeny, nowe znaczenie `CI_SUITE_ORGANIZATION`. Każdy wcześniejszy
    krok poprawia od razu to, co sam zmienia.
    - Zrobione w PR tego kroku; `CHANNELS.md` opisywał już `organization` (krok 6), bez zmian.

## Testy

**Izolacja (ISO, krok 3, w jobie `test` w CI).** Dwie organizacje, `acme` i `globex`, mają te same nazwy: przestrzeń
`mobile`, projekt, elementy `PAY-123`, zmianę `CHG-1`. Treść `globex` zawiera znacznik, którego nie ma nigdzie indziej.

- ISO-01 lista: przestrzenie, osoby, zaproszenia, zmiany i liczniki `acme` nie zawierają nic z `globex`.
- ISO-02 odczyt po identyfikatorze: 404, taki sam jak dla przestrzeni, która nie istnieje.
- ISO-03 zmiana: ustawienia, decyzje, pytania, analiza, usunięcie dają 404, a dane `globex` się nie zmieniają.
- ISO-04 wyszukiwanie i eksport: decyzje suity, audyt, historia, pliki kontraktu i kopie bez znacznika.
- ISO-05 zdarzenia: strumień `acme` milczy, gdy `globex` się analizuje; strumień zamyka się po przełączeniu.
- ISO-06 każda trasa: test bierze listę tras z serwera. Trasa, której nikt nie przypisał do przypadku, psuje test, więc nowa
  nie wejdzie bez sprawdzenia izolacji.
- ISO-07 logi: żądania `acme` nie zapisują w logu serwera znacznika ani identyfikatorów `globex`.
- ISO-08 magazyn: odczyt i zapis przestrzeni `globex` w zakresie `acme` nie daje wiersza, z pominięciem tras.

Kroki 4–9 dokładają do ISO swoje trasy. Role w teście: Owner `acme` (największe uprawnienia w swojej organizacji) i osoba
z rolą w obu, która pracuje w `acme`.

**Jedna organizacja działa jak dziś.** Dotychczasowe testy zostają bez zmian, poza trzema z kroku 7 i testami dostępu
`CI_ADMIN_TOKEN` z kroku 6. Dochodzi jeden: instalacja z danymi z 0.1.94 po aktualizacji ma te same przestrzenie, adresy,
role, odpowiedzi API i wysłane zdarzenia, bez przełącznika.

**Bramki każdego PR:** `npm ci`, `npm run typecheck`, `npm run test:scripts`, `npm run contract:check`,
`node scripts/sync-design.mjs check`, `npm run test:coverage`, `npm run build`, `npm run test:e2e:smoke`,
`npm run test:e2e`, `npm run test:e2e:live-mock`, `npm run test:e2e:beta-local`.

## Migracja na produkcji i wycofanie

Dane zmieniają kroki 2 i 3, a w bazie coś zmienia tylko krok 3. Przed wydaniem każdego z nich próba na lokalnej kopii:

1. Postgres 16 (jak w di-deploy), rola aplikacji bez superużytkownika i bez `BYPASSRLS`, schemat założony przez 0.1.94.
2. Dane przykładowe, nigdy produkcyjne: `default` z analizą, decyzjami i audytem, druga organizacja z dwiema
   przestrzeniami, przestrzeń usunięta, zaszyfrowane dokumenty, trwające sesje, kolejka do pdi.
3. Kopia, aktualizacja, porównanie: liczba dokumentów i wpisów każdej przestrzeni przed i po, skróty treści, logowanie
   starą sesją, drugi start bez zmian.
4. Wycofanie (niżej) i ponowna aktualizacja na tej samej bazie.
5. Wynik w opisie PR: polecenia, liczby, czas migracji.

Próba lokalna nie zastępuje środowiska test z etapu 3 planu pilotu: jeśli powstanie wcześniej, krok 3 najpierw idzie tam.

| Krok | Jak wycofać |
|---|---|
| 2 | Poprzedni obraz. Nowe pola w JSON są dla niego obojętne. Przestrzeni z `~` nie otwiera (nie ma ich na liście, trasy odpowiadają 422), ale zostają w danych i wracają po ponownej aktualizacji. Decyzje innych organizacji czekające w kolejce znów wysyła do pdi, więc przed wycofaniem trzeba je usunąć z kolejki. |
| 3 | Zatrzymać aplikację, uruchomić `packages/server/sql/rollback-organizations.sql` (dawne polityki, usunięcie kolumny i wpisu o migracji), uruchomić poprzedni obraz. Skrypt nie usuwa wierszy i ma test (PGO-02). Bez skryptu poprzedni obraz nie widzi w bazie żadnych danych i nie może nic zapisać; nic wtedy nie ginie. Pliki (`CI_DATA_DIR`) nie wymagają niczego. Gdy to nie wystarczy: baza `definition` z kopii `scripts/backup.sh` di-deploy, zrobionej tuż przed wdrożeniem. |
| 4–6 | Poprzedni obraz. Tokeny Figmy i organizacji zostają w bazie nieużywane. |
| 7–9 | Poprzedni obraz i usunięcie sesji (wszyscy logują się ponownie). Osoby spoza organizacji domyślnej tracą dostęp, ich dane zostają. |

## Czego potrzebują inne sesje

| Repozytorium | Co | Przed krokiem |
|---|---|---|
| `dbqm45/di-contract` | opcjonalne `organization` (alias organizacji suity) w kopercie `event.schema.json`; dziś koperta ma `additionalProperties: false` | 9 |
| `dbqm45/pdi` | odbiornik przyjmuje i sprawdza `organization`, zanim DI Definition zacznie je wysyłać; `gate.decided` z organizacją; decyzje do odczytu per organizacja (etap 1, punkt 5) | 9 |
| `dbqm45/di-channels` | `organization` w podpisanej treści `POST /api/webhooks/channels`; potem zdjęcie ograniczenia do `SUITE_ORGANIZATION` dla akcji DI Definition | po 6 i 7 |
| `dbqm45/di-channels` | wzorzec przestrzeni w `DI_CHANNELS_WORKSPACES` (`src/config.ts`) przyjmuje końcówkę `~<alias>` | zanim ktoś wskaże w nim przestrzeń z końcówką |
| `dbqm45/qa-platform` | wzorzec `_WORKSPACE` w `packages/qa_execution/definition.py` przyjmuje końcówkę `~<alias>` | zanim ktoś wskaże w nim przestrzeń z końcówką |
| `dbqm45/di-quality` | token DI Definition osobno dla organizacji zamiast jednego konta usługowego | po 6 |
| `dbqm45/di-deploy` | opis `CI_SUITE_ORGANIZATION` w `env.example/definition.env` (organizacja domyślna, nie ograniczenie); podbicie `DI_DEFINITION_TAG` po każdym wydaniu; kopia bazy przed krokiem 3 | po 3 i 7 |
| `dbqm45/di-identity` | nic: rola `di-definition:items-reader` i klient `di-quality` zostają | – |

Plan nie dodaje nowych wymaganych zmiennych środowiskowych.

## Czego plan nie robi

- Nie dzieli instalacji na osobne bazy ani schematy.
- Nie zmienia ról ani tego, co wolno każdej z nich; zmienia tylko, w jakiej organizacji obowiązują.
- Nie łączy konta Atlassian z kontem suity ani zespołu bety z organizacją suity.
- Nie dodaje połączenia z GitHubem.
- Nie daje żadnej organizacji widoku kilku firm naraz. Operator widzi listę organizacji i liczby jak dziś.
