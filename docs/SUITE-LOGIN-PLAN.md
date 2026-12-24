# Logowanie przez tożsamość suity (DI Identity)

Stan: 2026-11-25, zrobione (ten PR), sprawdzone na żywo na lokalnym Keycloak 26.4.7. Krok 2 przejścia aplikacji w ADR 17 §3 (`dbqm45/pdi`
`docs/17-tozsamosc-suity.md`): DI Definition loguje osoby przez wystawcę suity (`dbqm45/di-identity`, Keycloak, realm
`suite`, klient `di-definition`) obok logowania Atlassian. Dostęp do Jiry i Confluence dalej idzie przez połączenie
Atlassian przestrzeni — to nie logowanie. Pierwsza aplikacja, DI Release Control, przeszła 2026-11-25
(`dbqm45/evdt-shipscope-flags` 0.7.6).

## Co daje token suity

ID token klienta `di-definition` (sprawdzone na Keycloak 26.4.7 z realmem z `di-identity` 0.1.3): `sub` (osoba
w suicie), `name`, `preferred_username`, `organization` (lista aliasów organizacji suity), role aplikacji w
`resource_access.di-definition.roles` (`viewer`, `editor`, `admin`). **Bez e-maila**: suita daje go tylko aplikacjom,
które go potrzebują (DI3), a DI Definition do niego nie należy.

**Role per organizacja** (2026-12-01, krok 2 planu `dbqm45/di-identity` `docs/plan-role-per-organizacja.md`,
sprawdzone na Keycloak 26.7.5): logowanie prosi o zakres `openid profile organization:*` — dziś daje listę aliasów
także osobie w dwóch organizacjach (sam `openid` nie daje jej wtedy claimu), a po przełączeniu realmu obiekt po
aliasie: `organization: { acme: { resource_access: { "di-definition": { roles: [...] } }, groups: [...] } }`; zwykły
`resource_access` nie ma już wtedy tych ról. Nigdy razem z `organization:<alias>` (`invalid_scope`). `suiteClaims()`
w `suite-login.ts` czyta oba kształty: organizacje = lista albo klucze obiektu (tylko aliasy
`^[a-z0-9][a-z0-9-]{0,62}$`); role każdej organizacji z `organization[<alias>].resource_access[<klient>].roles`.
Od kroku 7 planu wielodostępności (`docs/plan-wielodostepnosc.md`) liczy się rola w każdej organizacji tokenu, nie
tylko w `CI_SUITE_ORGANIZATION` — patrz „Wiele organizacji” niżej.

**Koniec przejścia** (2026-12-01, krok 6 tego planu): realm daje role już tylko per organizacja (grupy organizacji
Keycloak 26.7, dawne role na wierzchu przenosi `identity roles migrate`), więc rezerwa z `resource_access[<klient>].roles`
na wierzchu zniknęła: zwykły `resource_access` nie daje ról. Claim `organization` jako lista nadal liczy się do
członkostwa, ale ról nie daje — taka osoba dostaje odmowę „brak roli”.

## Decyzje tego kroku

1. **Obok Atlassian, nie zamiast.** Tryb `accounts` bez zmian; gdy ustawione są `CI_SUITE_ISSUER`,
   `CI_SUITE_CLIENT_ID` i `CI_SUITE_CLIENT_SECRET`, ekran logowania ma też „Log in with the suite”. Przepływ: kod
   z PKCE (S256), `state` i `nonce` po stronie serwera, ciasteczko logowania jak przy Atlassian. ID token sprawdzany
   bez nowych zależności (`node:crypto`, RS256, klucze z JWKS wystawcy, `iss`, `aud`, `azp`, `exp`, `nonce`) — te same
   zasady co weryfikator w `dbqm45/di-service-template`.
2. **Organizacja z tokenu.** `CI_SUITE_ORGANIZATION` (alias, np. `acme`) wskazuje organizację suity pierwszej
   organizacji instalacji (`homeOrgId`). Zmienione w kroku 7 planu wielodostępności: organizacja nie jest już bramką,
   wchodzi osoba z rolą w co najmniej jednej organizacji tokenu (decyzja 1). Odmowa „not a member of the
   organization” zostaje dla tokenu bez żadnej organizacji.
3. **Rola z tokenu przy każdym logowaniu.** `admin` → Admin, `editor` → Member, `viewer` → Viewer; brak roli → odmowa
   („no role in DI Definition”). Owner nie przychodzi z suity: Owner zostaje, dopóki token daje `admin`; token z niższą
   rolą obniża go. Zmiana roli w suicie działa od następnego logowania osoby; do tego czasu sesja (do 7 dni) ma rolę
   z poprzedniego logowania, jak w Release Control.
4. **Osoba suity to osobne konto** (`provider: suite`, `subject` = `sub`), także gdy ta sama osoba ma konto Atlassian.
   Bez e-maila nie da się ich bezpiecznie połączyć; połączenie kont — razem z Admin Console (AC1).
5. **Owner przez suitę.** Osoba z rolą `admin` zostaje Ownerem, gdy organizacja nie ma Ownera — także na pustej
   instalacji, gdzie pierwsza taka osoba zakłada pierwszą organizację (odpowiednik `CI_BOOTSTRAP_EMAIL`, bez e-maila).
   Dzięki temu lokalnie wystarczy suita, bez klienta OAuth Atlassian, a organizacja nie zostaje bez Ownera na stałe,
   gdy token obniży poprzedniego.
6. **Czego osoba suity nie dostaje:** operatora instalacji (to e-mail z `CI_OPERATOR_EMAILS`), zaproszeń (zaproszenie
   jest na e-mail; w suicie dostęp nadaje rola w produkcie — `di-identity`: `role grant di-definition:<rola>`).

## Wiele organizacji (krok 7 planu wielodostępności, 2026-12-24)

Decyzje 1–4 z `docs/plan-wielodostepnosc.md`; kształt claimu `organization` bez zmian.

1. **Członkostwa z tokenu przy każdym logowaniu.** Każda organizacja tokenu z rolą tej aplikacji daje członkostwo
   w organizacji instalacji o tym aliasie (`CI_SUITE_ORGANIZATION` → pierwsza organizacja, inne → organizacja z polem
   `suite` = alias), z rolą jak wyżej. Organizacja tokenu bez roli nie daje członkostwa. Członkostwo w organizacji
   z aliasem suity, której nie ma już w tokenie (albo bez roli), znika razem z sesjami osoby w niej; członkostwa
   w organizacjach bez aliasu suity (np. z zaproszenia) zostają.
2. **Organizacja startowa.** Sesja pamięta tylko bieżącą organizację: `CI_SUITE_ORGANIZATION`, jeśli osoba ma w niej
   rolę, inaczej pierwsza według aliasu.
3. **Przełączanie.** `GET /api/auth/me` zwraca `organizations: [{ id, name, alias, role }]` (bieżąca w `org`).
   `POST /api/session/organization` z `{ organization: <id> }` przenosi sesję (rola Viewer wystarczy); organizacja
   spoza listy osoby — 403, zły body — 422. Zmiana z nagłówkiem `x-ci-organization` innym niż organizacja sesji
   dostaje 409 (karta otwarta przed przełączeniem w innej); nagłówek nigdy nie wybiera organizacji, a samo
   przełączenie i wylogowanie go nie sprawdzają.
4. **Zakładanie organizacji.** Pierwsze logowanie osoby z `admin` w organizacji suity, której instalacja jeszcze nie
   ma, zakłada ją (nazwa = alias) z tą osobą jako Ownerem i pierwszą przestrzenią `demo~<alias>` w trybie demo;
   wpis w audycie organizacji i instalacji. Rola niższa niż `admin` organizacji nie zakłada. Owner w jednej
   organizacji nie jest Ownerem w innej.
5. **Jedna organizacja działa jak dziś:** lista ma jedną pozycję, konto, rola i przestrzenie bez zmian.
6. **Przełącznik w interfejsie (krok 8).** Z dwiema organizacjami lub więcej obok menu suity pojawia się lista organizacji osoby z rolą w każdej; wybór woła `POST /api/session/organization` i przeładowuje aplikację do przestrzeni startowej nowej organizacji. Każda zmiana z interfejsu niesie nagłówek `x-ci-organization` (punkt 3). Z jedną organizacją przełącznika nie ma.

## Konfiguracja

| Zmienna | Znaczenie |
|---|---|
| `CI_SUITE_ISSUER` | wystawca, np. `http://localhost:8180/realms/suite` (lokalnie) |
| `CI_SUITE_CLIENT_ID` | klient w realmie, domyślnie `di-definition` |
| `CI_SUITE_CLIENT_SECRET` | sekret klienta (`npm run identity -- secrets` w `di-identity`: `SUITE_CLIENT_SECRET_DI_DEFINITION`) |
| `CI_SUITE_ORGANIZATION` | alias **organizacji domyślnej**: pierwszej organizacji instalacji; zapisany przy pierwszym starcie, z innym (albo z aliasem innej organizacji) serwer nie startuje. Nie jest bramką logowania (krok 7). Wyznacza: organizację startową sesji, jedyną organizację wspólnych sekretów ze środowiska (decyzja 7), zasięg `CI_ADMIN_TOKEN` i `CI_READ_TOKEN` (decyzja 8) i organizację połączoną z pdi (do kroku 9) |

W `di-identity`: `REDIRECT_DI_DEFINITION=<CI_PUBLIC_URL>/*` przed `configure`. Powrót z suity:
`<CI_PUBLIC_URL>/api/auth/suite/callback`. Wystawca przez `http://` tylko na `localhost`/`127.0.0.1`.

## Przełącznik aplikacji suity (kontrakt 0.38.0)

Osoba zalogowana przez suitę widzi w pasku górnym ikonę siatki z menu aplikacji suity, tym samym co w DI Decision
i DI Release: „Your apps” (aplikacje z rolą i stroną, bieżąca zaznaczona) i „More in the suite” (reszta, przygaszona,
z dopiskiem „No access” albo „No page here”). Listę daje `GET /api/suite/apps`: serwer pyta usługę tożsamości
(`GET <origin wystawcy>/api/suite/applications?organization=<alias bieżącej organizacji>&sub=<osoba>`; organizacja bez aliasu suity — bez menu) tokenem konta
usługowego `CI_SUITE_CLIENT_ID` (client credentials; w `di-identity` rola `di-identity:applications-reader`, którą
`configure` nadaje klientom poufnym suity), sprawdza odpowiedź z kontraktem (`packages/server/src/suite-apps.ts`,
kopia schematu w `packages/server/test/fixtures/di-contract/0.38.0/`) i trzyma ją 5 minut (błąd 1 minutę, w logu bez
tokenu i wartości). Osoba zalogowana przez Atlassian, tryb tokenów albo niedostępna usługa tożsamości: `{ apps: null }`
i brak menu. Nie ma nowych zmiennych.

Wygląd menu to przypięta kopia designu suity (`dbqm45/di-contract` `design/`) w `packages/web/src/design/`, nigdy
nie edytowana tutaj: `scripts/design-pin.json` wskazuje commit, `node scripts/sync-design.mjs sync|check` ją kopiuje
albo porównuje (CI uruchamia `check`). Od Q1 cała aplikacja stoi na tokenach suity, a od Q2 `styles.css` importuje
też `components.css`, więc menu nie wstawia już własnego stylu (README, „Wygląd suity”). Testy: SA-01…05
(`suite-apps.test.ts`), SL-12…13, SW-01…07 (`packages/web/test/suiteApps.test.ts`).

## Kryteria akceptacji (testy `packages/server/test/suite-login.test.ts`)

- SL-01: bez konfiguracji suity trasa logowania suity odpowiada 404, a `/api/auth/me` nie oferuje przycisku.
- SL-02: logowanie przekierowuje do wystawcy z `code_challenge` (S256), `state`, `nonce`, zakresem
  `openid profile organization:*` i adresem powrotu; `state` w krótkim ciasteczku.
- SL-03: osoba z rolą `editor` w organizacji wchodzi jako Member; drugie logowanie to to samo konto.
- SL-04: osoba bez żadnej organizacji i osoba bez roli w żadnej są odrzucone z czytelnym powodem; sesji brak.
- SL-05: token podpisany obcym kluczem, z innym `aud`/`azp`, `nonce` albo przeterminowany — odrzucony.
- SL-06: pierwsza osoba z `admin` na pustej instalacji zostaje Ownerem; Owner zostaje przy `admin`, spada przy `viewer`.
- SL-07: osoba suity nie jest operatorem i nie ma e-maila w `/api/auth/me`.
- SL-08: claim `organization` jako lista — członkostwo tak, role nie: odmowa „brak roli”, nawet z rolą na wierzchu.
- SL-09: claim jako obiekt — każda organizacja tokenu daje własną rolę, start w `CI_SUITE_ORGANIZATION`; SL-09b:
  admin w acme i viewer w globex, skonfigurowany globex → Viewer w globex i start tam.
- SL-10: role z wierzchu nigdy się nie liczą; organizacja bez roli nie daje członkostwa.
- SL-11: zniekształcone wpisy organizacji i aliasy nie dają ról.
- SL-15–SL-22 (wiele organizacji): zakładanie przez admina z przestrzenią demo; trzy organizacje, jedna bez roli;
  przełączanie tylko na organizację osoby (403, 422, 401, brak Origin); Owner w jednej nie jest Ownerem w drugiej;
  start poza organizacją domyślną; utrata organizacji z tokenu; 409 z nieaktualnej karty; jedna organizacja jak dziś.

Na żywo: lokalny Keycloak z realmem `suite`, organizacja i konto testowe jak przy Release Control
(`dbqm45/pdi` `docs/plan-budowy-suity.md`, stan 2026-11-25).

## Uruchomienie lokalne

1. `di-identity`: Keycloak na `localhost:8180`, `REDIRECT_DI_DEFINITION=http://localhost:4317/*`, `configure`,
   `secrets --env-file <plik>` (sekret `SUITE_CLIENT_SECRET_DI_DEFINITION`), organizacja i rola:
   `role grant di-definition:admin <osoba>` dla pierwszego Ownera, `di-definition:editor` dla Membera.
2. DI Definition: `CI_AUTH_MODE=accounts`, `CI_SUITE_ISSUER=http://localhost:8180/realms/suite`,
   `CI_SUITE_CLIENT_SECRET` z pliku, `CI_SUITE_ORGANIZATION=<alias>`, potem `npm start` i „Log in with the suite”.
   Keycloak pyta najpierw o nazwę użytkownika, hasło na drugim ekranie.

Sprawdzone 2026-11-25: Owner (`admin`), Member (`editor`), odmowa spoza organizacji i bez roli, bez e-maila w koncie.
