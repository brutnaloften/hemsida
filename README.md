# Brutna Löften

En databas som spårar politiska löften. Löften samlas in en gång per mandatperiod från en fast källa (först Tidöavtalet, 2022–2026) och följs sedan mot officiella dokument från Riksdagen (data.riksdagen.se: dir, SOU, prop, bet/votering, SFS). Varje löfte får en bevistidslinje och ett utfall med skriftlig motivering.

## Data

- Löften: en JSON-fil per löfte i `src/data/<mandatperiod>/promises/`.
- Källdokument: `src/data/sources/`.
- Gemensamt Zod-schema: `src/schema/promise.ts`. Datamodellen beskrivs i [`docs/data-model.md`](docs/data-model.md).
- Alla ändringar av data går via pull requests.

## Getting Started

```bash
pnpm dev
```

Övriga kommandon: `pnpm build`, `pnpm test` (vitest), `pnpm typecheck`, `pnpm fmt:check`. CI kör dem på varje pull request.

Open [http://localhost:4321](http://localhost:4321) to see the site.

## Verktyg och cachar

Skript för att hämta och länka Riksdagens dokument ligger i `tools/` (se [`docs/riksdag-linking.md`](docs/riksdag-linking.md) för hela flödet, [`docs/scoring-harness.md`](docs/scoring-harness.md) för poängsättning). Stora lokala cachar under `tools/out/` (Riksdagens texter, poängresultat) delas som release-arkiv: `node --experimental-strip-types tools/cache-archive.ts fetch riksdag-text`, se [`docs/cache-sharing.md`](docs/cache-sharing.md).

## Stack

- [Astro](https://astro.build/) — static site framework
- [React](https://react.dev/) — interactive islands (search page)
- [Tailwind CSS](https://tailwindcss.com/) — styling
- [Zod](https://zod.dev/) — schema for promise data
- [Vitest](https://vitest.dev/) — tests
- [uFuzzy](https://github.com/leeoniya/uFuzzy) — client-side fuzzy search

## Deploy

The site is automatically deployed to GitHub Pages on every push to `main`.

## Licens

- Källkoden och dokumentationen: [PolyForm Noncommercial 1.0.0](LICENSE-CODE.md).
- Data (`src/data/`) samt texterna och grafiken på sajten: [CC BY-NC 4.0](LICENSE-DATA.txt). Redaktioner får dessutom använda uppgifter och grafik i sin journalistik, även i kommersiella medier, om Brutna Löften anges som källa.

Material från andra omfattas inte, till exempel citat ur partiernas valmanifest, tal och avtal, riksdagens och regeringens dokument, statistik från SCB, Socialstyrelsen, Migrationsverket och andra myndigheter, budgetsiffror från Statskontoret, typsnitt och andra beroenden. Se [LICENSE.md](LICENSE.md).
