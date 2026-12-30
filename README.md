# Bulk Image to WebP Converter (Verz Design)

Converts every JPG, JPEG and PNG in a folder (and its subfolders), or inside a ZIP file, to WebP.
Everything happens in the browser on the computer you're using: images are never uploaded.

## Web version (no install)

Open the GitHub Pages link in **Chrome or Edge on a computer**, then **Choose folder…**, **Choose ZIP…** or **Choose images…**
(or drop a folder, a ZIP or images on the page). Each person's own computer does the work, and the files are saved on
that computer. Typed/pasted paths and "Open in Explorer" need the local version below.

## Local version

Needs **Node.js** (LTS, from https://nodejs.org) and **Chrome or Edge**. No other install, no internet, no API.

### Start

| File | Who can use it |
|---|---|
| `start.bat` | Only this computer. Opens `http://127.0.0.1:8080`. |
| `start-network.bat` | Also other computers on the same Wi-Fi/office network. The black window shows the address, e.g. `https://192.168.0.124:8443`. |
| `start.sh` | Linux / macOS (`./start.sh --network` for network use). |

Keep the black window open while converting; close it to stop. If a port is busy, the next free one is used.
The first time you use network mode, Windows Firewall asks about Node.js: allow **Private networks**.

### Other devices

- Open the `https://…:8443` address in **Chrome or Edge on a computer**. The first time, Chrome shows
  "Your connection is not private" (the certificate is made locally, not by a public authority):
  click **Advanced → Continue to 192.168.x.x**.
- **Choose folder…** opens that device's own folder window. Its images are converted in its browser and
  saved into `webp` folders on **that device**. Nothing is uploaded to the main computer.
- Other devices can never see or change files on the main computer.
- Phones/tablets: browsers there can't save into folders, so use a computer.
- Optional `"pin"` in `config.json` asks other devices for a PIN before opening the page
  (copy `config.example.json` to `config.json` first; without it the defaults are used).
- The HTTPS certificate is made on this computer the first time network mode starts (in `server/cert`,
  never uploaded), and made again if this computer's network address changes.

## What it does

- Each folder that has images gets its own `webp` folder:
  `products\shirt.jpg` → `products\webp\shirt.webp`, `products\Men\jeans.png` → `products\Men\webp\jeans.webp`.
- File names never change. Original files are only read, never modified or deleted.
- WebP files already in a folder are copied unchanged into its `webp` folder, so the `webp` folder holds every image.
- Resize by width (default 2000 px; "Limit height too" is off by default): no crop, no stretch, no enlarging.
  3000×3000 → 2000×2000, 3000×2000 → 2000×1333, 3000×4500 → 2000×3000, 800×600 stays 800×600.
  Turn on "Limit height too" if very tall images should also be limited (then the image fits inside width × height).
- Quality: slider (default 90%). Images under 300 KB start at 95% (100% would be lossless WebP, which makes JPEGs 3–5× bigger).
- A WebP is never bigger than its original: if it would be, the quality steps down (in 5% steps, not below 50%) until it is no bigger. The report shows the quality used.
- PNG transparency is kept. Camera rotation (EXIF) is applied.
- Same name twice in one folder (`photo.jpg` + `photo.png` / `photo.webp`): one is saved (JPG/PNG before an old WebP), the other is reported as skipped.
- If a WebP already exists: Skip (default, safe to re-run after stopping) or Replace.
- After converting, every image is checked to have a valid WebP; "Try again" re-runs only the missing ones.
- Report on screen (per folder and per image); "Save report to folder" writes a CSV into the top `webp` folder.

## Single images

- **Choose images…**, drag JPG/PNG files onto the page, or paste a copied image with Ctrl+V.
- One image is saved as `photo.webp`. Several images are saved together as `images-webp.zip`.
- Chrome asks where to save when you press Convert (other browsers download it). The same size and
  quality settings are used, and the originals are only read.

## ZIP files

- **Choose ZIP…**, drop a `.zip` on the page, or (local version) paste the path of a `.zip`.
- The images inside are converted and saved as a **new ZIP** next to it: `photos.zip` → `photos-webp.zip`.
  Inside it, each folder that had images gets its own `webp` folder, as with folders. The original ZIP is only read.
- In the browser, Chrome asks where to save `photos-webp.zip` when you press Convert (other browsers download it).
  With a pasted path, it is saved in the same folder as the original ZIP.
- Password-protected ZIPs and unusual compression methods are reported as failed; `__MACOSX` files are ignored.

## Folder selection

- **Choose folder…** opens the browser's folder window on the device you're using. Chrome asks once to
  "edit files" in that folder: allow it, so the `webp` folders can be saved.
- **Paste path** (main computer only) or Ctrl+V: quotes from Explorer's "Copy as path", `file:///` links, `%20`, forward slashes and
  file paths (uses the file's folder) are cleaned automatically.

## How it works

`server/server.js` (Node, no packages) reads originals and writes `.webp` files only inside `webp` folders,
via a temp file + rename. The browser decodes, resizes and encodes in Web Workers (`js/worker.js`), a few images
at a time, so thousands of images don't fill memory.

- `index.html`, `css/`, `js/` — interface (`js/zip.js` reads and writes ZIP files, `js/zip-backend.js` runs ZIP mode, `js/files-backend.js` runs single-image mode)
- `server/server.js` — local engine
- `tools/pick-folder.ps1` — Windows folder window
