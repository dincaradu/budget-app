# Budget

Full-stack personal budgeting web app built with **Bun + Elysia + PostgreSQL (`Bun.SQL`)** on the backend and **React + Vite + Tailwind CSS** on the frontend.

## Features
- **Income & Expense Tracking (RON base)**: Log income and expenses in `RON`, `EUR`, `USD`, `GBP`, `CHF`, etc. with automatic RON conversion and commission tracking.
- **Bank Statement Import & Reconciliation**: Upload or paste CSV bank statements, map columns, auto-suggest matches against manual/receipt entries (including foreign-currency payments settled in RON), and track FX spread / bank commissions.
- **AI Receipt Scanner & Line-Item Tracking**: Upload receipt photos to extract merchant, date, total, and individual line items via Gemini or OpenAI Vision (with manual editing fallback), then add the receipt total to the budget while keeping every item tracked.
- **Charts & Spending Reports**: 6-month income/expenses/commissions cashflow chart, category donut & budget limits, cumulative daily spending trend, original currency breakdown, and top receipt items.

## Getting Started

1. Install dependencies:
   ```bash
   bun install
   ```
2. Optional: copy `.env.example` to `.env` to customize `DATABASE_URL` or add `GEMINI_API_KEY` / `OPENAI_API_KEY` for AI receipt parsing (you can also configure keys in the **Budgets & AI** tab). By default, the API connects to `postgres://budget:budget@localhost:5432/budget`.
3. Start the PostgreSQL Docker container:
   ```bash
   bun run db:start
   ```
   (Stop it anytime with `bun run db:stop`.)
4. Run both API (`:3001`) and Web UI (`:5173`):
   ```bash
   bun run dev
   ```
5. Run backend & router tests:
   ```bash
   bun test
   ```
