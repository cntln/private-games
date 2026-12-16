# Private games

A poker ledger for a weekly home game played online (built for lipoker.com chips at $1 = £1).

- **Players** open their own private link. They can see the live game, the leaderboard and who owes what, and add buy-ins to their own stack. They can't take chips away.
- **The host** (admin) runs everything: deals the game, adds or removes buy-ins, enters cash-outs, settles up and ticks off payments.
- Settle-up works out the fewest payments, or everyone settles with a banker, and gives you a message to paste into Discord.
- Everyone sees changes live.

No dependencies: it's one Node.js file plus a folder of web pages.

## Run it on Windows

1. Install Node.js once (LTS): `winget install OpenJS.NodeJS.LTS`, or from https://nodejs.org
2. Optional, so friends can reach it over the internet: `winget install --id Cloudflare.cloudflared`
3. Double-click **start.bat**. Your browser opens signed in as host.

Leave the window open while you play. Press Ctrl+C in it to stop.

With cloudflared installed, the window shows an internet address like `https://something.trycloudflare.com`. That address is new each time you start the site, so after a restart, send everyone their link again from the **Setup** tab.

## Run it anywhere else

```
node server.js --open           # this computer only
node server.js --open --share   # also gives an internet address (needs cloudflared)
```

Settings, all optional: `PORT` (default 8080), `HOST` (default 127.0.0.1; use 0.0.0.0 to allow other devices on your Wi-Fi), `DATA_DIR` (default ./data), `PUBLIC_URL` (if you put it behind your own domain).

## Links and sign-in

- Your host link is printed in the window when the site starts, and saved in `data/ADMIN-LINK.txt`. Keep it private.
- Each player's link is in **Setup → Send each friend their link**. Send it to them privately. **New link** replaces a player's link if it leaks.
- Lost your host link? Run `node server.js --reset-admin` to make a new one.

## Your data

Everything is saved in `data/db.json` on the host's computer, with a daily copy in `data/backups/`. The `data` folder is never uploaded to GitHub.

## A permanent address

The free trycloudflare address changes every restart. For one that stays the same, use a named Cloudflare Tunnel with your own domain, or Tailscale Funnel, and set `PUBLIC_URL` to that address.
