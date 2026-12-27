# Daily games

A board of daily puzzle games with its own web address, streaks, syncing and a daily browser notification.

## Put it online (free, no card needed)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Toothless10123/daily-games)

Press the button, sign in and choose Deploy. Or do it from a terminal:

1. Install Node.js (the LTS version) from https://nodejs.org
2. Make a free account at https://dash.cloudflare.com/sign-up
3. Open a terminal in this folder and run these one at a time:

       npm install
       npx wrangler login
       npx wrangler deploy

4. The first time, it asks you to choose a workers.dev name. Your address is then
   https://daily-games.YOUR-NAME.workers.dev, and it is printed at the end.

Open that address, press "Notify me", choose a time and press "Send a test".

## Good to know

- Stay on the Workers Free plan. If you ever pass its daily limits, requests fail until the next day; you are not charged.
- iPhone and iPad only allow notifications after Share > Add to Home Screen.
- Ticks are kept in each browser. "Use on another device" links two browsers together.
- Up to 40 devices can turn on notifications.
- Add or change games in public/games.js, then run `npx wrangler deploy` again.
- The site is public to anyone who has the address, but each visitor sees their own ticks.
- Searching for it on Google may not find it for weeks, if at all. Type the address or bookmark it.
