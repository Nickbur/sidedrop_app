<p align="center">
  <img src="public/favicon.png" width="88" height="88" alt="Sidedrop">
</p>

<h1 align="center">Sidedrop</h1>

<p align="center">
  <strong>Your files, straight to your other device.</strong><br>
  Send files, folders and text from one browser to another, with no app and no account.
</p>

<p align="center">
  <a href="https://sidedrop.burakov.net"><strong>Open Sidedrop</strong></a>
  &nbsp;/&nbsp;
  <a href="https://docs.burakov.net/sidedrop">User guide</a>
</p>

<p align="center">
  <img src="docs/screenshots/transfers-light.png" width="900" alt="Sidedrop with two devices connected: the drop zone and a table of files moving in both directions">
</p>

<p align="center"><sub>Every transfer shows its progress, speed and time left.</sub></p>

## Why Sidedrop

Sidedrop is one web page that you open on both devices. Pair them with a QR code, a link or a six-character code, then drop in files, whole folders or a piece of text. The data goes from one browser to the other over an encrypted WebRTC channel while you watch it move.

It runs in the browser on a laptop, phone or tablet, so there's no install and no sign-up. Files travel directly between the two devices. When a network blocks the direct path, they pass through a relay that forwards encrypted data and keeps no copy. Sidedrop sets no size limit of its own.

It's free and open source under the MIT license.

## A closer look

### Pairing

<p align="center"><img src="docs/screenshots/pairing-light.png" width="900" alt="The pairing screen with a QR code, a share link and a short code"></p>

Open Sidedrop on the first device and scan the QR code with the second. You can also open the share link there, or type the code. A room holds two devices, and the drop zone accepts files once the second one joins.

### On a phone

<p align="center"><img src="docs/screenshots/phone-light.png" width="300" alt="Sidedrop on a phone, with a large video arriving and files going the other way"></p>

The layout fits a phone, and scanning the QR code saves typing a URL on a small keyboard. Received files are saved through the browser, so they land wherever it keeps downloads. Keep the page in the foreground during a big transfer, because mobile browsers pause background tabs.

### Themes and languages

<p align="center"><img src="docs/screenshots/transfers-dark.png" width="820" alt="The transfer table in the dark theme"></p>

Sidedrop starts in your system theme and remembers a change. The interface is in English and Russian.

## What it does

- Sends files and whole folders, keeping the paths inside a folder.
- Sends a password, a link or a note as text, which the other side can copy or save.
- Lists each item with its direction, size, progress, speed, time left and status. You can cancel a transfer or clear the finished ones.
- Saves files one at a time, or all at once with **Save all**. Desktop Chrome and Edge ask where to put them. Browsers without that dialog download each file, and **Save all** gives you a zip.
- Reconnects after a dropped connection and carries on from what the other device already has.
- Writes incoming files to disk where the browser offers private file storage (OPFS). Otherwise it keeps them in memory and says so on the page.

## How it works

1. Open Sidedrop on both devices.
2. Pair them with the QR code, the share link or the short code.
3. Drop files, a folder or text on either side.

A small signaling server introduces the two browsers. They use public STUN servers from Google to learn their network addresses, and the signaling server hands out short-lived credentials for a TURN relay in case a direct path fails. The transfer runs over a WebRTC data channel encrypted with DTLS. File contents, names and sizes travel only on that channel.

> **Both tabs have to stay open.** Closing or reloading either one ends the session, and an unfinished transfer can't be picked up later.

## Privacy

- Files go over an encrypted channel between the two browsers. No server stores them.
- The signaling server sees each device's IP address, the room and its code, and the connection setup messages. It never receives file contents, names or sizes.
- Google's STUN servers see each device's IP address.
- A relay, when one is needed, forwards encrypted data it can't read.
- There are no accounts, analytics or advertising trackers.
- Received files wait in your browser's storage until you save them. If you close the tab before saving, Sidedrop deletes them the next time you open it in that browser.

The [privacy notes](https://burakov.net/projects/sidedrop/privacy/) and [terms](https://burakov.net/projects/sidedrop/terms/) have the details.

## Run it yourself

This repository holds the web app. You need **Node.js 24.16 or newer**.

```bash
git clone https://github.com/Nickbur/sidedrop_app.git
cd sidedrop_app
npm install
npm run switch_to_dev
npm run serve
```

The app opens at `http://localhost:8103`. `VITE_API_URL` points it at a signaling server (`http://localhost:3000` in development), and the app connects to the WebSocket at `/v1/signaling/ws`.

> **The signaling server is not in this repository.** The one behind sidedrop.burakov.net is a separate service that refuses browser connections from other sites. To pair two devices you need a server that exchanges the same messages as [`src/core/signaling.ts`](src/core/signaling.ts). Without one the interface runs, but nothing connects.

To build:

```bash
npm run build
```

The build checks formatting, lint and types, runs the tests with their coverage thresholds, then writes `dist/`. Set `VITE_API_URL` first, because its value is fixed into the files. Serve `dist/` over HTTPS and fall back to `index.html`, so that room links (`/r/...`) open.

More in [Run from source](https://docs.burakov.net/sidedrop/run-from-source).

## FAQ

**Do both devices need to stay open?**

Yes, for the whole transfer.

**Is there a file size limit?**

Sidedrop sets none. Where the browser writes to disk, the ceiling is your free space and the browser's storage quota. Where it can't, a file has to fit in memory. Without a folder dialog, **Save all** also builds its zip in memory, so save very large files one by one there.

**Does it work on phones?**

Yes, in a current mobile browser. Large files depend on the phone's memory and storage.

**What happens if the connection drops?**

Sidedrop reconnects by itself and continues the transfer, provided both tabs are still open. The status reads **Reconnecting** in the meantime.

**Can I send to more than one device?**

No. A room connects two devices, so start a new room for a third.

**Can I run my own copy?**

The web app is MIT-licensed, and you'll need your own signaling server. See [Run it yourself](#run-it-yourself).

## Under the hood

Sidedrop is a single-page app, and everything that touches your files runs in the browser.

- Vue 3, TypeScript, Vite, Pinia, vue-router and vue-i18n
- WebRTC data channels, set up over a WebSocket, with a TURN relay as the fallback
- The Origin Private File System where available, memory elsewhere
- `fflate` for the **Save all** zip
- Vitest, Prettier, ESLint and `vue-tsc`, all run by the build

## Contributing

Report bugs and ideas in [GitHub issues](https://github.com/Nickbur/sidedrop_app/issues), and security issues [privately](https://github.com/Nickbur/sidedrop_app/security/advisories/new): [SECURITY.md](SECURITY.md) says what happens then. For a pull request, run `npm run build` first. `npm run fix` formats the code and applies lint fixes.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/) (`type(scope): subject`), and a hook checks them. A pre-commit hook rejects stray files, files over 2 MB and merge conflict markers, then runs ESLint and Prettier on what you staged. Contributions are accepted under the MIT license.

## License

[MIT](LICENSE)

<p align="center">
  <sub>Made by <a href="https://burakov.net">burakov</a> / <a href="https://sidedrop.burakov.net">Live app</a> / <a href="https://docs.burakov.net/sidedrop">User guide</a> / <a href="https://github.com/Nickbur/sidedrop_app/issues">Issues</a></sub>
</p>
