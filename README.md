# Photo Cleanup

Clears out Google Photos: finds duplicates, old screenshots, receipts and bad shots, and lets you swipe through whatever needs a decision.

Google's official API can't read or delete an existing library, so this has two parts:

- **The app** (`docs/`): scanning, sorting and swiping. Runs on GitHub Pages or inside the extension.
- **The Chrome extension** (also loaded from `docs/`): works through your signed-in Google Photos tab and does the trashing.

## Set up

1. Download `photo-cleanup.zip` from the [latest release](https://github.com/bingsubandit/photo-cleanup/releases/latest) and unzip it.
2. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick the unzipped `photo-cleanup` folder.
3. Open [Google Photos](https://photos.google.com) and sign in.
4. Click the extension's icon to open the app, then **Connect** and **Scan**.

**Updating:** replace the files in that same folder with the new ones, then press the reload arrow on the extension's card in `chrome://extensions`. Don't remove the extension, because that deletes your scan and decisions.

To use the website instead, turn on GitHub Pages: Settings > Pages > Deploy from a branch > `main`, folder `/docs`. It is then at <https://bingsubandit.github.io/photo-cleanup/>, and `?demo` shows it with made-up photos. The website is public even if this repository is private, but it holds no photos. The website and the extension's own copy keep separate scans, so stick to one.

## What keeps photos safe

- Photos only go to trash. Nothing here empties it.
- Every batch needs a click in the extension's own window. The web page can't trash anything itself.
- The first batch stops at 10 photos, so you can check the result.
- Only one kind is trashed without a decision per photo, once you approve a sample: copies of an equal or better original. Unless the name and time or the exact file size already match, the two pictures are compared in detail first. Edits, crops, changed text and shots taken seconds apart still go to you.
- Favourites, photos in shared albums, and possible IDs, warranties or tax papers are never in that group.
- A kept copy joins the albums of the copy it replaces.
- A photo counts as trashed only once it shows up in Google's trash. **History** restores a batch.

## Good to know

- It relies on Google Photos' undocumented web interface. Google can change it at any time, and automated use may conflict with its terms.
- Trashing also removes photos from phones that sync with the account.
- Receipts, memes and documents are found with English searches in Google Photos, so expect some misses.
- Scan results stay in your browser. Pictures are fetched from Google and nowhere else.
- Any page on `bingsubandit.github.io` could ask the extension to read photos, though not to trash them. Only publish pages there that you trust.

## Development

Plain JavaScript, no build step.

```bash
npm start
npm test
npm run test:e2e
npm run package
```

`npm run package` writes the release file, `dist/photo-cleanup.zip`.

The end-to-end test needs Playwright with Chromium. It loads the real extension against a fake Google Photos.
