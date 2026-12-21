# Together

Watch videos and movies in sync with friends. Rooms, chat, floating emoji.

## Try it on this computer

Double-click **Start Together.command**.

Or in a terminal:

```
cd server
npm install
npm start
```

Then open http://localhost:3000. Open a second window to see both sides.

## Let friends join

Friends need an address they can reach, and it must start with **https**. Pick one:

### Quick: a tunnel from your computer

Free. Works while your computer is on.

1. Install it once: `brew install cloudflared`
2. Start Together like this: `cd server && TRUST_PROXY=1 npm start`
3. In a second terminal: `cloudflared tunnel --url http://localhost:3000`
4. Open the `https://….trycloudflare.com` address it prints, and start a room there.

### Permanent: a hosting service

Any service that runs Node.js and allows WebSockets (Render, Railway, Fly).

| Setting | Value |
| --- | --- |
| Build command | `cd server && npm ci` |
| Start command | `node server/index.js` |
| Environment | `TRUST_PROXY` = `1` |

Run **one** instance. Rooms live in its memory. There is also a `server/Dockerfile`.

## What is where

| Folder | What it holds |
| --- | --- |
| `web/` | The site. No build step: edit a file, restart the server, reload |
| `web/js/sources.mjs` | **The list of supported sites.** Add one here and the player, guide and security rules all follow |
| `web/css/app.css` | Colours and themes are at the top |
| `server/` | The backend: rooms, sync, security |
| `server/.env.example` | Optional settings |

## Security

- **No API keys.** The site needs none, so there are none to leak. The one optional secret (a relay for tab sharing) stays in `server/.env`.
- **The server cannot read your room.** Names, chat, emoji and video links are encrypted in the browser with a key made from the room code and password.
- **Codes cannot be guessed.** There are about 800 trillion, and wrong guesses are slowed down.
- **Host controls are enforced by the server**, not only hidden in the page.
- **No outside code.** A strict content policy blocks any script that is not from this folder, and only listed sites can be embedded.
- **Nothing is stored.** No database, accounts, cookies or logs. Rooms vanish a few minutes after the last person leaves.

Worth knowing: whoever runs the server also serves the page, so use a server you trust. When someone shares a tab, people in that room could find each other's IP address. `TURN_ONLY` in `.env.example` prevents that.

## Tests

```
cd server && npm test
```
