# Private games

A poker ledger for a weekly home game played online (built for lipoker.com chips at £1 of chips = £1).

- **Players** open their own private link. They see the live game, the leaderboard and who owes what, and can add buy-ins to their own stack. They can't take chips away or change anyone else's numbers.
- **The host** runs everything: deals the game, adds or removes buy-ins, enters cash-outs, settles up and ticks off payments.
- Settle-up works out the fewest payments (or everyone settles with a banker) and gives you a message to paste into Discord.
- Everyone's screen updates within a few seconds.

## How it's hosted

- The pages are served by **GitHub Pages** from this repo.
- Games, players and links are stored in a free **Supabase** database. The site can only reach it through four functions in `supabase/setup.sql`, which check each person's link before doing anything.
- `config.js` holds the database address and its publishable key. Both are meant to be public.
- A daily GitHub Action (`.github/workflows/keep-awake.yml`) pings the database so the free project doesn't pause.

## Links

- The host link and each player's link are in the **Setup** tab (host only).
- Send each player their link privately. **New link** replaces one that has leaked.
- Opening a link signs that device in; after that the plain site address works on it.

## Setting it up again from scratch

1. Create a free Supabase project and run `supabase/setup.sql` in its SQL editor.
2. Put the project URL and publishable key in `config.js`.
3. Turn on GitHub Pages for this repo (Settings → Pages → Deploy from branch → `main`, root).
4. Get the host link with this query in the SQL editor:
   `select admin_key from poker.config;` then open `https://<you>.github.io/<repo>/?k=<that key>`.
