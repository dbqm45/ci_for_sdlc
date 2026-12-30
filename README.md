# Continuous Intelligence for Product & Software Definition

> **„Czy naprawdę wiemy, co budujemy — i czy wszystkie źródła wiedzy mówią to samo?”**

Warstwa AI, która łączy **Jira** (wymagania), **Confluence** (wiedza, reguły biznesowe, decyzje) i **Figma** (design) — a opcjonalnie stan obecny kodu z rekonstrukcji tf (`reconstruction.json`) — wykrywa **luki, konflikty, niejednoznaczności, nieaktualne informacje i brakujące scenariusze**, zadaje pytania, których zespół nie zadał, pokazuje **dowody** dla każdego wniosku i określa, czy feature jest **gotowy do implementacji**. Po zatwierdzeniu pilnuje, żeby nic się nie „rozjechało” (**continuous drift detection**).

Produkt **nie analizuje kodu** — to świadoma decyzja zakresu MVP: najpierw „czy wiemy, co budujemy?”, dopiero później „jak to zbudować?”.

![status](https://img.shields.io/badge/status-MVP-4f46e5)

---

## Szybki start

> Pierwszy raz? Instrukcja krok po kroku dla osób nietechnicznych (Docker, klucze Jira/Confluence/Figma, pierwsza
> historyjka i podsumowanie na dashboardzie): [`ONBOARDING.md`](ONBOARDING.md).

Wymagania: Node.js ≥ 22.12.

```bash
npm install
npm start
```

Następnie otwórz http://127.0.0.1:4317 (demo workspace „Checkout”). Przy pierwszym `npm start` interfejs buduje się automatycznie; po zmianach w UI uruchom `npm run build`.

Jedno polecenie, które samo sprawdza Node, instaluje zależności, zbiera klucze i uruchamia aplikację:

```bash
npm run local
```

Klucze bierze ze zmiennych środowiskowych, z 1Password (`op run` z plikiem odwołań `~/.config/ci-sdlc.env`, zob.
[`docs/LOCAL-ENVIRONMENT.md`](docs/LOCAL-ENVIRONMENT.md), sekcja 2) albo pyta o brakujące w terminalu; niczego nie
zapisuje do pliku. Przycisk *Connect Atlassian*: `npm run local -- --oauth`; logowanie kontem Atlassian:
`npm run local -- --accounts`; tryb deweloperski: `npm run local -- --dev`; wszystkie opcje: `npm run local -- --help`.

Tryb deweloperski (hot reload UI + API):

```bash
npm run dev
```

UI: http://localhost:5173, API: http://127.0.0.1:4317. W bloki poleceń w tym README nie są wpisane komentarze — wklejaj je w całości (zsh na macOS nie traktuje `#` jako komentarza).

Testy i typecheck:

```bash
npm test
npm run typecheck
```

Testy przechowywania w Postgresie (`packages/server/test/postgres.test.ts`) bez bazy są pomijane. Przed pushem zmian w `packages/server/src/backend.ts` albo w schemacie uruchom je lokalnie — ta sama rola i baza co w CI (`docker-compose.test.yml`, Docker):

```bash
npm run db:test:up
npm run test:pg
npm run db:test:down
```

`test:pg` używa `CI_TEST_DATABASE_URL`, jeśli jest ustawione, a bez działającej bazy kończy się podpowiedzią zamiast cichego pominięcia testów.

Pokrycie testów jednostkowych (raport w `packages/*/coverage/`):

```bash
npm run test:coverage
```

Testy e2e (Playwright, Chromium) budują UI i uruchamiają serwer w trybie demo na porcie 4399 (zmiana przez `E2E_PORT`) z pustym katalogiem danych w katalogu tymczasowym — nie dotykają `.ci-data`. Przeglądarkę instaluje się raz:

```bash
npx playwright install chromium
npm run test:e2e
```

Gdy Chromium jest już zainstalowany poza Playwrightem, wskaż go zmienną `PW_CHROMIUM_PATH`.

`npm run test:e2e:live-mock` uruchamia aplikację w trybie Live na lokalnych atrapach Jira, Confluence, Figma
i dostawcy AI zgodnego z OpenAI (tylko `127.0.0.1`, fikcyjne tokeny, bez sekretów) — szczegóły w [`docs/TEST-DATA-GENERATOR.md`](docs/TEST-DATA-GENERATOR.md#62-e2e-w-trybie-live-na-atrapach-playwright).

Każdy obszar aplikacji ma własny plik w `e2e/` (ścieżki podobne są zgrupowane razem), a ID przypadku jest w nazwie testu:

| Plik | ID | Ścieżki użytkownika |
|---|---|---|
| `navigation.spec.ts` | NAV | menu boczne, głębokie linki, nieznany element i adres, okruszki |
| `overview.spec.ts` | OVR | stan projektu, „Analyze now”, ryzyka i epiki, reset demo |
| `backlog.spec.ts` | BKL | wyszukiwanie, filtr typu i stanu, rozwinięcie wymiarów |
| `item.spec.ts` | ITM | zatwierdzenie i wycofanie, zatwierdzenie wymuszone, epik, zakładki, „WHY?”, AI review, ponowne zatwierdzenie po driftcie |
| `decisions.spec.ts` | DEC | odpowiedź (opcja, „Other”, akceptacja ryzyka, „Not applicable”), ponowne otwarcie, filtr tematów, „Challenge this feature” |
| `drift.spec.ts` | DRF | wpływ zmiany na zatwierdzone elementy, filtr zdarzeń informacyjnych, regresja „DRIFT DETECTED” |
| `impact.spec.ts` | IMP | analiza wpływu z przykładu i z identyfikatora |
| `settings.spec.ts` | SET | test połączeń, reguły polityki, nazwa decydenta, równoczesna edycja |
| `audit.spec.ts` | AUD | wpis zatwierdzenia, filtr rodzaju, szczegóły zmiany ustawień |
| `accessibility.spec.ts` | A11Y | axe (WCAG 2 A/AA) na każdej stronie, migawki drzewa dostępności |
| `csp.spec.ts` | CSP | każda strona, zakładki, graf i analiza wpływu pod nagłówkiem CSP serwera (`style-src 'self'`) bez naruszeń |
| `visual.spec.ts` | VIS | zrzuty ekranu kluczowych stron (tylko w nocnym przebiegu, patrz niżej) |

Testy dzielą jeden serwer, więc biegną po kolei; `e2e/support/helpers.ts` przed każdym testem przywraca czysty stan przez API.

### Testy regresji

Jedna kopia testów, zestawy wybierane tagami. Pełny opis, procedura wzorców wizualnych i polityka kwarantanny: [`docs/TESTING-REGRESSION.md`](docs/TESTING-REGRESSION.md).

| Zestaw | Kiedy | Polecenie |
|---|---|---|
| smoke (`@smoke`) | każdy push i PR (`ci.yml`) | `npm run test:e2e:smoke` |
| PR | każdy push i PR (`ci.yml`) | typecheck, `npm run test:coverage` (z testem kontraktu API), `npm run test:e2e` (z `@a11y`), `npm run test:e2e:live-mock` |
| nocny | w poniedziałki 02:17 UTC i ręcznie (`regression-nightly.yml`) | e2e na Chromium, Firefox i WebKit ×2 bez tolerancji dla flaky, `npm run test:visual`, `npm run test:mutation` |

Pozostałe polecenia: `npm run test:a11y`, `npm run test:contract` (`test:contract:update` akceptuje zmianę API).

### Docker (środowisko lokalne z prawdziwymi integracjami)

Ten sam obraz, który CI testuje i publikuje do GHCR przy każdym merge'u do `main`. Dane w wolumenie `ci-data`, port tylko
na `127.0.0.1`, sekrety ze zmiennych środowiskowych (najlepiej wstrzykiwanych z menedżera haseł, np. `op run -- …`):

```bash
export CI_ADMIN_TOKEN=$(openssl rand -hex 32)
export CI_READ_TOKEN=$(openssl rand -hex 32)
docker compose up -d --build
```

Dla początkujących: [`ONBOARDING.md`](ONBOARDING.md). Szczegóły techniczne (darmowe konta Jira, Confluence i Figma, tokeny, lokalny model AI przez Ollamę, kopie zapasowe):
[`docs/LOCAL-ENVIRONMENT.md`](docs/LOCAL-ENVIRONMENT.md).
Plan generatora danych testowych i środowiska sandbox (Jira, Confluence, Figma): [`docs/TEST-DATA-GENERATOR.md`](docs/TEST-DATA-GENERATOR.md).

### Co zobaczysz w demo

Workspace „Checkout” odtwarza przykłady z koncepcji produktu:

| Element | Co wykrywa system |
|---|---|
| **PAY-125 Retry payment** | 🔴 NOT READY — brak strategii idempotencji (API przyjmuje powtórzone żądania), niezdefiniowane zachowanie po nieudanym retry, brak stanu „loading” w Figmie; konflikt timeoutu 30 s vs 60 s; nieaktualna „Retry Policy (2025)” |
| **PAY-127 (bug)** Duplicate charge | Bug Intelligence: potencjalna przyczyna = brak idempotencji w PAY-125; brak testu regresyjnego |
| **CHK-201 Place order** | CONFLICT: Jira mówi 45 s, Confluence 30 s |
| **CHK-202 Order status** | Wymaganie „immediate confirmation” vs asynchroniczne API (UC-04) |
| **PAY-124 Delete saved card** | Brak potwierdzenia akcji destrukcyjnej, Figma bez stanu błędu, wymaganie bez taska (Story ↔ Tasks) |
| **PAY-123, CHK-203** | 🟢 READY FOR IMPLEMENTATION |

**Scenariusz drift:** otwórz PAY-123 → *Approve for implementation* → na stronie *Project health* kliknij *Apply* przy „Confluence: payment timeout 30 s → 60 s” → system pokaże `🔴 DRIFT DETECTED`, konflikt Jira ↔ Confluence i „Impact detected” na zatwierdzonej story.

---

## Funkcje (MVP)

- **Context Discovery & Context Graph** — encje (Epic, Story, Task, Bug, dokument, ramka Figma, domena, decyzja) i relacje (`belongs_to`, `implements`, `documented_by`, `designed_by`, `depends_on`, `references`, `supersedes`, …). Każda krawędź ma typ, pewność i powód (link jawny vs dopasowanie semantyczne). W zakładce *Context* elementu graf sąsiedztwa jest pogrupowany według źródła (Jira, Confluence, Figma) w dwóch kolumnach; można go przybliżać (+/−, Ctrl + kółko), przesuwać, otworzyć powiększony (*Enlarge*, Esc zamyka), filtrować legendą, a kliknięcie węzła Jira otwiera ten element.
- **Claims** — normalizacja faktów (timeout, limit retry, idempotencja, tryb sync/async, limity, czas sesji, rozmiar pliku) i wykrywanie konfliktów semantycznych między źródłami.
- **Silnik reguł (Hybrid Intelligence)** — deterministyczne, audytowalne reguły: GAP / CONFLICT / AMBIGUITY / OUTDATED / MISSING COVERAGE / DRIFT. Lista reguł i ich wyłączanie w *Settings → Policy*; tam też format kryteriów akceptacji i progi rozmiaru historyjki (*Story shape*) oraz progi planu wydania (*Release plan*: MVP z etykiet `release:R1`, flagi z `flag:`, reguły `REL-*`).
- **Semantic AI (opcjonalnie)** — recenzent specyfikacji + adversarial review; **każde finding AI musi cytować źródło**, inaczej jest odrzucane.
- **State machine & User Journey Coverage** — wymagane stany UI (z AC i wykrytych cech feature'u) vs wymagania vs Figma; pokrycie ścieżek użytkownika.
- **Adversarial review („Challenge this feature”)** — pytania o scenariusze, których specyfikacja nie obejmuje (lost response, double click, session expiry, HTTP 500, …). Pytania już rozwiązane przez Jira/Confluence/decyzję są oznaczane jako odpowiedziane, ze wskazaniem źródła.
- **Pytania od ludzi (R1–R4, [`docs/REFINEMENT-PLAN.md`](docs/REFINEMENT-PLAN.md))** — każdy w zespole dodaje pytanie albo myśl przy historyjce (na stronie albo w Slacku przez DI Channels); liczy się do gotowości po przyjęciu przez PO. Gdy przestrzeń ma AI, po zapisaniu pytania model proponuje w tle jedno jasne pytanie refinementowe; autor je przyjmuje, poprawia albo zostawia swoje, a jego oryginalne słowa zostają przy pytaniu na zawsze. Tekst przechodzi przez redakcję danych i limit znaków jak każde źródło; propozycja, która dopisuje liczbę, klucz zgłoszenia, link albo adres spoza tekstu autora, nie jest pokazywana. Bez AI pytanie zostaje w brzmieniu autora. Ocena: `npm run eval:rephrase` (zestaw w `packages/core/evals/rephrase.cases.json`). Pytania o to samo (ludzi i silnika) strona proponuje połączyć, z listą wspólnych słów jako uzasadnieniem; łączy człowiek, a każde pytanie zostaje pod wiodącym w słowach i z nazwiskiem autora, z możliwością odłączenia i cofnięcia. Pytanie, na które odpowiada już wcześniejsza decyzja, dostaje ją jako propozycję odpowiedzi z cytatem. Pytanie można odłożyć do daty (R4): do tego dnia nie liczy się do gotowości, potem wraca otwarte. Przy każdym otwartym pytaniu można powiedzieć „to też moje pytanie”; strona pokazuje, ile osób za nim stoi, bez rankingu.
- **Ustalenia z komentarzy (AN12, kontrakt di-contract 0.46.0)** — z przełącznikiem admina *Settings → Jira → Read
  the stories' comments* (tylko tryb live z Jirą i modelem AI; liczy się do limitu AI) każda synchronizacja czyta
  komentarze historyjek i błędów, które zmieniły się od ostatniego odczytu (najwyżej 40 na przebieg). Szum odsiewają
  reguły, bez modelu: boty, „+1”, zmiany statusu, cytaty i podpisy (ten sam zestaw `contract/fixtures/comment-noise/`
  co w tf); model jest pytany tylko wtedy, gdy przefiltrowane komentarze się zmieniły. Proponuje pozycje `rejected`
  (odrzucony wariant), `non_goal` (czego historyjka nie robi) i `decision` (jak to zrobić), każdą z dosłownym cytatem,
  numerem komentarza, autorem i dniem; propozycja z cytatem, którego w komentarzu nie ma, jest odrzucana. Sekcja
  *From comments* na stronie historyjki: **Accept** / **Strike** / **Undo** (rola Member i wyżej, tylko człowiek —
  token maszynowy dostaje 403), każda zmiana w audycie; skreślona pozycja nie wraca przy następnym odczycie. Kryterium
  akceptacji nigdy nie powstaje z komentarza. Na zewnątrz wychodzą tylko pozycje przyjęte: trasa
  `GET /api/suite/stories/<KLUCZ>` dla fabryki agentów (`intake.py definition` w tf, token z `tf login`). Plan:
  `docs/plan-an12-ustalenia-z-komentarzy.md` w repozytorium pdi.
- **Questions → Human Decisions** — każde pytanie ma opcje + „Other”; decyzja (lub „accept risk” / „not applicable”) zamyka finding, trafia do logu decyzji i sama staje się źródłem claims (np. decyzja „idempotency key” ujawni, że dokumentacja API jej przeczy).
- **Feature Readiness** — wymiary (Requirements, Design, Documentation, Architecture, User Journeys, Error Handling, Dependencies), status 🟢/🟡/🔴; finding krytyczny zmienia status niezależnie od średniej.
- **Epic / Story / Task / Bug** — osobne modele analizy (rollup epiku, pokrycie AC przez taski, kompletność bug reportu, root cause).
- **Continuous Drift Detection** — snapshoty, porównanie z poprzednią analizą i z zatwierdzonymi baseline'ami, webhooki, harmonogram, live update (SSE).
- **Impact Analysis** — „co jeszcze dotknie ta zmiana?” (tekst lub id encji).
- **Decision Debt, Project Health, Domain Detection, metryki** (Specification Health, Design Coverage, Journey Coverage, Documentation Consistency, Readiness, Drift).
- **Enterprise security** — sekrety tylko w zmiennych środowiskowych, redakcja danych osobowych przed wysłaniem do AI, limit znaków na źródło, szyfrowanie stanu at-rest (AES-256-GCM), audit log z listą źródeł wysłanych do modelu, możliwość pracy bez AI.
- **CLI / quality gate** — `npm run analyze -- --fail-on critical` zwraca kod 1, gdy coś jest NOT READY (do pipeline'ów CI).
  Z `--repo <checkout>` sprawdza zmiany z `docs/project/changes/` repozytorium (intent, plan, `release.yaml`) — bramka na PR:
  [`docs/REPO-CHANGES.md`](docs/REPO-CHANGES.md), szablon workflow w `docs/templates/change-check.yml`.
- **Ślad kryterium akceptacji do testu i wyniku** — wyniki testów w formacie JUnit XML (Vitest, Jest, pytest, JUnit,
  Playwright) łączą się z kryteriami po nazwie testu `KLUCZ/AC-n` (np. `PAY-124/AC-2 the card disappears`; także
  `US-02/AC-1` dla identyfikatora wymagania z `plan.md` cięcia). Każde kryterium dostaje stan *passed / failed /
  untested*, a reguły `TEST-001` (kryterium bez testu, gdy element ma już testy), `TEST-002` (test kryterium nie
  przechodzi) i `TEST-003` (test wskazuje kryterium, którego już nie ma) dają ostrzeżenia. Źródła wyników:
  `npm run analyze -- --tests <plik albo katalog>` w CLI i bramce PR, zmienna `TEST_REPORTS` w szablonie
  `change-check.yml` albo *Settings → Integrations → Tests (JUnit XML)* w aplikacji — wtedy strona historyjki pokazuje
  kartę *Acceptance criteria ↔ tests*. Raport, którego nie da się odczytać, zatrzymuje bramkę albo analizę z powodem,
  nigdy nie znaczy „zero testów”. Szczegóły: [`docs/PDI-G4-PLAN.md`](docs/PDI-G4-PLAN.md), FAQ.
- **Kontrakt API (OpenAPI 3)** — każda operacja z pliku OpenAPI (JSON albo YAML) dołącza do kontekstu historyjek, które
  wskazuje (`x-requirements: [PAY-124]`) albo którym odpowiada treścią. Fakty kontraktu stają się twierdzeniami:
  `202 Accepted` to przetwarzanie asynchroniczne (ARCH-002, ARCH-003), nagłówek `Idempotency-Key` to idempotencja
  (ARCH-001), `maxItems` to limit elementów (CON-001). Reguła `API-001` pyta, co widzi użytkownik przy błędzie API
  (400/422, 401, 403, 429), którego stanu nie ma ani w historyjce, ani w projekcie. Źródła: `npm run analyze --
  --openapi <plik albo katalog>` albo *Settings → Integrations → API contract (OpenAPI)*. Plik, którego nie da się
  odczytać (także Swagger 2.0), zatrzymuje bramkę albo analizę z powodem. Szczegóły:
  [`docs/OPENAPI-PLAN.md`](docs/OPENAPI-PLAN.md).
- **Skan bezpieczeństwa (SARIF)** — wyniki Semgrepa (`p/owasp-top-ten`), CodeQL albo `npm audit` (przez konwerter
  `scripts/npm-audit-sarif.mjs`) w formacie SARIF 2.1.0 trafiają do cięcia, którego commity (trailer `Change: TSK-n`)
  zmieniły plik wyniku, a inne do zmiany. `SEC-001` (błąd albo ostrzeżenie o CWE z OWASP Top 10) blokuje gotowość
  elementu, `SEC-002` (inne ostrzeżenie) i `SEC-003` (uwaga) informują. Źródła: `npm run analyze -- --repo <ścieżka>
  --sarif <plik albo katalog> [--base <ref>]` i zmienna `SARIF_REPORTS` w szablonie `change-check.yml`; w GitHub
  Actions wyniki są adnotacjami na pliku i linii oraz tabelą w podsumowaniu. Raport, którego nie da się odczytać,
  oblewa bramkę. Szczegóły: [`docs/SECURITY-SCAN-PLAN.md`](docs/SECURITY-SCAN-PLAN.md).

---

## Konfiguracja

Wszystko poza sekretami ustawiasz w UI (*Settings*). Sekrety — zmienne środowiskowe serwera (patrz [`.env.example`](.env.example)).
`npm start` i `npm run dev` czytają też plik `.env` w katalogu głównym repozytorium, jeśli istnieje
(`cp .env.example .env`; plik jest w `.gitignore`); zmienna ustawiona w środowisku wygrywa z plikiem:

| Zmienna | Do czego |
|---|---|
| `JIRA_API_TOKEN` | Jira Cloud API token (+ e-mail w Settings) |
| `CONFLUENCE_API_TOKEN` | opcjonalnie; domyślnie używany `JIRA_API_TOKEN` |
| `FIGMA_TOKEN` | Figma personal access token |
| `CI_CONNECT_MODE` | `token` (domyślnie): Jira i Confluence przez `JIRA_API_TOKEN`; `oauth`: przycisk *Connect Atlassian* w Settings zamiast tokenu ([`docs/CONNECT-ATLASSIAN.md`](docs/CONNECT-ATLASSIAN.md)) |
| `ATLASSIAN_CLIENT_ID`, `ATLASSIAN_CLIENT_SECRET` | aplikacja OAuth 2.0 (3LO) z Atlassian Developer Console; potrzebne tylko w trybie `oauth` (razem z `CI_ENCRYPTION_KEY`) |
| `CI_PUBLIC_URL` | adres, pod którym otwierasz aplikację (domyślnie `http://localhost:4317`); Atlassian wraca na `<CI_PUBLIC_URL>/api/connections/atlassian/callback` |
| `ANTHROPIC_API_KEY` | dostawca *Anthropic* (domyślny model `claude-opus-5-5`) |
| AWS credential chain (`AWS_PROFILE`, `AWS_ACCESS_KEY_ID`, `AWS_BEARER_TOKEN_BEDROCK` albo rola IAM w ECS/Fargate, App Runner lub EKS) | dostawca *Amazon Bedrock* (Claude w Twoim koncie AWS); profil instancji EC2 działa, ale Settings pokaże go jako *missing* |
| `OPENAI_API_KEY`, `AZURE_OPENAI_API_KEY`, `CUSTOM_AI_API_KEY` | pozostali dostawcy (OpenAI-compatible) |
| `CI_ENCRYPTION_KEY` | szyfrowanie stanu at-rest |
| `CI_WEBHOOK_SECRET` | zabezpieczenie `/api/webhooks/{jira,confluence,figma}` (nagłówek `x-ci-webhook-secret`). W trybie kont ogólny sekret działa tylko dla przestrzeni organizacji domyślnej; inne organizacje używają sekretu swojej przestrzeni (`/api/webhooks/<źródło>?workspace=<id>`, sekret z ustawień przestrzeni) |
| `PDI_EVENTS_URL`, `PDI_SIGNING_SECRET` | połączenie z pdi (F4, [`docs/PDI-F4-PLAN.md`](docs/PDI-F4-PLAN.md)): adres odbiornika pdi (`pdi-receiver`, https albo http tylko dla localhost) i sekret podpisu wspólny z pdi (tam `PDI_CI_FOR_SDLC_SIGNING_SECRET`). Z obiema zmiennymi gotowość każdej zmiany (historyjki z etykietą `change:CHG-n`, prefiks w Settings → Jira) trafia do pdi jako `readiness.changed`; sam sekret wystarcza do przyjmowania decyzji z pdi na `/api/webhooks/pdi`. Każda decyzja o znalezisku idzie do rejestru pdi jako `decision.recorded` z pochodzeniem (`origin`, kontrakt 0.17.0): odpowiedzi ze źródeł `finding.auto_close` (A2a) i decyzje ludzi — rozstrzygnięcie, przyjęcie ryzyka, odrzucenie, potwierdzenie i wycofanie (D5, [`docs/PDI-D5-PLAN.md`](docs/PDI-D5-PLAN.md)); numer DEC z odpowiedzi pdi jest pokazywany przy decyzji. Bramka CLI wysyła je tylko z flagą `npm run analyze -- --repo <ścieżka> --send-to-pdi` (L3, [`docs/PDI-L3-PLAN.md`](docs/PDI-L3-PLAN.md)): gotowość każdej zmiany CHG-n z repozytorium, kolejka w `CI_DATA_DIR`; bez obu zmiennych kod 2 |
| `CI_PDI_URL` | kopia decyzji suity z pdi jako usługi (DA4): adres zdalnego MCP pdi (np. `https://mcp.example.com`, https; http tylko na localhost). Kopia przychodzi z `GET <adres>/api/v1/decisions/changes` z tokenem konta usługowego DI Definition (client credentials z `CI_SUITE_ISSUER`, `CI_SUITE_CLIENT_ID`, `CI_SUITE_CLIENT_SECRET`; w di-identity rola `di-decision:decisions-reader`, w pdi `di-definition` w `PDI_SERVICE_CLIENTS`). Ma pierwszeństwo przed `CI_SUITE_DECISIONS_CMD`. Odmowa pdi (401/403) widoczna w stanie kopii z powodem, nigdy z tokenem |
| `CI_SUITE_DECISIONS_CMD` | kopia decyzji suity z pdi (D9, [`docs/PDI-D9-PLAN.md`](docs/PDI-D9-PLAN.md)): polecenie `pdi-records` z rejestrem pdi, np. `uv run --directory /srv/pdi pdi-records` (uruchamiane bez powłoki, z `changes --since … --limit …`). Ustawione — kopia odświeża się przy starcie i co 15 min, a strona historyjki pokazuje „Suite decisions”: decyzje zmiany z etykiety `change:` i wyszukiwanie, z aplikacją, stanem i wiekiem kopii; bez zmiennej funkcji nie ma |
| `CI_CHANNELS_SIGNING_SECRET` | połączenie z DI Channels (krok 16 planu suity, [`docs/CHANNELS.md`](docs/CHANNELS.md)): sekret podpisu wspólny z `di-channels`. Z nim `/api/webhooks/channels` przyjmuje pytania zadane w Slacku; bez niego trasy nie ma (404) |
| `CI_SUITE_CONNECTIONS_SECRET` | stan połączeń dla konsoli suity (kontrakt di-contract 0.29.0, `connections-summary.schema.json`): sekret wspólny z konsolą, co najmniej 32 znaki (`openssl rand -hex 32`; krótszy zatrzymuje start). Z nim `GET /api/suite/connections?organization=<alias>` odpowiada na żądania podpisane `X-DI-Timestamp` (sekundy Unix, okno ±300 s) i `X-DI-Signature: v1=<hex HMAC-SHA256(sekret, "<timestamp>.<ścieżka z zapytaniem, dokładnie jak wysłana>")>` (inaczej 401; alias spoza `^[a-z0-9][a-z0-9-]{0,62}$` — 400; 60 żądań na minutę z jednego adresu). Odpowiedź: Jira, Confluence, Figma i pliki OpenAPI (tylko w trybie tokenów) ze stanem (`connected` / `expired` — odmowa odświeżenia zgody Atlassian / `error` — ostatnie pobranie się nie udało / `not_connected`), zakresem (projekty, przestrzenie, pliki, API), kto i kiedy połączył (tryb `oauth`), czasem ostatniego udanego pobrania i liczbą przestrzeni roboczych (`places`); dla organizacji innej niż `CI_SUITE_ORGANIZATION` (albo bez niej) `connections: []`. Czytane z tego, co zapisane — bez zapytań do Atlassian i Figmy; nigdy tokenu, adresu, e-maila ani treści z narzędzia, błąd to stały tekst. Bez sekretu trasy nie ma (404): połączenia należą do DI Definition, a odpowiedź jest dodatkiem w suicie (DS2) |
| `CI_SUITE_MODEL_SECRET`, `CI_SUITE_MODEL_CLIENT_SECRET`, `CI_AI_GATEWAY_KEY` | model organizacji z suity (AN14, kontrakt di-contract 0.40.0, [`docs/AI-PLATFORM.md`](docs/AI-PLATFORM.md) §4): gdy administrator organizacji ustawi w Admin Console DI Identity gateway i model, analizy przestrzeni organizacji `CI_SUITE_ORGANIZATION` idą przez ten gateway (bez limitu platformy). `CI_SUITE_MODEL_CLIENT_SECRET` to sekret klienta `di-definition-model` (`CI_SUITE_MODEL_CLIENT_ID`, bez ról, dla `auth: suite_token`; token dla każdej organizacji osobno, z `scope=model-gateway-<alias>`), `CI_AI_GATEWAY_KEY` — klucz do gatewaya (`auth: app_key`). `CI_SUITE_MODEL_SECRET` (≥ 32 znaki, inny niż `CI_SUITE_CONNECTIONS_SECRET`; po stronie DI Identity `MODEL_SECRET_DI_DEFINITION`) włącza trasy konsoli: lista modeli, sprawdzenie modelu i stan AI, podpisane `X-DI-Signature`; bez niego ich nie ma (404). Gateway tylko https i pod publicznym adresem, chyba że `CI_AI_GATEWAY_ALLOW_PRIVATE=1` |
| `CI_SUITE_CRITERIA_CLIENTS` | kryteria akceptacji historyjki dla innych aplikacji suity (krok Q4 DI Quality, `dbqm45/qa-platform` `docs/plan-quality-service.pl.md`): lista identyfikatorów klientów suity po przecinku, domyślnie `di-quality`. Gdy logowanie przez suitę jest skonfigurowane (`CI_SUITE_ISSUER`, `CI_SUITE_ORGANIZATION`), `GET /api/suite/criteria?organization=<alias>&workspace=<id>&key=<KLUCZ>` (`workspace` domyślnie `default`) odpowiada `{ organization, workspace, key, type, title, url, criteria: [{ id: "AC-n", text }] }` — tylko kryteria, bez analizy, pytań i decyzji. Organizacja inna niż domyślna podaje token organizacji o zakresie `criteria` (`Authorization: Bearer dit_…`, wystawia go jej Admin w Settings → Organization tokens albo `POST /api/tokens`); `organization` musi być aliasem organizacji tokenu, inaczej 403, a odebrany token daje 401. Organizacja domyślna może też podać token dostępu konta usługowego jednej z tych aplikacji (client credentials w di-identity): RS256 kluczem z JWKS wystawcy, `iss` = `CI_SUITE_ISSUER`, `aud` z `CI_SUITE_CLIENT_ID`, ważny `exp`, `client_id` = `azp`, `preferred_username` = `service-account-<azp>` i rola `di-definition:items-reader` (w di-identity w `serviceRoles`). Zły token — 401, osoba, agent, inna aplikacja albo brak roli — 403, organizacja inna niż `CI_SUITE_ORGANIZATION`, nieznana przestrzeń albo element — 404, usługa tożsamości nieosiągalna — 503; 120 żądań na minutę z jednego adresu. Bez ustawień suity trasy nie ma (404) |
| `CI_SUITE_ISSUER`, `CI_SUITE_CLIENT_ID`, `CI_SUITE_CLIENT_SECRET`, `CI_SUITE_ORGANIZATION` | logowanie przez suitę w trybie kont ([`docs/SUITE-LOGIN-PLAN.md`](docs/SUITE-LOGIN-PLAN.md)). `CI_SUITE_ORGANIZATION` to alias **organizacji domyślnej**: pierwszej organizacji instalacji, do której należą przestrzenie bez organizacji, połączenie z pdi i wspólne sekrety ze środowiska (`FIGMA_TOKEN`, `JIRA_API_TOKEN`, `CONFLUENCE_API_TOKEN`, klucze AI, `CI_AI_GATEWAY_KEY`, `CI_READ_TOKEN`, ogólny `CI_WEBHOOK_SECRET`). Od wersji 0.5.0 nie jest już bramką logowania: wchodzi osoba z rolą `di-definition` w dowolnej organizacji tokenu, a pierwsze logowanie osoby z rolą `admin` w organizacji, której instalacja jeszcze nie zna, zakłada ją (Owner, przestrzeń demo). Alias zapisuje się przy pierwszym starcie; z innym serwer nie startuje. Osoba w kilku organizacjach przełącza je obok menu suity ([`docs/ORGANIZATIONS-PLAN.md`](docs/ORGANIZATIONS-PLAN.md)) |
| (przełącznik aplikacji) | bez nowych zmiennych: osoba zalogowana przez suitę widzi w pasku górnym menu aplikacji suity (kontrakt di-contract 0.38.0), takie jak w DI Decision i DI Release. Lista z `GET /api/suite/apps`, którą serwer bierze z usługi tożsamości tokenem konta usługowego `CI_SUITE_CLIENT_ID` (w di-identity rola `di-identity:applications-reader`) dla `CI_SUITE_ORGANIZATION`; szczegóły w `docs/SUITE-LOGIN-PLAN.md`. Bez logowania przez suitę albo gdy usługa tożsamości nie odpowiada — brak menu |
| `CI_ADMIN_TOKEN` | token administratora; gdy ustawiony, każda zmiana przez API wymaga `Authorization: Bearer <token>` (UI zapyta o niego raz na sesję). Bez tokenu zmiany przyjmowane są tylko z tej samej maszyny (loopback). W trybie kont token czyta i zmienia treść przestrzeni tylko w organizacji domyślnej (operatora); do przestrzeni innej organizacji operator dostaje od jej Admina token organizacji `read` |
| `CI_READ_TOKEN` | token odczytu; gdy ustawiony, każdy odczyt `/api/*` (także zdarzenia na żywo) wymaga `Authorization: Bearer <token>` — tokenu odczytu albo administratora; bez tokenu zostają tylko `/api/health`, webhooki i powrót OAuth. Bez niego odczyty są otwarte. UI zapyta o niego raz na sesję; serwer MCP bierze go z `CI_SDLC_TOKEN` |
| `CI_ALLOWED_HOSTS` | dodatkowe wartości nagłówka `Host` (po przecinku, np. `ci.firma.local:4317`), gdy serwer jest dostępny pod inną nazwą niż `localhost` — ochrona przed DNS rebinding |
| `CI_ALLOWED_ORIGINS` | dodatkowe originy przeglądarki, które mogą zmieniać dane (po przecinku, np. `https://ci.firma.pl`) — ochrona przed CSRF |
| `CI_FIGMA_API_BASE` | adres atrapy API Figmy dla testów (np. `http://127.0.0.1:4010/v1`); przyjmowany tylko host lokalny (`localhost`, `127.0.0.1`, `::1`), inny adres zatrzymuje pobieranie z Figmy, zanim token opuści maszynę |
| `CI_DATA_DIR`, `PORT`, `HOST` | katalog danych (domyślnie `.ci-data/`), port (4317), host (127.0.0.1) |
| `CI_DATABASE_URL` | Postgres zamiast plików (F5, [`docs/WORKSPACES-F5-PLAN.md`](docs/WORKSPACES-F5-PLAN.md)): stan wszystkich przestrzeni w tabelach `ci_documents` i `ci_log_entries` (jsonb), rozdzielony przez row-level security po organizacji i przestrzeni; schemat tworzy się przy starcie. Rola bazy nie może być superużytkownikiem (inaczej RLS nie działa). Istniejące pliki przenosi `npm run db:import` (z `CI_DATA_DIR` i `CI_DATABASE_URL`). Bez zmiennej — pliki jak dotąd |

Tryb live: *Settings → Workspace → Mode: Live*, włącz integracje, podaj URL-e / klucze projektu / spaces / file keys, *Test connections*, *Save & re-analyze*.

Webhooki: skonfiguruj w Jira/Confluence/Figma wywołanie `POST https://<host>/api/webhooks/<source>` — każda zmiana uruchamia ponowną analizę i detekcję driftu.

---

## Architektura

```
packages/
  core/     silnik: connectors → normalizer → context graph → claims → rules / semantic AI / state analysis
            → findings & questions → decisions → readiness → snapshots & drift → impact
  server/   Fastify API, persystencja (pliki JSON, opcjonalnie szyfrowane), harmonogram, webhooki, SSE, audit, CLI
  web/      React UI (Project health, Backlog, Story/Epic detail, Decisions, Drift, Impact, Settings, Audit)
  mcp/      serwer MCP (stdio) dla Claude nad REST API, tylko odczyt
```

Szczegóły i mapowanie koncepcji produktu na kod: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

**Wygląd suity.** Interfejs ma wygląd Delivery Intelligence Suite (krok Q1 planu redesignu w pdi,
`docs/plan-redesign-suity.md` §6.5), tylko jasny: `packages/web/src/styles.css` importuje przypięte tokeny
(`packages/web/src/design/tokens.css`, kopia `dbqm45/di-contract` `design/`, nigdy edytowana tutaj;
`scripts/design-pin.json`, `node scripts/sync-design.mjs sync|check`, CI uruchamia `check`) i fonty Inter z
`design/fonts/` (bez Google Fonts, więc wystarcza `font-src 'self'`). Zmienne `:root` aplikacji tylko wskazują tokeny
i nie definiują na nowo nazw wspólnych z suitą (`--muted`, `--ok`, `--radius-*`, …); kolor zapisany wprost zostaje
tylko przy kolorach marek Jira, Confluence i Figmy. Daty są po brytyjsku (`packages/web/src/lib/dates.ts`, `en-GB`:
„10 Dec 2026, 14:05”). Pilnują tego testy LOOK-01…03 (`packages/web/test/look.test.ts`) i DATES-01.

Powłoka (Q2) to `dis-shell` suity z `design/components.css`: menu boczne z kafelkiem „DI Definition”, pod nim
„Quorum” (W8), sekcje bez zmian (DF1), na dole osoba z *Sign out*; pasek górny ze ścieżką *DI Definition / projekt /
strona*, przestrzenią roboczą, stanami projektu, czasem analizy, *Analyze now* (czarny tylko na *Project health*,
reguła jednego czarnego przycisku) i przełącznikiem aplikacji. Tytuł karty: „DI Definition — <strona>”, favikona to
znak DI Definition. Na telefonie menu składa się pod przyciskiem (pole wyboru, bez skryptu). Stan zawsze jako pigułka
z ikoną (`StatusPill` w `components/ui.tsx`, ikony z `design/icons/`), a ekran logowania ma wygląd „Soft: logowanie”
(przez suitę pierwsze, gdy dostępne). Testy: SHELL-01…04, PILL-01…04, A11Y-SNAP-01.

Ekran historyjki (Q3, plansza „DI Definition: historyjka i konflikt źródeł”): nad tytułem wiersz `klucz · typ · Epic`
(bez drugiej ścieżki pod paskiem górnym), pod tytułem pigułki gotowości, zdrowia, „N of M ready”, konfliktów i
otwartych pytań; akcje *Open in Jira*, *Ask a question* (otwiera *Findings* z kursorem w polu pytania), *AI review* i
jeden czarny przycisk zatwierdzenia. Konflikt źródeł (`CONFLICT` z co najmniej dwoma źródłami) ma własną ramkę nad
specyfikacją: źródła obok siebie z cytatem, pod nimi pytanie do rozstrzygnięcia; na liście *Findings* już go nie ma.
Sekcje to ramki suity (`Frame`, `dis-frame`), zakładki to `dis-tab` (na telefonie się zawijają), a *Readiness* ma
wiersz na wymiar z paskiem i ikoną stanu oraz listę źródeł. Testy: ITM-10, ITM-11, A11Y-SNAP-02.

CSP (Q4) nie ma już wyjątku dla stylów: `style-src 'self'` (`packages/server/src/production.ts`). Style z
`style={…}` Reacta działają, bo idą przez CSSOM, którego CSP nie obejmuje; interfejs nie pisze atrybutu `style` w HTML,
elementu `<style>` ani surowego HTML (CSP-02, `packages/web/test/csp.test.ts`). CSP-01 (`e2e/csp.spec.ts`) przechodzi
po stronach pod prawdziwym nagłówkiem i nie przechodzi przy żadnym naruszeniu.

**Claude jako interfejs (MCP).** W Claude Code albo Claude Desktop można pytać o gotowość („Czy CHG-12 jest gotowe
do implementacji i co je blokuje?”) obok serwerów MCP pdi i ShipScope: `packages/mcp` czyta REST API, tylko do odczytu.
Konfiguracja: [`packages/mcp/README.md`](packages/mcp/README.md).

## API (skrót)

| Metoda | Ścieżka | Opis |
|---|---|---|
| GET | `/api/analysis` | pełny wynik analizy projektu |
| POST | `/api/analyze` | uruchom analizę |
| GET | `/api/items/:key` · `/api/items/:key/graph` | szczegóły elementu · sąsiedztwo w grafie |
| POST | `/api/items/:key/ai-review` | semantyczna recenzja AI jednego elementu |
| POST / DELETE | `/api/items/:key/approve` | zatwierdzenie (baseline dla driftu) / wycofanie |
| GET / POST / DELETE | `/api/decisions[/:id]` | log decyzji / nowa decyzja (`effect`: `resolve`, `accept_risk`, `dismiss`, `defer` z `revisitOn`, `confirm`) / ponowne otwarcie |
| POST | `/api/items/:key/answers/:proposalId` | odpowiedź znaleziona w źródle: przyjęcie, poprawka albo odrzucenie (A2a) |
| POST | `/api/items/:key/questions` · `…/questions/:id/accept` | pytanie albo myśl członka zespołu przy elemencie · przyjęcie przez PO (Admin), od którego pytanie liczy się do gotowości (R1) |
| POST | `/api/items/:key/questions/:id/wording` | proponowane przez AI brzmienie pytania: `accept`, `edit` (z `text`) albo `reject`; decyduje autor albo Admin (R2) |
| POST | `/api/items/:key/findings/:findingId/me-too` | „to też moje pytanie” (`mine: true`) albo jego cofnięcie (`mine: false`) przy otwartym pytaniu (R4) |
| POST | `/api/items/:key/question-groups/:groupId` | grupa pytań o to samo: `merge` albo `reject` propozycji, `split` (z `findingId`) albo `undo` połączenia (R3) |
| POST | `/api/items/:key/comment-findings/:id` | pozycja z komentarzy historyjki (AN12): `accept`, `strike` albo `undo`; tylko osoba (rola Member i wyżej), token maszynowy — 403, już tak rozstrzygnięta — 409 |
| POST | `/api/decisions/:id/reopen` | ponowne otwarcie ustalenia zamkniętego odpowiedzią ze źródła |
| GET | `/api/decisions/acceptance` | odsetek propozycji przyjętych bez zmian (ostatnie 30, progi pdi) |
| GET | `/api/impact?q=` | analiza wpływu |
| GET | `/api/drift` · `/api/history` · `/api/audit` · `/api/rules` | drift log · trend · audyt · reguły |
| GET / PUT | `/api/settings` | ustawienia |
| POST | `/api/webhooks/:source` | powiadomienie o zmianie (jira / confluence / figma) |
| POST | `/api/webhooks/pdi` | `gate.decided` z pdi (podpis `X-PDI-Signature`); „Approve for implementation” zatwierdza historyjki zmiany bez blokujących ustaleń, z numerem decyzji pdi. Opcjonalne `organization` (alias suity, kontrakt 0.44.0) kieruje decyzję do tej organizacji, bez niego do domyślnej; alias, którego instalacja nie obsługuje, dostaje 403 bez zapisu |
| GET | `/api/suite/connections?organization=` | stan połączeń z narzędziami dla konsoli suity (podpis `X-DI-Signature`, tylko z `CI_SUITE_CONNECTIONS_SECRET`, kontrakt di-contract 0.29.0) |
| GET · POST · GET | `/api/suite/model-connection/models` · `/check` · `/status` `?organization=` | lista modeli gatewaya organizacji, sprawdzenie modelu i stan AI DI Definition dla konsoli suity (podpis `X-DI-Signature` nad metodą, ścieżką i treścią, tylko z `CI_SUITE_MODEL_SECRET`, kontrakt di-contract 0.40.0) |
| GET | `/api/suite/criteria?organization=&workspace=&key=` | kryteria akceptacji historyjki (AC-1…AC-n) dla DI Quality (token organizacji o zakresie `criteria` albo, tylko dla organizacji domyślnej, token konta usługowego suity z rolą `di-definition:items-reader`; tylko z ustawieniami suity) |
| GET | `/api/suite/stories/<KLUCZ>?organization=&workspace=` | historyjka dla fabryki agentów (AN12 krok 5): kryteria jako scenariusze kontraktu 0.46.0 (`$defs/scenario`) i tylko ustalenia z komentarzy przyjęte przez człowieka (`$defs/finding`), bez propozycji i skreślonych; czyta ją `tf intake` tokenem osoby z `tf login` (klient `di-agent-factory-cli`, publiczność `di-definition` bez ról). Organizacja tylko z tokenu: `organization` musi być w jego roszczeniu `organization` (bez parametru — jedyna organizacja tokenu), inaczej 403; konto usługowe, agent albo token innego klienta — 403, zły token — 401, nieznana przestrzeń albo element — 404, usługa tożsamości nieosiągalna — 503; 120 żądań na minutę z jednego adresu. Bez ustawień suity trasy nie ma (404) |
| GET/POST/DELETE | `/api/tokens`, `/api/tokens/:id` | tokeny organizacji dla maszyn (Admin, tryb kont): `read` czyta przestrzenie organizacji (GET), `criteria` — kryteria dla DI Quality; sekret widać raz, w magazynie tylko skrót SHA-256, użycie w audycie przestrzeni |
| POST | `/api/session/organization` | przeniesienie sesji do innej organizacji osoby (`{ organization: <id> }`, tryb kont); organizacja spoza listy z `GET /api/auth/me` (`organizations`) — 403. Zmiana z nagłówkiem `x-ci-organization` innym niż organizacja sesji — 409 |
| GET | `/api/pdi` | połączenie z pdi organizacji (każda z aliasem suity ma własne): konfiguracja (bez sekretu), ostatnio wysłana gotowość zmian, prośby o zatwierdzenie, kolejka zdarzeń |
| GET | `/api/changes` | zmiany pdi (historyjki z etykietą `change:CHG-n`): gotowość, historyjki, ostatnia prośba o zatwierdzenie |
| POST | `/api/changes/:change/request-approval` | prośba do pdi o decyzję „Approve for implementation” dla zmiany niegotowej (`gate.requested` z blokadami jako pytaniami) |
| GET | `/api/events` | Server-Sent Events (`analysis`, `status`) |
| GET | `/api/openapi.json` | kontrakt API (OpenAPI 3) |
| GET / POST | `/api/workspaces` | przestrzenie robocze: lista / nowa (`{ id, name }`, F5) |
| PATCH / DELETE | `/api/workspaces/:ws` | zmiana nazwy (`{ name }`) / usunięcie (`{ confirm: <id> }`; dane przenoszone do `workspaces-deleted/`, przestrzeni `default` nie da się usunąć) |
| * | `/api/w/:ws/…` | te same trasy przestrzeni (analiza, elementy, decyzje, ustawienia, połączenia, dryf, audyt, demo, webhooki źródeł, SSE) dla przestrzeni `:ws`; bez prefiksu — przestrzeń `default` |

Zasady kontraktu:

- **Błędy** zwracane są jako `application/problem+json` (RFC 9457): `{type, title, status, detail, instance}`; błędy walidacji to `422` z listą `errors: [{field, message}]`. Odpowiedzi `5xx` nie ujawniają szczegółów — przyczyna jest w logu serwera.
- **Walidacja**: ciała żądań mają schematy JSON i odrzucają nieznane pola.
- **Ustawienia**: `GET /api/settings` zwraca `ETag`; `PUT` wymaga nagłówka `If-Match` (`428` bez niego, `412` gdy ktoś zmienił ustawienia w międzyczasie).
- **Przestrzenie robocze** (F5, [`docs/WORKSPACES-F5-PLAN.md`](docs/WORKSPACES-F5-PLAN.md)): każda ma własne ustawienia, źródła, analizę, decyzje, zatwierdzenia, dryf i audyt (`CI_DATA_DIR/workspaces/<id>/`); `default` to dotychczasowy katalog danych. Wspólne są pdi (`/api/pdi`, `/api/changes`, `/api/webhooks/pdi`: zmiana `CHG-n` obejmuje historyjki ze wszystkich przestrzeni), `/api/rules` i `/api/health`. Narzędzia serwera MCP przyjmują opcjonalny `workspace` (bez niego — `default`), a `list_workspaces` je wymienia.
- **Kto działa**: nagłówek `X-CI-Actor` (nazwa wyświetlana, URL-encoded) trafia do audytu razem ze sposobem autoryzacji (`via`: `admin_token`, `loopback` albo `pdi_signature` dla zatwierdzeń z pdi).

## Wersjonowanie i wydania

Wersje według [SemVer](https://semver.org/lang/pl/) (teraz faza `0.y.z`), historia zmian w [`CHANGELOG.md`](CHANGELOG.md).
Commity i tytuły PR w formacie [Conventional Commits](https://www.conventionalcommits.org/pl/v1.0.0/)
(`feat(web): …`, `fix(server): …`). Wersję podbija CI automatycznie po każdym merge'u do `main` (commit `chore(release): X.Y.Z`, tag `vX.Y.Z` i GitHub Release).
Szczegóły: [`docs/RELEASING.md`](docs/RELEASING.md).

## Roadmap

MVP celowo obejmuje tylko **Level 1 — Definition Intelligence** (Jira + Confluence + Figma). Kolejne poziomy (Product Context Intelligence z OpenAPI, GitHub i Product Analytics oraz Organizational Intelligence ze Slack/Teams, incydentami, supportem i testami), kolejność integracji i przykłady findings opisuje [`docs/ROADMAP.md`](docs/ROADMAP.md).

### Co dalej (stan 27.10.2026)

Lista kontrolna tych kroków jest na górze [`TODO.md`](TODO.md).

1. **Do zrobienia ręcznie:** odświeżyć wzorzec wizualny `e2e/__screenshots__/settings.png` — w *Integrations* doszły
   bloki *Tests (JUnit XML)* i *API contract (OpenAPI)*, więc nocny test wizualny strony *Settings* jest czerwony do
   czasu nowego wzorca.
   *Actions → Regression (nightly) → Run workflow* z `update_snapshots`, obejrzeć artefakt `visual-baselines`
   i scommitować (procedura: [`docs/TESTING-REGRESSION.md`](docs/TESTING-REGRESSION.md)).
2. **Następne luki ekosystemu SDLC** (mapa ekosystemu, luki G1–G8), od najmniejszej zależności:
   - **G3 — kalibracja prognozy automatu:** od decyzji D-E1 (pdi, 25.10) prognozę „kiedy to będzie” liczy automat,
     a sprintdeck służy do konsensusu co do ryzyka i zrozumienia. Kroki 1–2 są zrobione: czas przepływu od
     pierwszego commita do pierwszego wydania na PROD w API usług ShipScope (dbqm45/evdt-service-shipscope#119)
     i prognoza w pdi (liczba cięć × mediana dni na cięcie, z przedziałem i wątpliwościami, porównywana z wynikiem;
     dbqm45/pdi#37). Zostaje pokazanie prognozy w pokoju sprintdecka, po jego MVP (konta, import z Jiry).
   - **G5 — dane o użyciu:** konektor analityki produktu (Amplitude, Mixpanel, GA, Segment) jako źródło metryki
     sukcesu MVP dla oceny skutku w pdi. Wymaga wyboru narzędzia.
   - **G8 — incydenty:** incydent (PagerDuty, Opsgenie, …) jako nowe zgłoszenie PRB w pdi. Wymaga wyboru narzędzia.
   - Przekrojowe **G6** (jedno wejście dla ludzi), **G7** (miary przepływu) oraz platformowe **P1** (wspólna
     platforma) i **P2** (Jira czy repo) to decyzje architektoniczne, nie pojedyncze PR-y.
3. **W tym repo:** OpenAPI jako źródło (Faza 2 w [`docs/ROADMAP.md`](docs/ROADMAP.md)). Wiele przestrzeni roboczych
   (F5 planu jednego flow, [`docs/WORKSPACES-F5-PLAN.md`](docs/WORKSPACES-F5-PLAN.md)) działa na plikach i w Postgresie
   z `CI_DATABASE_URL` (#89); dalej konta i role (krok 3 w [`docs/SAAS.md`](docs/SAAS.md)). Pełna lista tego, co zostało
   w całym ekosystemie: pdi `docs/plan-jeden-flow-sdlc.md`, §8, „Co zostało”.

Docelowy model dystrybucji to **SaaS z abonamentem**: OAuth zamiast tokenów, AI wliczone w usługę, szyfrowanie per organizacja, billing. Wiele organizacji na jednej instalacji już działa ([`docs/plan-wielodostepnosc.md`](docs/plan-wielodostepnosc.md)). Obecny tryb self-hosted (tokeny w zmiennych środowiskowych) zostaje do testów i instalacji u klienta. Szczegóły: [`docs/SAAS.md`](docs/SAAS.md).
