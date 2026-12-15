# Release rules

Pushing `main` deploys the live site.

- **Always bump the version** in the commit that goes to `main`: `npm version patch --no-git-tag-version`
  (`minor` for a large new feature). Commit `package.json` and `package-lock.json` with the change.
  The version shows under Sign out in the side menu.
- **Updates are soft by default:** open tabs show a Refresh button. Do not run `npm run urgent`.
- **Urgent only when the user says the update is urgent:** run `npm run urgent` and commit
  `urgent-update.json` with the change. Open tabs then refresh on their own after a 30 second countdown.
