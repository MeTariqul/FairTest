# FairTest — Virtual Exam & Integrity System

A virtual examination platform with server-verified timing, randomized MCQ
delivery, and built-in anti-cheat reporting for admins, teachers, and students.

## Stack

- React 19 + Vite (frontend)
- Express server (`server.ts`) run via tsx
- Supabase (auth, database)
- Tailwind CSS 4, lucide-react, motion

## Getting Started

**Prerequisites:** Node.js

1. Install dependencies:

   ```bash
   npm install
   ```

2. Configure environment variables by copying `.env.example` to `.env.local`
   and filling in your Supabase project URL and keys.

3. Run the app:

   ```bash
   npm run dev
   ```

## Scripts

| Command         | Description                     |
|-----------------|---------------------------------|
| `npm run dev`   | Start the dev server (tsx)      |
| `npm run build` | Production build (vite build)   |
| `npm start`     | Run the production server       |
| `npm run lint`  | Type-check with `tsc --noEmit`  |
| `npm run clean` | Remove build output             |

## Structure

- `src/` — React application (components, hooks, api, utils)
- `backend/` — Python service components
- `supabase/` — Supabase configuration and migrations
- `server.ts` — Express server entry point

## Security Notes

- Never commit real keys. The `.gitignore` excludes `.env*` files except
  `.env.example`.
- Only public (publishable/anon) keys belong in `VITE_*` variables; server-only
  secrets stay unprefixed and outside version control.
