# Hood Niggaz 3

An online party game for up to 10 people, each on their own device. Every round has 10 players: bots
take any seat nobody is in, so you can play alone or with nine friends.

Five glass pipes sit glowing at spots round a big candy arena: ramps, towers, bridges, pillars to
dodge round, bounce pads, and two warp pipes that shoot you across the map. Nobody starts with one.
Race to grab a pipe, then keep it: touch anyone carrying a pipe (they trail smoke, so you can spot
them) and it's yours. Shots freeze people for a second, so you can freeze a holder to catch them or
freeze a thief to get away. Whoever held a pipe the longest in total when the two minutes run out wins.

Then the winner takes a ride. Everybody else stays on the sidewalk.

- `server.js` serves the game at `/`, the songs at `/music/`, and relays online rooms at `/ws`. It
  has no dependencies.
- `public/index.html` is the whole game.
- `public/music/` holds the soundtrack once it's added: a menu theme, match tracks, and the song for
  the end of the round. Until then the game runs without music.
- `render.yaml` tells Render how to run it on the free plan.

## Put it online (one time)

1. In the Render dashboard choose **New → Blueprint**, connect your GitHub account if asked, pick the
   `HoodNiggaz3` repo, and choose **Apply**. Render reads `render.yaml` and creates a free web service
   called `hood-niggaz-3`.
2. When the deploy finishes, Render shows a link like `https://hood-niggaz-3-xxxx.onrender.com`.
   That's the game. Send it to friends.

Every push to `main` redeploys automatically in a minute or two. Anyone in a match at that moment gets
disconnected.

## Playing

1. Open the link and choose **Create a room**. You'll get a four-letter code.
2. Friends open the same link, type the code and press **Join**. A room seats 10 people; every empty
   seat is a bot.
3. Press **Ready** (Enter, or A on a controller). As soon as anyone is ready, a 60-second countdown
   starts, and the round begins when it hits zero. Anyone not ready by then watches that round.
4. To start sooner, every person in the room presses **Skip countdown** (K, or Y on a controller).
   Alone, that's just you.
5. If someone leaves in the middle of a round, a bot takes over their player.

The person who created the room keeps it running, so if they leave, the room closes. Nobody needs a
Claude or Render account to play.

| | Keyboard | Controller |
|---|---|---|
| Move | WASD or arrows | Left stick |
| Jump | Space | A |
| Dive | Shift | X |
| Grab (slows someone down) | E | B |
| Shoot (freezes for a second) | Q or click | RT |
| Smoke it (holding a pipe: a 2-second burst of speed, every 10 seconds) | C | Y |
| Aim / look | Mouse | Right stick, LT to zoom |

## Good to know

- **First load can take about a minute.** On the free plan Render puts the server to sleep after 15
  minutes with nobody connected. The first visit wakes it up.
- **Limits.** Up to 14 connections per room (10 players plus a few waiting for a seat). Render's free
  plan includes 750 hours a month per workspace, shared across all your services.

## Testing without a browser

- `node tools/netsim.js public/index.html` runs up to 13 copies of the game headless (a stand-in for
  three.js and the page) joined to a pretend online room. It walks through ready-up, the countdown,
  the skip vote, full rounds with 3 people, with someone leaving halfway, alone with 9 bots, and with
  10 people, plus the drive-by ending, and reports any failed check or runtime error. It can't show
  what the game looks like.
- `node tools/sim.js public/index.html` just boots one copy and runs the lobby for a while, as a
  quick crash check.
