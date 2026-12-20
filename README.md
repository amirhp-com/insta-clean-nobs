# Insta Clean NoBS

[![CI](https://github.com/amirhp-com/insta-clean-nobs/actions/workflows/ci.yml/badge.svg)](https://github.com/amirhp-com/insta-clean-nobs/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-8b5cf6.svg)](LICENSE)

**Clean ghost followers. No server. No BS.**

Insta Clean NoBS is an open-source userscript that runs inside instagram.com in your own browser. It finds ghost followers (inactive, fake or never-engaging accounts), shows you why each one was flagged, and removes the ones you approve at a pace that tries not to upset Instagram.

Site, install guide and report viewer: <https://amirhp-com.github.io/insta-clean-nobs/>

| Review | Queue | Report |
| :---: | :---: | :---: |
| <img src="site/img/screen-review.png" width="220" alt="Review list"> | <img src="site/img/screen-queue.png" width="220" alt="Queue"> | <img src="site/img/screen-report.png" width="220" alt="Report"> |

## Install

Follow the [step-by-step guide](https://amirhp-com.github.io/insta-clean-nobs/guide.html). It covers iPhone, Android and desktop.

Userscript URL (any userscript manager):

```
https://amirhp-com.github.io/insta-clean-nobs/insta-clean-nobs.user.js
```

| Device | What you need |
| --- | --- |
| iPhone / iPad | Safari and the free [Userscripts](https://apps.apple.com/app/userscripts/id1463298887) app |
| Android | Firefox or Edge with the Tampermonkey add-on |
| Desktop | Tampermonkey or Violentmonkey, or the browser extension zip from [Releases](https://github.com/amirhp-com/insta-clean-nobs/releases) |

The extension zip: Chrome or Edge, open `chrome://extensions`, turn on Developer mode, Load unpacked. Firefox, open `about:debugging`, Load Temporary Add-on.

## How it works

1. **Scan.** Fetches your followers and following once and caches them. Then it reads engagement: who liked or commented on your recent posts, who viewed your stories, who you message. Only accounts that still look suspicious get a deep profile check (posts, followers and following, last post).
2. **Review.** Each account gets a ghost score with reason chips. Mutuals, verified accounts, engaged accounts, DM contacts and your keep-list are protected. You filter (bot-like names, no name, no photo, follower, following and post counts, years without a post), group by score or counts, search, and tick who goes, a whole group or everything shown at once; clicking a row ticks it, clicking the picture or name opens the profile in a new tab.
3. **Clean on a schedule.** Pick a speed (Safe, Balanced, Fast, Max or your own numbers), one for removing and unfollowing and one for the deep check, and change it at any time. Removals run with random gaps, batch pauses, daily caps and active hours. The queue pauses itself when Instagram pushes back, checks for silent blocks, supports a dry run and resumes after a page reload. The final report (HTML or CSV) has an undo per account.

Extras: a Telegram bot (live progress message, `/live` `/status` `/pause` `/resume` `/stop` `/list`, added to the bot menu automatically, final report file), browser notifications, a Meta "Download your information" import for exact follower-since dates, and a JSON backup.

## Privacy

- It runs in your tab, with your own logged-in session and your own IP.
- Data is stored in IndexedDB in your browser.
- The only other place data goes is your own Telegram bot, and only if you enable it.
- No server, no analytics, no password sharing. The code is here to read.

## Why a userscript

- The official Graph API works only for Business and Creator accounts, returns a follower count rather than the list, and has no remove, unfollow or block. Basic Display was shut down in December 2024.
- A standalone web app on another domain cannot talk to instagram.com: CORS blocks it and the session cookie is HttpOnly.

## Risks and limits

Read this before you use it.

- Automation is against Instagram's terms. Slow pacing lowers the risk of action blocks, verification prompts or account restrictions. It cannot remove it.
- Start with a dry run, then a few hand-picked removals.
- It is slow on purpose. For 12K followers: lists about an hour, deep check 3 to 6 days, removing 3 to 5K at 150 to 300 per day about 2 to 4 weeks. Faster speeds shorten that and raise the risk of being limited.
- The tab must stay open. iPhone pauses background tabs, so run long jobs on a computer and control them from Telegram.
- Keep your VPN on one server while a run is active.
- Removed followers cannot be restored. Undo means you follow them.
- Instagram retires addresses its website no longer uses. When a part of the engagement scan (likes, story viewers, DM threads) can't be read, the scan goes on and tells you what is missing.
- The date of the last story is not available. Private accounts you do not follow hide their last post date.

## FAQ

**Does it need my password?** No. It reuses the session you are already signed in with.

**Can I see a report without installing?** Yes, the [report viewer](https://amirhp-com.github.io/insta-clean-nobs/viewer.html) opens an exported report or backup locally. Nothing is uploaded.

**Telegram setup?** In Telegram message @BotFather, send `/newbot`, copy the token, paste it in the app Settings, open your bot and press Start, then use Detect chat and send a test message.

**Exact follower dates?** Accounts Center, Your information and permissions, Download your information, Some of your information, Followers and following, format JSON, date range All time. It arrives by email in some hours. Import the zip in Settings.

## Development

Node 20 or newer.

```sh
npm i
npm run mock        # local mock of the Instagram endpoints
npm run dev         # dev page against the mock
npm test            # unit tests
npm run typecheck
npm run build       # dist/insta-clean-nobs.user.js
npm run build:ext   # browser extension zips in dist/
```

Pushing to `main` runs CI and publishes `site/` plus the built userscript to GitHub Pages. Pushing a `v*` tag builds a release with the userscript and both extension zips.

The PNG icons are rendered from `assets/icon.svg` with `node scripts/icons.mjs` (needs Chrome installed; set `CHROME` to point at a custom path).

### Project structure

```
src/          app source (scan, score, queue, notify, report, store, ui)
tests/        unit tests
mock/ dev/    mock server and dev page
site/         GitHub Pages site: landing page, install guide, report viewer, PWA files
extension/    MV3 wrapper: manifest, background worker, build script
assets/       master icon
scripts/      icon renderer
.github/      CI, Pages and release workflows
```

## License

[MIT](LICENSE), 2026 AmirhpCom.

## Disclaimer

Insta Clean NoBS is an independent project. It is not affiliated with, endorsed by or connected to Instagram or Meta. Use it at your own risk.
