# TECN Strangers

Anonymous random 1:1 text chat. No registration, no database, no chat logs.

## Run locally
```
npm install
npm start        # http://localhost:3000
npm test
```
Open two browser tabs, press Start Chatting in both.

## Deploy
Needs a host that supports WebSockets and a long-running Node process (Render, Railway, Fly.io, a VPS).
Vercel/Netlify static hosting will NOT work.
- Start command: `npm start`
- Env vars (all optional):
  - `PORT` (default 3000)
  - `ALLOWED_ORIGINS` e.g. `https://tecnstrangers.example.com` (blocks other sites from using your server)
  - `MAX_CONN_PER_IP` (default 30, campus wifi shares one IP)
  - `REPORTS_TO_BAN` (default 3 distinct reporters -> 30 min ban)
- Behind a proxy, make sure it forwards `X-Forwarded-For` and WebSocket upgrade headers.
- Run a single instance (waiting queue and bans live in memory).

## Features
Random matching, typing indicator, Next / Exit, live online count, report + temporary ban,
rate limit (5 msgs / 3s), 500-char messages, auto reconnect, mobile friendly.

## Notes
- Bans use an anonymous browser token, not IP, so one reported student does not block a whole campus. A user can bypass by clearing site data; that is a known limit.
- Open to everyone means no identity check: consider adding profanity filtering and a clear terms/privacy page before public launch.
