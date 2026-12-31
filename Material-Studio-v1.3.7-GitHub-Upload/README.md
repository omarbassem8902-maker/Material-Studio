# Material Studio

Electron desktop application for creating and presenting architectural material boards.

## Included

- Electron desktop application (`main.js`, `preload.js`, `app/`)
- Windows installer configuration (`npm run dist`)
- Optional Cloudflare Worker client-review service (`cloudflare-worker/`)
- Version and change notes (`FIXES-*.txt`, `RELEASE-NOTES-v1.3.7.txt`)

## Requirements

- Windows 10/11 (for the packaged Windows application)
- Node.js LTS and npm
- Internet connection for configured AI and optional client-review services

## Run from source

```bash
npm install
npm start
```

## Build Windows installer

```bash
npm run dist
```

The installer output is written to the `release/` directory.

## Optional client-review service

See `cloudflare-worker/SETUP-EN.txt` for deployment instructions. Keep the Cloudflare owner API key private; never commit secrets or paste them into issue reports.

## AI integration status

This v1.3.7 source snapshot contains the Gemini Developer API integration described in the release notes. ChatGPT sign-in (Sign in with ChatGPT for Open-Source Apps) is not included in this snapshot. A ChatGPT account connection to GitHub does not automatically authenticate the desktop application.

## License

No open-source license has been selected in this source snapshot. The package metadata currently marks the application as `UNLICENSED`. Choose and add a license before granting others permission to reuse, modify, or redistribute the code.
