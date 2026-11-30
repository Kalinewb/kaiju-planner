# Working on Kaiju Planner

For coding agents and contributors, including the Kaiju build loop (`~/Work/kaiju-suite/loop`).
The goals are in that loop's `GOALS.md`: simple to use on every platform, for people who are not
advanced users.

## Before you change anything

- Read the code you change in full, and its tests in `test/`. The server is `server/` (Hono), the web
  app `web/src/` (React, Tailwind), shared types and logic `shared/`, the MCP server `mcp/server.ts`.
- Baseline: `npm run typecheck`, `node --test test/`, `npm run build`. Record what passed before you start.

## Rules

- Users are not advanced. Every word in the UI is plain; every error says what happened and what to
  do next; no internal ids or raw exceptions on screen. New screens work from 360 px phones to desktop
  and by keyboard, with touch targets at least 44 px.
- Never lose data. Destructive actions keep their snapshot and undo; schema changes come with a
  migration and a test that migrates every earlier schema.
- Keep the HTTP API and the MCP tools backward compatible: Claude Code sessions and two build loops use
  them all day. Rename by adding the new name and keeping the old one working, with a test.
- Security: passwords and tokens stay hashed and shown once; token scopes are enforced on the server
  in one place (`server/auth.ts`, `server/app.ts`); every scope change comes with a test per scope.
  No telemetry and no new outside network calls.
- Tests: add a test for every behaviour you add or fix; never delete or weaken an existing one to get
  a change through.
- No new dependency without a stated reason (size, maintenance, licence); prefer the platform.

## Never

- Contact or change the owner's live server, run `sudo`, or change the password, tokens or AI key
  of a running instance.
- Commit secrets, `.env` files, databases or `dist/`.
- Edit this file, `CLAUDE.md`, `.claude/` or `LICENSE` (owner-only).

## Done means

Typecheck, every test and the build pass; the diff has no unrelated changes; the README says how a
non-advanced user uses what you added; you can say in one sentence what the user will notice.
