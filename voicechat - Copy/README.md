# Roomline

Link-based chat + multi-channel voice, with a single fixed host account.

## Local run
```
npm install
cp .env.example .env   # then edit .env and set HOST_EMAIL to your own email
npm start
```
Open http://localhost:3000, join using the email you put in `.env` — you become host.

## Deploy permanently (Render, free tier, HTTPS included)
Mobile browsers require HTTPS for microphone access, so this matters for phone users.

1. Push this folder to a GitHub repo (or use Render's "Upload" option).
2. Go to https://render.com → New → Web Service → connect your repo.
3. Settings:
   - Build command: `npm install`
   - Start command: `npm start`
4. Under "Environment", add:
   - `HOST_EMAIL` = your email address
5. Deploy. Render gives you a permanent `https://yourapp.onrender.com` URL.
6. Open that URL yourself first, join with your host email — you're host.
7. Share the room link (`https://yourapp.onrender.com/?room=xxxx`) with others — they join as regular members.

Note: Render's free tier sleeps after inactivity and takes ~30s to wake on the next visit. If that's an issue, Railway or Fly.io's free tiers behave similarly, or a $5-7/mo tier on any of them keeps it always-on.

## What's included
- Chat + multiple voice channels (host can add/remove channels)
- Self-mute in voice
- Host permanently tied to your email (`HOST_EMAIL`), not to who joins first
- Host-only kick/ban (ban blocks by email)

## Current limits
- All state is in-memory — redeploying/restarting the server clears rooms and bans
- Voice is WebRTC mesh — great up to ~8-10 people per channel; beyond that you'd want a media server (SFU)
"# VCPlateform" 
