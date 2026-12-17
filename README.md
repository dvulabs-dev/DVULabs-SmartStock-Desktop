# DVULabs-SmartStock-Desktop

SmartStock for Windows. Everything runs on the user's PC and works without internet:
an embedded PostgreSQL database, the NestJS API and the Next.js app, all started by Electron.
The AI assistant is the only feature that needs internet.

## Where the data lives

`%APPDATA%\SmartStock\`

| Item | Folder / file |
| --- | --- |
| Database | `pgdata\` |
| Brand images | `media\` |
| Logs | `logs\` |
| Automatic daily backups (last 7) | `backups\` |
| Generated passwords and keys | `secrets.json` (keep it with any backup) |

The web version and the desktop version do **not** share data.

## Differences from the web version

No account, no login and no trial. All of this is done in this folder; the backend and frontend are unchanged.

- `src/local-owner.js` signs the local owner in and keeps the subscription on the top package with no end date.
- `src/pin.js`: an optional PIN, created from **File > PIN lock…**. It locks the app but does not encrypt the data.
- `src/main.js` hides the Subscription, Team and Sign out controls.
- Closing the window keeps SmartStock running by the clock, so it reopens at once (and locks, if there is a PIN). Quit from that icon.
  While it is hidden, a missing daily backup is taken by restarting the services without touching the page.

## Releasing an update

Installed apps look for a newer GitHub release at start and every 6 hours, and show **Update software** when there is one.

1. Raise `version` in `package.json`, then `npm run dist`.
2. Create a GitHub release tagged `v<version>` (published, not a draft or pre-release).
3. Attach the three files from `release/`: `SmartStock-Setup-<version>.exe`, its `.blockmap` and `latest.yml`.

## Local ports

The app uses `127.0.0.1` only (nothing is exposed to the network): app `38600`, API `38601`, database `38602`.
These are fixed because the frontend build bakes the API address in.

## Build

The three repos must sit side by side (`DVULabs-SmartStock-Backend`, `-Frontend`, `-Desktop`),
or set `BACKEND_DIR` / `FRONTEND_DIR`.

```
npm install
npm run stage      # builds backend + frontend into stage/
npm start          # run the desktop app from source (uses stage/)
npm run dist       # stage + Windows installer in release/
npm run dist:only  # installer only, reusing stage/
npm run icon       # rebuild build/icon.ico from build/icon.png
```

`npm run stage` runs `npm run build` in the frontend repo, which replaces its `.next` folder.

## Backup and restore

File menu: **Back up data…** copies the database and images to a folder you choose.
**Restore from backup…** replaces the current data; the old data is kept in `before-restore-…`.
