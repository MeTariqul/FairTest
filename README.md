# FairTest

FairTest is a browser-based assessment platform with role-specific student,
teacher, and administrator portals. It uses server-authoritative exam attempts,
question shuffling, optional webcam monitoring, risk reporting, and exam
authoring and review tools.

## Architecture

- **Web application:** React, TypeScript, Vite, and Tailwind CSS.
- **Web server:** Express (`server.ts`) serves the multi-page application and
  provides health, server-policy, and authenticated mail/admin endpoints.
- **Primary data and authentication:** Supabase Auth and PostgreSQL. Supabase
  Row Level Security and RPC functions enforce database access and exam
  operations.
- **Optional standalone backend:** `backend/app.py` is a separate Python and
  SQLite implementation. It is not started by the default npm scripts.

## Requirements

- Node.js 22.18 or newer and npm.
- A Supabase project for authenticated accounts and database-backed features.
- Python 3 for the optional SQLite backend and its tests.

## Local setup

1. Install the locked npm dependencies:

   ```sh
   npm ci
   ```

2. Copy `.env.example` to `.env` and set `VITE_SUPABASE_URL` plus either
   `VITE_SUPABASE_PUBLISHABLE_KEY` or `VITE_SUPABASE_ANON_KEY`. The Vite-prefixed
   key is public and is included in browser code; use only the Supabase
   publishable/anon key, never a service-role key.

   SMTP settings are optional and only needed for email delivery. Keep actual
   credentials in `.env` or your hosting provider's secret manager.

3. Configure the database in a local or disposable test Supabase project:

   - For a new empty database, review and apply `supabase/schema.sql`.
   - For an existing database, first run the read-only inspection in
     `supabase/migrations/0000_compare_live_schema.sql`, then review and apply
     migrations `0001` through `0008` in order.
   - Do not apply the bootstrap schema and the existing-database migrations
     indiscriminately to the same database. Back up and review changes before
     any production rollout. Never run `supabase/seed_demo.sql` against a live
     project.

4. Start the local application:

   ```sh
   npm run dev
   ```

   Open `http://localhost:3000`. The app can render public pages without
   Supabase configuration, but account and database features require it.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the Express/Vite development server |
| `npm run build` | Create the production web build |
| `npm start` | Start the production server |
| `npm run preview` | Run Vite's production preview |
| `npm run lint` | Type-check the TypeScript project |
| `npm test` | Run TypeScript and browser-logic tests |
| `npm run test:python` | Run isolated Python backend security tests |
| `npm run clean` | Remove generated build output |

The Supabase SQL attack suite is `supabase/tests/rls_attack_suite.sql`. Run it
only against a disposable/local test database after applying the corresponding
schema and migrations; it has not been run as part of ordinary npm tests.

## Repository layout

- `pages/` — organized HTML entry points for auth, information, portals, and
  system pages. Express maps extensionless and `.html` routes to these entries;
  keep page content here rather than adding duplicate root-level HTML files.
- `src/` — React applications, API client, shared utilities, and tests.
- `public/` — static styles, scripts, and locally served face models.
- `supabase/` — PostgreSQL bootstrap schema, ordered migrations, seed data, and
  SQL security tests.
- `backend/` — optional standalone Python/SQLite server and tests.
- `server.ts` — Express entry point.

## Security and privacy

- Supabase browser configuration must use a public anon/publishable key. Never
  commit service-role keys, SMTP passwords, populated `.env` files, or
  `supabase-config.json`.
- Database security depends on the deployed RLS policies and RPC migrations;
  passing frontend tests does not validate a remote database's current schema.
- Student face descriptors are processed in the browser and stored in the
  restricted private-info table. Teacher profile images may be stored there;
  flagged exam snapshots are uploaded for review and subject to configured
  retention. Review the privacy page and your Supabase storage/retention
  settings before using real student data.
- Browser monitoring and I/O restrictions operate within the FairTest page.
  They are not operating-system controls and cannot guarantee prevention of
  activity outside the browser.
- Demo SQL contains test identities and data. Use it only in a disposable
  development database.
