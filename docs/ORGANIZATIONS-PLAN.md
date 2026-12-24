# Wiele organizacji na jednej instalacji

Stan: 2026-11-09, zrobione; uzupełnione 2026-12-24 o plan wielodostępności (kroki 2–8, sekcja niżej). Warunek T10 z `docs/BETA-PLAN.md` (zapisy do bety): zespoły bety pracują na
jednej instalacji, a żaden nie widzi przestrzeni, ludzi ani audytu innego. Wcześniej instalacja miała jedną
organizację (`docs/ACCOUNTS-PLAN.md`), a rola obowiązywała we wszystkich przestrzeniach.

## Model
- **Organizacja** (`orgs` w `_platform`): `id`, `name`, `createdAt`, opcjonalnie `suite` (alias organizacji suity). Pierwsza (`homeOrgId`, powstaje przy pierwszym
  Ownerze) obejmuje przestrzenie bez własnej organizacji, w tym `default`, oraz połączenie z pdi.
- **Przestrzeń** ma `orgId` (w `workspaces.json`); brak = pierwsza organizacja, więc istniejące dane nie wymagają
  migracji. Przestrzeń założona przez osobę należy do jej organizacji.
- **Osoba** ma członkostwo w organizacji (`userId`, `orgId`, `role`); może mieć ich kilka, a sesja pracuje w jednej
  ([`plan-wielodostepnosc.md`](plan-wielodostepnosc.md), krok 2). Zaproszenie ma `orgId`; osoba,
  która już jest w organizacji, po otwarciu zaproszenia do innej zostaje w swojej.
- **Operator instalacji**: konto, którego e-mail jest w `CI_OPERATOR_EMAILS` (albo maszyna z `CI_ADMIN_TOKEN`). To nie
  rola w organizacji: operator może otwierać organizacje i widzieć ich listę.

## API
- `GET /api/orgs` (operator): organizacje z przestrzeniami, liczbą osób i otwartych zaproszeń.
- `POST /api/orgs` (operator) `{ name, workspace: { id, name? }, ownerEmail }`: nowa organizacja, jej pierwsza
  przestrzeń (tryb demo, jak świeża instalacja) i jednorazowe zaproszenie jako Owner na podany e-mail, ważne 7 dni.
  Link jest w odpowiedzi tylko raz. Do `id` serwer dopisuje `~` i oznaczenie organizacji: alias suity, a bez niego początek `id` organizacji (`beta~acme`, `beta~1a2b3c4d`). W trybie `token` trasa nie istnieje (404).
- `GET /api/auth/me` podaje też `user.operator`, `org` i `home` (przestrzeń, w której otwiera się aplikacja:
  `default`, gdy osoba ją widzi, inaczej pierwsza przestrzeń jej organizacji). UI przełącza się na `home`, gdy adres
  nie wskazuje przestrzeni.

## Widoczność (tryb `accounts`)
- Osoba widzi tylko przestrzenie swojej organizacji: `/api/workspaces` je filtruje, a trasy przestrzeni innej
  organizacji (`/api/w/:ws/…`, a dla `default` także `/api/…`) odpowiadają 404, jak nieznana przestrzeń.
- Osoby, zaproszenia, zmiana roli i usunięcie dotyczą tylko organizacji osoby; każda organizacja ma co najmniej
  jednego Ownera.
- Audyt zdarzeń organizacji (osoby, zaproszenia, przestrzenie) trafia do jej pierwszej przestrzeni; otwarcie
  organizacji jest też w audycie pierwszej organizacji (kto otworzył, dla kogo zaproszenie).
- Tokeny instalacji (`CI_ADMIN_TOKEN`, `CI_READ_TOKEN`) widzą treść przestrzeni tylko organizacji domyślnej (decyzja 8);
  token organizacji (`/api/tokens`) widzi tylko swoją. Tryb `token` bez zmian.

## Ograniczenia
- **pdi per organizacja** (krok 9 planu wielodostępności): organizacja z aliasem suity ma własne połączenie z pdi
  (kolejka w pierwszej przestrzeni, `/api/pdi`, `/api/changes`, prośba o zatwierdzenie) i wysyła zdarzenia z aliasem
  w `organization`; organizacja domyślna wysyła je bez pola, jak dawniej. Organizacja bez aliasu (zakładana przez
  operatora, logowanie przez Atlassian) ma 404. Decyzje z pdi trafiają tylko do organizacji z pola `organization`
  (bez pola: domyślna); obcy albo nieobsługiwany alias dostaje 403 bez zapisu.
- Zaproszenie (logowanie przez Atlassian) nie daje drugiej organizacji osobie, która już ma jedną; kilka organizacji
  daje logowanie przez suitę (`docs/SUITE-LOGIN-PLAN.md`).
- Brak zmiany nazwy organizacji. Usunięcie organizacji z danymi (poza pierwszą): `POST /api/orgs/:id/erase`
  (`docs/DATA-DELETION.md`).
- Zajęty `id` daje 409 tylko we własnej organizacji: poza pierwszą `id` kończy się na `~<oznaczenie organizacji>`.

## Wiele organizacji (plan wielodostępności, kroki 2–8, 2026-12-24)

Szczegóły i decyzje 1–11: [`plan-wielodostepnosc.md`](plan-wielodostepnosc.md).

- **Organizacja domyślna** to pierwsza organizacja instalacji, związana z `CI_SUITE_ORGANIZATION` (alias zapisany przy
  pierwszym starcie). Tylko ona używa wspólnych sekretów ze środowiska (`JIRA_API_TOKEN`, `CONFLUENCE_API_TOKEN`,
  `FIGMA_TOKEN`, klucze dostawców AI; decyzja 7), ogólnego `CI_WEBHOOK_SECRET` i tokenów instalacji. Model platformy
  (`CI_AI_*`) służy wszystkim.
- **Organizacje suity.** Logowanie przez suitę daje członkostwo w każdej organizacji tokenu z rolą tej aplikacji;
  osoba z `admin` w organizacji, której instalacja jeszcze nie zna, zakłada ją przy pierwszym logowaniu (Owner,
  przestrzeń `demo~<alias>`). Rola jest per organizacja.
- **Połączenia ze źródłami** (Atlassian, token Figmy) są per przestrzeń: Admin ustawia je w ustawieniach. Inna
  organizacja bez własnego połączenia dostaje jasny komunikat, nigdy cudzego tokenu.
- **Model AI i decyzje suity** organizacji idą według jej aliasu suity (krok 5).
- **Tokeny organizacji** (`/api/tokens`, Admin): zakresy `read` i `criteria`, do 50 na organizację, w `_platform`
  tylko skrót SHA-256; token widzi wyłącznie swoją organizację (krok 6).
- **Przełącznik** (krok 8): z dwiema organizacjami lub więcej obok menu suity; sesja pracuje w jednej naraz
  (`POST /api/session/organization`).
- **Jedna organizacja działa jak dziś:** bez przełącznika, z tymi samymi przestrzeniami, sekretami i pdi.

## Testy
`packages/server/test/organizations.test.ts` (ORG-01–11): otwarcie przez operatora i odmowa dla innych, dołączenie
Ownera i `home`, izolacja tras przestrzeni, przestrzeń tworzona w organizacji osoby, osoby i zaproszenia per
organizacja, ostatni Owner, audyt, pdi tylko w organizacji z aliasem suity, osoba zostaje w swojej organizacji, tryb
`token`. `packages/web/test/account.test.ts`: wybór przestrzeni startowej.
