# Changelog

Wszystkie istotne zmiany w aplikacji. Format według [Keep a Changelog](https://keepachangelog.com/pl/1.1.0/),
wersje według [Semantic Versioning](https://semver.org/lang/pl/). Najnowsza wersja jest na górze. Jak powstaje nowy
wpis, opisuje [`docs/RELEASING.md`](docs/RELEASING.md).

## [0.5.8] - 2027-01-01

### Nowe

- **server:** add operator command to erase a suite organization (#210)

## [0.5.7] - 2026-12-30

### Nowe

- **server:** give tf login a story with its accepted comment findings (#206)

## [0.5.6] - 2026-12-30

### Nowe

- **server:** propose findings from Jira comments for a Member to accept (#205)

## [0.5.5] - 2026-12-30

### Nowe

- **core:** read Jira comments and propose findings from them (#203)

## [0.5.4] - 2026-12-25

### Poprawione

- **server:** refuse a named organization on channels without accounts (#202)

## [0.5.3] - 2026-12-24

### Nowe

- **server:** ask each organization's model token with its own scope (#200)

## [0.5.2] - 2026-12-24

### Nowe

- **server:** send and receive pdi events per organization (#199)

## [0.5.1] - 2026-12-24

### Nowe

- **web:** add organization switcher (#197)

## [0.5.0] - 2026-12-24

### Niezgodne

- **server:** sign in to all suite organizations and switch between (#196)

## [0.4.0] - 2026-12-24

### Niezgodne

- **server:** add organization tokens and per-org machine access (#195)

## [0.3.2] - 2026-12-24

### Nowe

- **server:** give each organization its own AI model and pdi queue (#194)

## [0.3.1] - 2026-12-24

### Nowe

- **server:** keep shared source tokens to the default organization (#192)

## [0.3.0] - 2026-12-24

### Niezgodne

- **server:** keep organizations apart in access and storage (#191)

## [0.2.0] - 2026-12-24

### Niezgodne

- **server:** model people and workspaces of several organizations (#189)

## [0.1.94] - 2026-12-20

### Poprawione

- make the nightly regression run pass again (#186)

## [0.1.93] - 2026-12-18

### Nowe

- **server:** use the organization's model gateway from the suite (184)

## [0.1.92] - 2026-12-14

### Nowe

- **server:** serve a story's criteria to DI Quality's service account (#182)

## [0.1.91] - 2026-12-14

### Nowe

- **server:** number every item's acceptance criteria in its answer (#181)

## [0.1.90] - 2026-12-12

### Poprawione

- **server:** drop the inline-style exception from the CSP (#180)

## [0.1.89] - 2026-12-12

### Nowe

- **web:** lay out the story screen after the suite's canvas (#179)

## [0.1.88] - 2026-12-12

### Nowe

- **web:** move to the suite's shell, state pills and sign-in look (#178)

## [0.1.87] - 2026-12-12

### Poprawione

- **web:** serve Inter and the suite's tokens instead of Google Fonts (#177)

## [0.1.86] - 2026-12-11

### Nowe

- **web:** add the suite's app switcher menu (#176)

## [0.1.85] - 2026-12-07

### Nowe

- **server:** refresh the suite decision copy from the pdi API (#175)

## [0.1.84] - 2026-12-07

### Nowe

- **core:** ask about the boundary of a numeric threshold (#174)

## [0.1.83] - 2026-12-07

### Nowe

- **core:** keep table headers in Confluence text (#173)

## [0.1.82] - 2026-12-07

### Nowe

- **server:** defer questions to a date and count who asks them (#172)

## [0.1.81] - 2026-12-07

### Nowe

- **server:** propose merging questions that ask the same thing (#171)

## [0.1.80] - 2026-12-07

### Nowe

- **server:** suggest a clearer wording of team questions with AI (#169)

## [0.1.79] - 2026-12-07

### Poprawione

- **deps:** update glob and minimatch to patched versions (#170)

## [0.1.78] - 2026-12-06

### Poprawione

- **core:** stop source text from faking prompt tags in the AI reviewer (#165)

## [0.1.77] - 2026-12-01

### Nowe

- **server:** take roles only from the token's organization (#162)

## [0.1.76] - 2026-12-01

### Nowe

- **server:** read roles per organization from the suite token (#161)

## [0.1.75] - 2026-12-01

### Nowe

- **server:** report connections to the suite console (#160)

## [0.1.74] - 2026-11-30

### Nowe

- **server:** check a task text before work with POST /api/check (#159)

## [0.1.73] - 2026-11-30

### Poprawione

- **server:** skip token warnings at start in accounts mode (#156)

## [0.1.72] - 2026-11-25

### Nowe

- **server:** let people log in through the suite identity service (#154)

## [0.1.71] - 2026-11-25

### Nowe

- **core:** flag a slice that goes beyond the intent (SCOPE-001, DV5) (#153)

## [0.1.70] - 2026-11-25

### Nowe

- **server:** block a PR that changes a decision without an answer (#152)

## [0.1.69] - 2026-11-25

### Nowe

- **server:** show the decisions a pull request touches (applies_to) (#151)

## [0.1.68] - 2026-11-23

### Nowe

- **web:** show suite decisions from pdi on the item page (D9) (#150)

## [0.1.67] - 2026-11-23

### Nowe

- **server:** send every finding decision to pdi with its origin (D5) (#149)

## [0.1.66] - 2026-11-23

### Poprawione

- **web:** show newest questions first, in the viewer's time zone (#148)

## [0.1.65] - 2026-11-23

### Nowe

- **server:** take the suite person as author of chat questions (#147)

## [0.1.64] - 2026-11-22

### Nowe

- **server:** read the repository .env on npm start and npm run dev (#146)

## [0.1.63] - 2026-11-22

### Nowe

- **server:** accept questions asked in Slack through DI Channels (#145)

## [0.1.62] - 2026-11-22

### Nowe

- let people ask questions on work items (R1) (#144)

## [0.1.61] - 2026-11-22

### Poprawione

- **core:** send targets_status.checked_at in whole seconds (#141)

## [0.1.60] - 2026-11-16

### Nowe

- encrypt every hosted workspace at rest and let a workspace refuse AI (#138)

## [0.1.59] - 2026-11-16

### Poprawione

- confirm the beta applicant's address and bind operators to accounts (#137)

## [0.1.58] - 2026-11-16

### Poprawione

- close the gaps found in the pre-beta security review (#136)

## [0.1.57] - 2026-11-14

### Poprawione

- **core:** skip tf task folders when reading changes from a repository (#134)

## [0.1.56] - 2026-11-10

### Nowe

- alert the operator by e-mail and check the database in health (#131)

## [0.1.55] - 2026-11-10

### Nowe

- erase deleted workspaces after 30 days and organizations on request (#129)

## [0.1.54] - 2026-11-09

### Nowe

- give workspaces the platform's AI with a monthly limit (#128)

## [0.1.53] - 2026-11-09

### Nowe

- back up the database daily to Backblaze B2 with a restore check (#127)

## [0.1.52] - 2026-11-09

### Nowe

- deploy to Render in the EU with security headers (#125)

## [0.1.51] - 2026-11-09

### Nowe

- let the operator preview the beta surveys (#124)

## [0.1.50] - 2026-11-09

### Poprawione

- rebuild the web UI on start when its sources changed (#123)

## [0.1.49] - 2026-11-09

### Poprawione

- address the beta findings from the local walkthrough (#122)

## [0.1.48] - 2026-11-09

### Nowe

- add a local walkthrough of the closed beta (#121)

## [0.1.47] - 2026-11-09

### Poprawione

- **server:** deliver pdi events scheduled while a delivery runs (#120)

## [0.1.46] - 2026-11-09

### Nowe

- measure beta usage in our own log and PostHog (#119)

## [0.1.45] - 2026-11-09

### Nowe

- pause, end and remind beta teams, with mail through Resend (#117)

## [0.1.44] - 2026-11-09

### Nowe

- add beta surveys in the app (#116)

## [0.1.43] - 2026-11-09

### Nowe

- add beta applications and operator approval (#115)

## [0.1.42] - 2026-11-09

### Nowe

- **server:** add organizations isolated on one installation (#114)

## [0.1.41] - 2026-11-07

### Nowe

- **core:** check change targets with coverage and mutation reports (Z7b-1b) (#110)

## [0.1.40] - 2026-11-02

### Nowe

- **server:** read SARIF security scans in the gate (#109)

## [0.1.39] - 2026-11-01

### Poprawione

- **core:** read finding decisions from decisions.md and let warnings pass a change (#107)

## [0.1.38] - 2026-11-01

### Nowe

- **scripts:** add --accounts to npm run local and read:me docs (#106)

## [0.1.37] - 2026-11-01

### Nowe

- add invitations, members screen and login page (#105)

## [0.1.36] - 2026-11-01

### Nowe

- **server:** add Atlassian login, sessions and roles (#104)

## [0.1.35] - 2026-10-30

### Nowe

- **server:** send repo change readiness to pdi from the gate (#102)

## [0.1.34] - 2026-10-28

### Nowe

- **core:** read OpenAPI contracts as a source of API facts (#93)

## [0.1.33] - 2026-10-28

### Nowe

- **core:** add AI call telemetry and spec reviewer evals (#91)

## [0.1.32] - 2026-10-27

### Nowe

- **core:** read the frame table of design.md from a change (#87)

## [0.1.31] - 2026-10-27

### Nowe

- **server:** rename and delete workspaces, workspace in MCP tools (#88)

## [0.1.30] - 2026-10-27

### Nowe

- **server:** add workspaces with their own sources and analysis (#86)

## [0.1.29] - 2026-10-27

### Nowe

- **core:** pin pdi contract copies and check them in CI (#85)

## [0.1.28] - 2026-10-27

### Nowe

- **server:** ask pdi to approve a change that is not ready (#84)

## [0.1.27] - 2026-10-27

### Nowe

- **server:** send auto-close decisions to the pdi register (#82)

## [0.1.26] - 2026-10-27

### Nowe

- **core:** propose closing findings with answers quoted from sources (#81)

## [0.1.25] - 2026-10-27

### Nowe

- **server:** require a read token for API reads when CI_READ_TOKEN is set (#80)

## [0.1.24] - 2026-10-27

### Nowe

- **web:** show each acceptance criterion's tests on the item page (#77)

## [0.1.23] - 2026-10-27

### Nowe

- **server:** pass test results to the definition check template (#76)

## [0.1.22] - 2026-10-27

### Nowe

- **core:** trace acceptance criteria to tests and their results (#75)

## [0.1.21] - 2026-10-26

### Nowe

- **mcp:** add a read-only MCP server for readiness questions in Claude (#74)

## [0.1.20] - 2026-10-26

### Nowe

- **core:** detect EV claim conflicts with a per-domain claim pack (#73)

## [0.1.19] - 2026-10-26

### Nowe

- **core:** check flag plans and plan self-check in repo changes (#72)

## [0.1.18] - 2026-10-26

### Nowe

- **core:** read changes from a repo checkout and gate pull requests (#71)

## [0.1.17] - 2026-10-26

### Nowe

- **core:** read tf reconstruction from code as a source (#69)

## [0.1.16] - 2026-10-26

### Poprawione

- **deps:** update zod and fast-uri to fix npm audit findings (#67)

## [0.1.15] - 2026-10-26

### Nowe

- **server:** send change readiness to pdi and approve from pdi gates (#66)

## [0.1.14] - 2026-10-25

### Nowe

- **core:** add release plan rules for epics (#61)

## [0.1.13] - 2026-10-25

### Nowe

- **web:** add story-shape policy to settings (#60)

## [0.1.12] - 2026-10-25

### Nowe

- **core:** add story-shape rules for stories and acceptance criteria (#59)

## [0.1.11] - 2026-10-25

### Nowe

- **core:** group acceptance criteria into AC-n scenarios (#58)

## [0.1.10] - 2026-10-23

### Nowe

- add npm run local to start the app with one command (#55)

## [0.1.9] - 2026-10-19

### Nowe

- connect Atlassian with one click behind CI_CONNECT_MODE (#53)

## [0.1.8] - 2026-10-15

### Poprawione

- **core:** read Figma fresh after a Figma webhook (#48)

## [0.1.7] - 2026-10-15

### Poprawione

- **sandbox:** show Figma Retry-After wait on rate limit (#46)

## [0.1.6] - 2026-10-15

### Nowe

- **sandbox:** add Figma plugin and Figma links to the seeder (#45)

## [0.1.5] - 2026-10-14

### Nowe

- **sandbox:** add Atlassian seeder with seed, reset and status (#44)

## [0.1.4] - 2026-10-14

### Poprawione

- **server:** flush SSE headers and test change webhooks end to end (#39)

## [0.1.3] - 2026-10-14

### Nowe

- **core:** allow loopback Figma API base for mocks (#33)
- **core:** add backlog intake demo scenario (#32)

## [0.1.2] - 2026-10-11

### Nowe

- **web:** Redesign and improvements
- **web:** Extend gitignore
- **web:** Improvements to figma requests
- **jira:** add Jira API diagnostic script

### Poprawione

- **web:** Fix unit tests after redesign
- **figma:** bound nested node fetching
- **figma:** reduce API payloads and handle rate limits
- **jira:** read API token from generated env file

## [0.1.1] - 2026-10-06

### Poprawione

- Zakładka Context: sekcje Jira, Confluence i Figma są wyświetlane jedna pod drugą zamiast w kolumnach, dzięki czemu
  są czytelniejsze (#25).

## [0.1.0] - 2026-10-06

Pierwsza wersja (MVP: Definition Intelligence dla Jira, Confluence i Figmy).

### Nowe

- Analiza backlogu: luki, konflikty, niejednoznaczności, nieaktualne informacje i brakujące scenariusze, z dowodami
  i oceną gotowości do implementacji.
- Pytania i log decyzji z historią wersji, zatwierdzanie elementów i wykrywanie driftu po zatwierdzeniu.
- Graf kontekstu elementu (kolumny według źródła, zoom, powiększenie, filtry), analiza wpływu, audyt.
- Opcjonalna recenzja semantyczna AI (Anthropic, Amazon Bedrock, dostawcy zgodni z OpenAI).
- HTTP API z kontraktem OpenAPI, webhooki, Server-Sent Events, CLI `npm run analyze`.
- Obraz Dockera publikowany do GHCR i środowisko lokalne `docker compose`.
