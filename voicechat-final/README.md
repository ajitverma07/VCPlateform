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

## Current behavior
- **Accounts**: usernames are unique platform-wide, tied to your email. Registering once means refreshing (or coming back later) never asks for credentials again — your login is remembered in the browser until you tap "Log out" or "Leave."
- **Dashboard**: after logging in (with no room link in the URL) you land on a home screen with "Enter your room" (creates one the first time, reuses it after). If your email matches `HOST_EMAIL`, you also see an "All rooms" panel listing every room ever created, with Enter / Ban user / Delete controls — regardless of whether you're currently connected to that room.
- Chat + multiple voice channels (host can add/remove channels)
- Self-mute in voice
- Host-only kick/ban inside a room, plus host-only ban/delete from the dashboard for any room
- **Rooms persist to disk** (`data/rooms.json`) and are never auto-deleted — not when empty, not when the host disconnects, not on server restart. The only way a room disappears is the host deleting it (from inside the room or from the dashboard).
- A room's link (`?room=xxxx`) works forever until the host deletes that specific room.
- Mobile-friendly: sidebar (channels/members) becomes a slide-in drawer via the ☰ button; chat is full-width by default.

## Current limits
- Room data (`data/rooms.json`) persists across server restarts/sleep-wake, but **not across redeploys** on hosts with ephemeral disks (Render's free tier wipes disk on each deploy). For true permanence across redeploys, mount a persistent disk (Render's paid "Disks" add-on, or Railway/Fly volumes) at the `data/` folder, or swap the file store for a small database later.
- Voice is WebRTC mesh — great up to ~8-10 people per channel; beyond that you'd want a media server (SFU)
