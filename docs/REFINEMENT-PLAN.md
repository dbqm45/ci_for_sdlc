# Refinement ciągły — pytania od ludzi i wynik per historyjka (plan)

Stan: 2026-11-21, plan do decyzji; nic z niego nie jest zbudowane. Źródło: koncepcja „Refinement Intelligence”
właściciela (dwa dokumenty z 2026-11-21: *Business concept* i *Implementation plan*, wersje 1.0) oraz rozmowa o jej
miejscu w Delivery Intelligence Suite (dbqm45/pdi `docs/plan-program-ai-wg-aplikacji.md`). Wniosek z tej rozmowy:
koncepcja nie jest osobnym produktem, tylko brakującą częścią tej aplikacji (pytania od ludzi i wynik refinementu)
oraz widoku „Discuss with team” planowanego w DI Team (dbqm45/pdi `TODO.md`).

Cel: refinement nie zaczyna się na spotkaniu. Zespół zgłasza pytania wtedy, gdy się pojawiają, aplikacja łączy je
z tym, co sama wykryła, a spotkanie rozstrzyga tylko to, co zostało. Po spotkaniu każda historyjka ma zapisany wynik.

## Stan dziś

- Pytania istnieją, ale **wszystkie pochodzą z reguł, AI albo driftu** (`Finding.origin: 'rule' | 'ai' | 'drift'`,
  `Finding.question`, `packages/core/src/model.ts`). Człowiek może na pytanie odpowiedzieć, nie może go zadać.
- Odpowiedź zamyka ustalenie, trafia do logu decyzji i staje się źródłem claims; „accept risk” ma termin przeglądu.
- Odpowiedź znaleziona w źródle jest proponowana z dosłownym cytatem (A2a, `docs/AUTO-CLOSE-A2A-PLAN.md`).
- Gotowość historyjki: `ready` / `needs_attention` / `not_ready` z listą braków.
- Recenzent AI cytuje źródła, dane osobowe są redagowane przed wysyłką, audyt zapisuje, co poszło do modelu.
- Jira jest tylko czytana; plan bramki Forge (`docs/JIRA-GATE-PLAN.md`) sam wymienia „wyniku nie widać w Jirze”.
- Slack i Teams są w `docs/ROADMAP.md` jako źródło wiedzy w fazie 2–3; integracji nie ma.

## Co z koncepcji tu wchodzi, a co nie

| Faza koncepcji | Tutaj | Gdzie indziej |
|---|---|---|
| Understand (analiza historyjki, luki) | już jest | — |
| Collect (pytania zespołu przed spotkaniem) | **kroki R1–R4**, w tym zgłoszenie z komunikatora (R1c) | sama aplikacja Slack/Teams: usługa wspólna suity (pdi, plan programu §3.7) |
| Refine (spotkanie) | **R5**: zestaw historyjek ułożony pod rozmowę | sesja na żywo z głosowaniem: sprintdeck (pokój już jest); licznik czasu, parking lot i agenda zespołu: DI Team |
| Commit (wynik, zapis zwrotny) | **R6**, potem R7 | rejestr decyzji bramek: pdi, jak dziś |

Poza zakresem tej aplikacji: planowanie i prowadzenie spotkań, transkrypcja i nagrywanie, Miro, głosowanie zespołu.

**Sprintdeck** (sprawdzone w dbqm45/sprintdeck, `docs/PLAN.md` i `src/lib/deck.ts`, stan `main` z 2026-10-27): to
planning poker z silnikiem rozbieżności (Consensus Engine). Od decyzji D-E1 (pdi, 2026-10-25) jego rola to konsensus
co do zrozumienia i ryzyka — talia „Risk” jest zbudowana — a talia Fibonacciego zostaje pełnoprawnym trybem estymacji;
która jest domyślna, mają rozstrzygnąć wywiady. Ma już to, czego potrzebuje część spotkania: pokój z listą zadań,
rundy z ukrytymi głosami, odkrycie z pytaniami silnika, zatwierdzenie z notatką i podsumowanie z eksportem. Nie ma
kont, importu z Jiry, licznika czasu ani czatu (świadomie poza jego MVP). Jego plan po MVP przewiduje sesję
wyzwalaną przez tę aplikację (otwarte pytania, nowa domena, historyjka po podziale) — R5 jest stroną tej umowy.

## Co z koncepcji nie ma dziś miejsca w żadnym planie

Żeby nic z dokumentów nie zginęło. Wszystko poniżej dotyczy samego spotkania, nie tej aplikacji; decyzja, gdzie to
zbudować, jest w planie programu (pdi, §3.8 i D-P11; rekomendacja: sprintdeck jako „pokój refinementu”).

- Sesja refinementu jako obiekt: data, uczestnicy, prowadzący, zaproszenie w kalendarzu albo w Teams, lista spotkań.
- Agenda spotkania z czasem na punkt, listą „omówione” i polem notatek. R5 daje tylko kolejność tematów.
- Prowadzenie na żywo: parking lot, podpowiedzi AI dla prowadzącego.
- Action points jako śledzone zadania (status, termin, link do zewnętrznego zadania). R6 ma tylko listę spraw
  nierozstrzygniętych z właścicielem.
- Publikacja wyniku do Confluence (dziś Confluence jest tylko czytane).
- Rola prowadzącego w uprawnieniach.

Świadomie pominięte: transkrypcja i nagrywanie, Miro, automatyczna estymacja, analityka między zespołami.

## Zasady (z koncepcji, zgodne z dzisiejszymi)

- Sugestia AI jest zawsze oznaczona i nigdy nie jest faktem; decyzję, gotowość, właściciela i zapis zatwierdza człowiek.
- Oryginał pytania zostaje na zawsze; połączenie pytań da się obejrzeć, rozdzielić i cofnąć.
- AI nie wymyśla właścicieli ani terminów: brak wartości to „TBD”.
- Miary tylko na poziomie zespołu i procesu, bez ocen osób.
- Zgłoszenie pytania ma kosztować kilka sekund; pełny ekran jest dla PO i prowadzącego.

## Kroki

Każdy krok osobnym PR, z testami przed kodem, jak dotychczas.

### Pierwsza część — sprawdza hipotezę „ludzie zgłaszają pytania przed spotkaniem”

- [x] **R1 — pytanie od człowieka przy elemencie.** Pole „dodaj pytanie albo myśl” na stronie historyjki (tekst,
  opcjonalny link; zrzut ekranu — później). Model: ustalenie `HUMAN-001` z `origin: 'human'`, autorem z konta
  (albo nazwą podaną w trybie bez kont), oryginalnym tekstem i pytaniem; zamykane tak samo jak pozostałe (decyzja,
  akceptacja ryzyka, nie dotyczy). Rozstrzygnięte 2026-11-22 (właściciel): pytanie obniża gotowość **dopiero po
  przyjęciu przez PO** (do tego czasu tylko zapis, akcja `record`); autora widzi **cały zespół**. Przyjęcie: rola
  Admin jako zastępstwo PO, dopóki aplikacja nie ma osobnej roli PO. Wymiar „requirements”, kategoria
  „ambiguity”, waga „warning”. Pytania w `questions.json` (szyfrowane jak reszta magazynu), każde w dzienniku audytu.
- [ ] **R1c — zgłoszenie z komunikatora, w najmniejszej postaci.** *(2026-11-22: platforma — Slack, decyzja D-P9; strona DI Definition gotowa: `POST /api/webhooks/channels`, [`CHANNELS.md`](CHANNELS.md). 2026-11-30: aplikacja w `di-channels` też gotowa — `/di-question` w Slacku → DI Channels → DI Definition dodało pytanie do historyjki w próbie generalnej `dbqm45/di-deploy`, z żądaniem podpisanym jak Slack; zostaje próba z prawdziwą aplikacją Slack na serwerze.)* Jedna akcja „dodaj pytanie” w Slacku albo
  Teams (platforma zespołów pilotażu), która zapisuje pytanie przy właściwej historyjce i odsyła link. Bez
  przypomnień, głosowania i odpowiedzi w wątku — te zostają w R8. Powód kolejności (korekta z 2026-11-21): test
  samym formularzem w aplikacji nie rozstrzyga hipotezy; gdyby ludzie nie zgłaszali pytań, nie byłoby wiadomo, czy
  nie chcą, czy formularz był za daleko od miejsca, w którym pracują. Po stronie suity to pierwszy krok wspólnej
  aplikacji kanałów (pdi, plan programu §3.7, CH1), nie własny bot tej aplikacji; do czasu jej powstania wystarczy
  prosty odbiornik (akcja komunikatora → podpisane wywołanie API tej aplikacji).
- [x] **R2 — przeredagowanie przez AI.** Z surowej myśli jasne pytanie refinementowe; autor przyjmuje, poprawia albo
  odrzuca. Idzie przez istniejącą warstwę AI (redakcja, limit znaków, audyt źródeł); działa też bez AI — wtedy pytanie
  zostaje w brzmieniu autora. Ewaluacja: zachowanie sensu, brak dopisanych założeń (zestaw z `docs/AI-QUALITY-PLAN.md`).
  *(Zrobione 2026-12-07: propozycja powstaje w tle po zapisaniu pytania, ze strony i ze Slacka, i czeka na stronie
  historyjki; `POST /api/items/:key/questions/:id/wording` — `accept`, `edit`, `reject`, decyduje autor albo Admin.
  Oryginał zostaje w `text`, brzmienie zespołu w `wording`. Propozycja nie jest pokazywana, gdy dopisuje liczbę, klucz
  zgłoszenia, link albo adres spoza tekstu autora albo nic nie zmienia; wywołanie liczy się do miesięcznego limitu AI
  i trafia do audytu. Zestaw ewaluacyjny: `packages/core/evals/rephrase.cases.json`, `npm run eval:rephrase`; płatny
  przebieg czeka na klucz, jak ewaluacja recenzenta.)*
- [x] **R3 — łączenie podobnych pytań.** Grupa pytań ludzi oraz pytań silnika o to samo, z uzasadnieniem, listą
  oryginałów i autorów, rozdzieleniem i cofnięciem. Pytanie, na które odpowiada już źródło albo wcześniejsza decyzja,
  dostaje propozycję z cytatem tym samym mechanizmem co A2a. Ewaluacja: trafność połączeń, fałszywe połączenia.
  *(Zrobione 2026-12-07: porównanie jest deterministyczne — wspólne słowa treści po obcięciu do rdzenia, próg
  podobieństwa 0,4 i co najmniej dwa wspólne słowa, a pytania „kto” i „kiedy” o to samo nie są tym samym — więc
  uzasadnieniem propozycji jest lista wspólnych słów. Proponowane są tylko grupy z co najmniej jednym pytaniem
  człowieka; łączy człowiek (`POST /api/items/:key/question-groups/:groupId` — `merge`, `reject`, `split`, `undo`,
  każde w audycie). Pytaniem wiodącym jest ustalenie silnika, jeśli jest w grupie, więc połączenie nigdy nie chowa
  ustalenia liczącego się do gotowości; decyzja w nim zamyka całą grupę. Odrzucony, cofnięty albo odłączony zestaw
  nie wraca jako propozycja. Pytanie człowieka, na które odpowiada wcześniejsza decyzja w pytaniu o to samo, dostaje
  ją jako propozycję A2a z cytatem. Zestaw ewaluacyjny `packages/core/evals/question-groups.cases.json`: 20 par
  (PL/EN), wszystkie 10 „tych samych” znalezione, 1 z 10 „różnych” połączona fałszywie — „sesja wygasa” i „limit
  czasu sesji” — zostawione jako zmierzona granica metody. Poza zakresem: łączenie i odpowiedzi przez AI dla pytań
  ludzi — dodanie ich do wejścia recenzenta zmieniłoby klucz pamięci podręcznej AI i w trybie `on_demand` gubiło
  zapamiętane ustalenia AI.)*
- [x] **R4 — stany i ważność.** Dochodzi „odłożone” z terminem powrotu (obok decyzji, akceptacji ryzyka i „nie
  dotyczy”) oraz „to też moje pytanie” jako licznik osób, nie ranking.
  *(Zrobione 2026-12-07: odłożenie to decyzja `effect: defer` z datą `revisitOn` (RRRR-MM-DD, późniejsza niż dzień
  decyzji); do tej daty pytanie ma stan `deferred` i nie liczy się do gotowości, od tej daty jest znów otwarte, liczy
  się i nosi znacznik „wróciło z odłożenia”; odpowiedź na nie nie wymaga wtedy powodu zmiany. Do pdi idzie jako
  `finding.defer` (`kind: triage`), bez zmiany kontraktu. Odłożenie nigdy nie jest proponowane jako odpowiedź (A2a)
  i nie da się go zapisać w `decisions.md` w repo, bo potrzebuje daty z formularza. „To też moje pytanie”:
  `POST /api/items/:key/findings/:findingId/me-too` z `mine: true|false`, jedno na osobę, w audycie; pytający nie
  może, a w połączonej grupie (R3) pytanie wiodące zbiera autorów i osoby ze wszystkich pytań grupy. Strona pokazuje
  liczbę i nazwiska; nic nie jest po niej sortowane.)*

### Druga część — po potwierdzeniu hipotezy

- [ ] **R5 — widok refinementu.** Zapisany zestaw historyjek (np. z filtra Jiry albo sprintu) ułożony według tego, co
  wymaga rozmowy: otwarte pytania ludzi i silnika, ustalenia blokujące, liczba osób przy pytaniu. PO może zmienić
  kolejność. Ten sam zestaw przez API: jako lista zadań pokoju sprintdecka (po jego MVP: konta, import) i jako źródło
  agendy dla DI Team; tu bez licznika czasu i bez trybu spotkania.
- [ ] **R6 — wynik per historyjka.** Po rozstrzygnięciu pytań: decyzje (już zapisywane), szkic zaktualizowanych
  kryteriów akceptacji złożony z tych decyzji i sprawdzony regułami AC, lista spraw nierozstrzygniętych z właścicielem
  albo „TBD”, przeliczona gotowość. Wynik zatwierdza PO; do tego „kopiuj jako komentarz” (Markdown).

### Później — każde wymaga osobnej decyzji właściciela

- [ ] **R7 — zapis zwrotny do Jiry.** Zatwierdzony wynik jako komentarz, w drugim kroku propozycja zmiany kryteriów.
  To nowa klasa uprawnień (dziś tylko odczyt), więc razem z bramką Forge albo po niej; każdy zapis w audycie.
- [ ] **R8 — pełny kanał w komunikatorze.** Ponad R1c: zbiorcze przypomnienie przed refinementem z limitem
  częstotliwości, „to też moje pytanie” i podgląd połączonego pytania w rozmowie. Przez wspólną aplikację kanałów
  suity (pdi, plan programu §3.7), nie własną integrację. Slack/Teams jako *źródło wiedzy* (`docs/ROADMAP.md`,
  faza 2–3) to osobna sprawa: wymaga czytania kanałów, czyli innych zgód.
- [ ] **R9 — miary zespołu.** Odsetek historyjek z wkładem ludzi przed spotkaniem, odsetek grup pytań przyjętych bez
  poprawek (wzorem `/api/decisions/acceptance`), odsetek pytań rozstrzygniętych przed spotkaniem.

## Jak sprawdzić, czy warto iść dalej

Po R1–R4 razem z R1c, na 2–3 cyklach refinementu jednego albo dwóch zespołów (naturalnie: zespoły zamkniętej bety,
`docs/BETA-PLAN.md`). Progi z koncepcji są propozycją do skorygowania po pomiarze stanu wyjściowego:

- co najmniej 60% historyjek ma wkład człowieka przed spotkaniem;
- co najmniej 80% grup pytań przyjętych bez istotnej poprawki;
- prowadzący i PO oceniają, że spotkanie zaczyna się od listy spraw do rozstrzygnięcia, a nie od czytania historyjek.

Stop albo zmiana kierunku, gdy zgłaszanie pytań jest odbierane jako dodatkowa praca i nikt go nie używa, albo gdy
sugestie AI wymagają więcej sprzątania, niż oszczędzają.

## Decyzje właściciela przed startem

1. ~~Czy pytanie człowieka od razu obniża gotowość~~ — przyjęte 2026-11-22: dopiero po przyjęciu przez PO (R1).
2. ~~Kto widzi autora pytania~~ — przyjęte 2026-11-22: cały zespół (R1, R3).
3. Zapis zwrotny do Jiry: czy w ogóle, i czy przed bramką Forge, czy razem z nią (R7).
4. Slack czy Teams jako pierwsza platforma (R1c, R8) — zależy od zespołów pilotażu; ta sama decyzja co D-P9
   w planie programu (pdi), bo aplikacja kanałów jest wspólna dla całej suity.
5. Gdzie mieszka prowadzenie spotkania, dopóki DI Team nie istnieje: nigdzie (zostaje dzisiejszy sposób zespołu),
   pokój sprintdecka zasilany zestawem z R5, czy prosty tryb w R5. Rekomendacja: pokój sprintdecka, gdy będzie miał
   import; do tego czasu nigdzie — żeby nie budować tego samego w trzech miejscach.
6. Czy sprzedawać to jako osobny pakiet (np. „DI Refinement”) na silniku tej aplikacji. Nie blokuje R1–R6.
