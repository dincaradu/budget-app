# Budget RON

Full-stack personal budgeting and cashflow web application built with **Bun + Elysia + PostgreSQL (`Bun.SQL`)** on the backend and **React + Vite + Tailwind CSS** on the frontend.

![Budget RON — Charts & Reports](docs/screenshots/overview.png)

## Features

- **Charts & Reports**: 6-month income/expenses/commissions cashflow chart, category spending donut & monthly budget limits, cumulative daily spending trend, original currency breakdown, top receipt items, and net liquid/loans overview.
- **Multi-Month Timeline**: Multi-month ledger in `RON` base currency with automatic conversion for `EUR`, `USD`, `GBP`, `CHF`, `PLN`, `HUF`, `BGN` (and custom currencies), running balance column, deferred/unsettled expense tracking, filters, and a view-only category exclusion filter.
- **Recurring Income & Expenses**: Configure fixed or variable recurring bills and income (monthly, quarterly, yearly) with month-by-month simulation, bill confirmation, and deferred settlement support.
- **Wallet & Multi-Currency Cash**: Track debit, credit, meal ticket, and vacation cards alongside a multi-currency cash wallet, card-to-card transfers, ATM withdrawals/deposits, currency exchanges, and an expanding **Wallet AI Assistant**.
- **Loans & Amortization**: Manage generated reducing-balance and custom shopping/BNPL loan schedules, advance prepayments (`reduce_term` / `reduce_installment`), APR updates, installment delays, in-progress tracking start dates, multi-file AI schedule import with confidence-gated lender learning, and an expanding **Loans AI Assistant**.
- **Bank Matching & Statements**: Upload or paste CSV bank statements, store raw statement files, map columns, auto-suggest matches against manual or receipt entries (including foreign-currency payments settled in `RON`), and track FX spread / bank commissions.
- **Receipts & Line Items**: Upload receipt photos to extract merchant, date, total, and individual line items via AI vision (with manual editing fallback) and post totals into the budget while keeping items searchable.
- **BNR Exchange Rates**: Sync official daily and historical exchange rates from the National Bank of Romania (BNR), inspect interactive rate history charts, and override per-transaction FX rates when needed.
- **Settings & AI Providers**: Configure **Google Gemini**, **OpenAI**, or **self-hosted OpenAI-compatible** servers (e.g., Ollama / LM Studio) with model discovery, tier badges, token usage tracking, custom categories, monthly budget limits, and UI themes.

## Screenshots

### Multi-Month Timeline
Track multi-currency transactions across months with running `RON` balances, simulated recurring entries, scheduled loan installments, and category exclusion filters.

![Multi-Month Timeline](docs/screenshots/timeline.png)

### Wallet & Multi-Currency Cash
Monitor debit, credit, meal ticket, and vacation cards alongside multi-currency cash holdings, currency exchanges, card transfers, and the **Wallet AI Assistant**.

![Wallet & Multi-Currency Cash](docs/screenshots/wallet.png)

### Loans & Amortization
Manage reducing-balance and custom BNPL loan schedules with APR change history, advance prepayments (`reduce_term` / `reduce_installment`), month-by-month schedules, and the **Loans AI Assistant**.

![Loans & Amortization](docs/screenshots/loans.png)

### Recurring Income & Expenses
Simulate and confirm monthly, quarterly, or yearly bills and income with variable-amount estimates and deferred/unsettled settlement tracking.

![Recurring Income & Expenses](docs/screenshots/recurring.png)

### Bank Matching & Statements
Archive uploaded CSV statements, auto-match bank rows against manual or receipt entries, and inspect implied FX rates and bank spreads on foreign-currency payments.

![Bank Matching & Statements](docs/screenshots/bank-matching.png)

### BNR Exchange Rates
Sync official daily and historical exchange rates from the National Bank of Romania (BNR) and explore interactive currency history charts.

![BNR Exchange Rates](docs/screenshots/exchange-rates.png)

## Tech Stack

- **Runtime & Backend**: [Bun](https://bun.sh/), [Elysia](https://elysiajs.com/), PostgreSQL (`Bun.SQL` with SQLite support for automated tests)
- **Frontend**: React 19, Vite 6, TypeScript, Tailwind CSS v4, Lucide icons
- **Infrastructure**: Docker Compose (`postgres:16-alpine`)

## Getting Started

1. Install dependencies:
   ```bash
   bun install
   ```

2. Optional: copy `.env.example` to `.env` to customize `DATABASE_URL` or configure `GEMINI_API_KEY` / `OPENAI_API_KEY` (keys and self-hosted endpoints can also be configured directly in **Settings**). By default, the API connects to `postgres://budget:budget@localhost:5432/budget`.
   ```bash
   cp .env.example .env
   ```

3. Start the PostgreSQL Docker container:
   ```bash
   bun run db:start
   ```
   (Stop it anytime with `bun run db:stop`.)

4. Run both API (`:3001`) and Web UI (`:5173`):
   ```bash
   bun run dev
   ```

## Scripts

- `bun run dev` — Run API and Web UI concurrently
- `bun run dev:api` — Run the Elysia API server (`apps/api`)
- `bun run dev:web` — Run the Vite dev server (`apps/web`)
- `bun run db:start` — Start PostgreSQL with Docker Compose
- `bun run db:stop` — Stop PostgreSQL Docker Compose service
- `bun run build` — Type-check and build the frontend (`apps/web`)
- `bun test` — Run all backend and frontend tests (`apps/api/tests` & `apps/web/tests`)

## Deployment (GitHub Actions -> GHCR -> Portainer)

Pushes to `main` trigger [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml):

1. **Test & Build**: Runs `bun install --frozen-lockfile`, `bun test`, and `bun run build`.
2. **Publish Image**: Builds the single-container multi-stage `Dockerfile` (`oven/bun:1-slim` serving both the API and built Vite frontend) for `linux/amd64` and pushes `ghcr.io/dincaradu/budget-app:latest` and `ghcr.io/dincaradu/budget-app:sha-<7>` to GitHub Container Registry.
3. **Update `deploy` Branch**: After the GHCR push succeeds, updates the `deploy` branch with `docker-compose.prod.yml` pinned to the newly pushed `sha-<7>` image tag so Portainer never pulls a not-yet-pushed tag.

### One-Time Portainer CE Stack Setup (`docker.home` / `192.168.0.100`)

1. In Portainer (`https://192.168.0.100:9443`), go to **Stacks -> Add stack** and choose **Repository**.
2. Configure the stack:
   - **Name**: `budget`
   - **Repository URL**: `https://github.com/dincaradu/budget-app` (if private, enable **Authentication** with a GitHub PAT that has `repo` + `read:packages` scope, and add a `ghcr.io` registry entry in Portainer **Registries**)
   - **Repository reference**: `refs/heads/deploy`
   - **Compose path**: `docker-compose.prod.yml`
   - **Automatic updates**: Enable **Polling** (e.g. `1m` or `5m`) and **Re-pull image and redeploy**
3. Optional environment variables in Portainer:
   - `POSTGRES_PASSWORD` (recommended to override the default `budget`)
   - `BUDGET_PORT` (defaults to `3003`)
   - `GEMINI_API_KEY` / `OPENAI_API_KEY` / `SELF_HOSTED_BASE_URL` (also configurable in the app **Settings** UI)
4. Persistent host directories on `docker.home`:
   - PostgreSQL data: `/mnt/services/budget/pgdata`
   - Receipt & bank statement uploads: `/mnt/services/budget/uploads`

### Access URLs

- **Traefik (HTTPS, LAN-only)**: `https://budget.b.dincaradu.ro`
- **Direct host port**: `http://192.168.0.100:3003`

## License

[MIT](LICENSE)
