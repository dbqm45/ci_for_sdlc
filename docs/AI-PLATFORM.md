# AI platformy z limitem na przestrzeń (T4)

Stan: 2026-11-09. Decyzja właściciela: w becie **AI zapewnia i opłaca platforma** — Claude przez **Amazon Bedrock w
UE** — z limitem **$50 na przestrzeń i miesiąc**, zmienianym w trakcie bety. Własny klucz zespołu (BYOK) jest poza
betą (`BETA-PLAN.md` §3). Kod obsługuje dalej każdego dostawcę z `ai/providers.ts` (Anthropic, Bedrock, OpenAI, Azure
OpenAI, własny endpoint), więc zmiana dostawcy to zmiana zmiennych, nie kodu.

## 1. Jak to działa

- **Dostawca i model ustawia platforma** (`CI_AI_PROVIDER`, `CI_AI_MODEL`, `CI_AI_REGION`, opcjonalnie
  `CI_AI_EFFORT`, `CI_AI_BASE_URL`, `CI_AI_API_VERSION`). Każda przestrzeń używa tego samego; jej własny wybór
  dostawcy, modelu, regionu i adresu jest pomijany. Zespół wybiera tylko, **kiedy** AI pracuje (na żądanie albo przy
  każdej analizie). Powód: przy kluczu platformy przestrzeń mogłaby inaczej wskazać własny adres (dostawca *custom*)
  i wysłać tam klucz platformy, albo wybrać najdroższy model.
- **Limit** (`CI_AI_MONTHLY_LIMIT_USD`, domyślnie 50): wydatek liczony na przestrzeń i miesiąc kalendarzowy (UTC),
  zapisany w `_platform` (`ai-budget.json`), więc zespół go nie wyzeruje. Po osiągnięciu limitu kolejne wywołania
  modelu są wstrzymane do końca miesiąca: analiza działa dalej bez AI, a wyniki AI zapisane w pamięci podręcznej
  (niezmienione historyjki) zostają. W wyniku analizy pojawia się jedna informacja „AI paused…”, a w Ustawieniach
  zespołu linia z wydatkiem i limitem.
- **Zmiana w trakcie bety:** operator na `#/operator` → *AI limits*: nowa kwota, *No limit* albo *Default*. Działa od
  następnego wywołania, bez wdrożenia; zmiana trafia do audytu przestrzeni. Przez API:
  `PUT /api/ai-budget/<przestrzeń>` z `{"limitUsd": 80}` (albo `null`, albo `"default"`), z tokenem administratora.
- **Koszt wywołania:** tokeny z odpowiedzi modelu × stawka. Dla Claude na API Anthropic i na Bedrocku domyślne stawki
  są w `packages/core/src/ai/usage.ts` (Bedrock liczony po cenniku Anthropic — **szacunek**; sprawdź cennik Bedrocka dla
  regionu i profilu, a jeśli jest inny, ustaw `CI_AI_PRICES`). Wywołanie bez znanej stawki jest liczone osobno
  („unpriced”) i **nie** zmniejsza limitu — panel operatora to pokazuje.
- **Przekroczenie:** do 3 wywołań, które już trwają (analiza wysyła 3 naraz), może skończyć się po przekroczeniu
  limitu, więc wydatek może przekroczyć limit o koszt kilku przeglądów.
- **Bez `CI_AI_PROVIDER`** (instalacja jednej organizacji, lokalnie) wszystko działa jak dotąd: przestrzeń wybiera
  AI w Ustawieniach, bez limitu.

`CI_AI_PRICES` (opcjonalnie), USD za milion tokenów:

```json
{"bedrock/eu.anthropic.claude-sonnet-5-5-v1:0": {"input": 2.2, "output": 11, "cacheRead": 0.22, "cacheWrite": 2.75}}
```

## 2. Konfiguracja (raz, właściciel)

Krok po kroku w [`DEPLOYMENT.md`](DEPLOYMENT.md): konto AWS, dostęp do modelu w Bedrocku (eu-central-1), profil UE,
użytkownik IAM tylko z `bedrock:InvokeModel`, klucze i budżet AWS (krok 3); zmienne w Render (krok 6); sprawdzenie
(krok 9); AWS Bedrock w DPA (krok 12).

## 3. Ile to kosztuje

Przegląd jednej historyjki to rząd kilku–kilkunastu tysięcy tokenów wejścia i 1–2 tysięcy wyjścia: przy stawkach
Claude Sonnet z `usage.ts` ($2 / $10 za milion) to ok. $0,02–0,05. Limit $50 to więc ok. tysiąca przeglądów
miesięcznie; tryb „na żądanie” (domyślny) wysyła do modelu tylko historyjki, o które ktoś poprosił, a niezmienione
historyjki biorą wynik z pamięci podręcznej. Rzeczywisty koszt na przestrzeń widać w panelu operatora (*AI limits*,
*Usage*).

## 4. Model organizacji z suity (AN14, kontrakt di-contract 0.40.0)

Decyzja DS5: model dla aplikacji suity wskazuje **organizacja** — swój gateway albo API dostawcy; suita nie buduje
bramy i nie trzyma klucza (DS2). Administrator organizacji ustawia połączenie w Admin Console DI Identity (strona
*AI model*): adres bez `/v1`, sposób uwierzytelnienia, a z odczytanej listy model domyślny i opcjonalnie szybki.

- **Odczyt.** DI Definition czyta połączenie swoim tokenem konta usługowego (`CI_SUITE_CLIENT_ID`, rola
  `di-identity:model-connection-reader`): `GET <origin CI_SUITE_ISSUER>/api/suite/model-connection?organization=<CI_SUITE_ORGANIZATION>`,
  trzyma je 5 minut (`packages/server/src/suite-model.ts`). 404 = organizacja nic nie ustawiła: zostaje to, co wyżej
  (AI platformy albo ustawienia przestrzeni). Nieudany odczyt zostawia ostatnio znane połączenie; gdy nigdy się nie
  udał, analiza idzie **bez AI** z informacją „AI review skipped…” — nic nie trafia do modelu, dopóki nie wiadomo,
  który jest właściwy.
- **Wywołanie.** Z połączeniem DI Definition sama woła gateway: protokół `anthropic` przez SDK Claude z adresem
  gatewaya (bez zapasowego modelu po stronie API Claude, bez `ANTHROPIC_API_KEY` serwera), protokół `openai` przez
  `POST <adres>/v1/chat/completions`. Uwierzytelnienie: `auth: suite_token` — token klienta modelu
  `di-definition-model` (`CI_SUITE_MODEL_CLIENT_ID`, `CI_SUITE_MODEL_CLIENT_SECRET`: client_credentials, **bez żadnej
  roli** w suicie; każda organizacja prosi o własny token z `scope=model-gateway-<alias>` swojej organizacji, więc jego
  odbiorca to `di-model-gateway:<alias>` (plus wspólny `di-model-gateway` do kroku 8f planu DI Identity); tokeny są
  trzymane w pamięci osobno dla każdej organizacji, a odpowiedź `invalid_scope` (organizacja bez zakresu) oznacza brak
  tokenu i żadnego wywołania jej gatewaya; gateway sprawdza token kluczami JWKS suity i `azp`), nigdy token konta
  usługowego DI Definition, który ma role w innych usługach; `auth: app_key` — klucz `CI_AI_GATEWAY_KEY` (jako
  `Authorization: Bearer` i `x-api-key`), nigdy klucz dostawcy z ustawień.
- **Bezpieczny fetch** (`packages/server/src/gateway-fetch.ts`): adres jest sprawdzany przy każdym żądaniu, po DNS —
  tylko https; każdy adres z DNS musi być publiczny (także IPv4 w IPv6), chyba że `CI_AI_GATEWAY_ALLOW_PRIVATE=1`
  (wtedy też http do `localhost`); połączenie idzie na sprawdzony adres (bez drugiego zapytania DNS); przekierowanie
  nie jest śledzone; limity czasu i rozmiaru odpowiedzi (lista 10 s / 2 MB, sprawdzenie 55 s / 256 KB, analiza
  10 min / 4 MB, także po rozpakowaniu).
- **Bez limitu platformy.** Wywołania przez gateway organizacji nie liczą się do `CI_AI_MONTHLY_LIMIT_USD`: płaci
  organizacja. Przestrzeń z „Run semantic review: never” dalej nie wysyła nic, także do modelu organizacji. Model
  organizacji dotyczy tylko przestrzeni organizacji suity tej instalacji (pierwszej organizacji w trybie kont).
- **AI wyłączone z powodem.** Gdy brakuje poświadczenia (`no_key`) albo modelu domyślnego nie ma już na liście
  gatewaya (`model_not_listed`), analiza idzie bez AI, a wynik mówi dlaczego.
- **Trasy konsoli** (tylko z `CI_SUITE_MODEL_SECRET`, inaczej 404): `GET /api/suite/model-connection/models`,
  `POST /api/suite/model-connection/check` (treść `{ "model", "by": { "name", "id" } }`) i
  `GET /api/suite/model-connection/status`, każda z `?organization=<alias>`, podpisane przez konsolę
  `X-DI-Timestamp` i `X-DI-Signature: v1=<hex HMAC-SHA256(sekret, "<timestamp>.<METODA>.<ścieżka z zapytaniem>.<treść>")>`
  (okno 5 minut, inaczej 401; 30 żądań na minutę z adresu; organizacja inna niż `CI_SUITE_ORGANIZATION` — 404).
  Odpowiedzi to `$defs.listing`, `$defs.check` i `$defs.status` kontraktu; nic nie jest zapisywane, a przyczyny błędów
  to stałe wartości `reason`, nigdy tekst gatewaya. Sekret po stronie DI Identity to `MODEL_SECRET_DI_DEFINITION`.

Zmienne (wszystkie opcjonalne): `CI_SUITE_MODEL_SECRET` (≥ 32 znaki, inny niż `CI_SUITE_CONNECTIONS_SECRET`),
`CI_SUITE_MODEL_CLIENT_ID` (domyślnie `<CI_SUITE_CLIENT_ID>-model`), `CI_SUITE_MODEL_CLIENT_SECRET`,
`CI_AI_GATEWAY_KEY`, `CI_AI_GATEWAY_ALLOW_PRIVATE` (`1`/`0`). Testy: `packages/server/test/suite-model.test.ts`
(fałszywy gateway i fałszywa usługa tożsamości, odpowiedzi sprawdzane ze schematem 0.40.0).
