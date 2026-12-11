# OpenBaya on an LG TV (webOS)

TV mode is a page on the hub: `https://<your hub>/tv`. Two ways to open it.

## 1. Browser bookmark (no install)

1. On the TV open **Web Browser**, go to `https://<your hub>/tv` and bookmark it.
2. The TV shows a 6-digit code. On a paired phone: **Family → + Add a TV**, type the code.
3. Within a few seconds the TV shows today. Left/right on the remote switches Today, Tomorrow, Week and Coming up; Back returns to Today.

## 2. Dev-mode app (opens straight to TV mode, #22)

1. On the TV install **Developer Mode** from the LG Content Store, sign in with a free LG developer account and turn Dev Mode on. Note the TV's IP and passphrase.
2. On a computer: `npm install -g @webos-tools/cli`
3. Edit `index.html` here: set `HUB` to your hub's address.
4. Package and install:
   ```
   ares-setup-device            # add the TV: its IP, port 9922, user prisoner
   ares-novacom --device tv --getkey   # enter the passphrase shown on the TV
   ares-package tv/webos
   ares-install --device tv org.openbaya.tv_0.1.0_all.ipk
   ```
5. OpenBaya appears in the TV's app list. Pin it to the launcher so it's one press from Home.

Dev Mode sessions expire (LG shows the time left in the Developer Mode app; extend it there). If the app disappears, re-enable Dev Mode and install again; pairing is kept because it lives in the hub, not the app.

## Recording remote key codes (#82)

Open `https://<your hub>/tv?keys` on the TV. Each key you press shows its code in the corner. Press up, down, left, right, OK and Back, and add the numbers to `docs/spikes/lg-webos.md`.
