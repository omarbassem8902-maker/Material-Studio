# Material Studio

Electron desktop application for creating, organizing, and presenting architectural material boards.

## Version 1.4.0

### AI providers
- **Assistant chat and project commands:** Sign in with ChatGPT for open-source, locally run apps. Eligible accounts can authorize use of their ChatGPT plan for supported Responses API requests.
- **Render/image editing:** Gemini Image remains a separate provider and still requires a Gemini API key. ChatGPT sign-in does not itself provide image editing.
- OAuth credentials are stored encrypted with Electron `safeStorage` in the main process. Access tokens are never exposed to the renderer.

### Run from source
Requirements: Windows 10/11, Node.js LTS, and npm.

```bash
npm install
npm start
```

Build the Windows installer:

```bash
npm run dist
```

The installer is written to `release/`.

### First ChatGPT connection
1. Open Material Studio and open AI Assistant settings.
2. Choose **Continue with ChatGPT**.
3. Complete sign-in in the system browser and approve **Use your ChatGPT plan** if you want the assistant to use plan usage.
4. Return to Material Studio. The app checks the granted `chatgpt.tokens.use.direct` scope before enabling assistant requests.

The integration uses the documented open-source dynamic registration flow; it does not require an OpenAI API key or client secret. Availability and usage depend on OpenAI eligibility, account plan, regional availability, and limits. The app does not access ChatGPT conversations or memories.

### Optional client review
See `cloudflare-worker/SETUP-EN.txt` for Cloudflare Worker and D1 setup. Keep the owner API key private.

### Project data and privacy
Project context and recent assistant messages are sent to the selected AI provider only when a request is made. Do not send confidential project material unless you are comfortable sharing it with that provider. Gemini credentials and ChatGPT credentials are stored locally and are not part of the repository.

### Licensing
The source package currently has no selected project license (`UNLICENSED`). Public visibility on GitHub does not by itself grant permission to reuse, modify, or redistribute the code.
