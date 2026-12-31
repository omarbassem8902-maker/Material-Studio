MATERIAL STUDIO – CLIENT REVIEW (CLOUDFLARE WORKERS)

What is included:
- Standalone Material Board PDF export with a project cover, numbered material grid, and no editor controls in the PDF.
- Share with Client and Client Reviews inside the Windows application.
- Independent review copies; the designer's original project is not changed.
- A public client portal hosted on a free Cloudflare workers.dev address.
- Cloudflare Worker API with D1 database storage.
- Private owner API key authentication; clients only receive token-based review links.
- Client edits to material names and colors, plus a note to the designer.
- Review comparison, rejection, and acceptance as a separate project file.

First-time setup:
1. Follow cloudflare-worker/SETUP-EN.txt to create a free Cloudflare account, D1 database, Worker secret, and deploy the service.
2. In Material Studio, click Share with Client and enter the deployed workers.dev URL and private Owner API key.
3. Click Save and Test Connection, then create a client review link.

Security:
- Never share the Owner API key. It is not included in client links.
- Keep the D1 database and Cloudflare account secure.
- Anyone with a client review link can access that review; send links only to the intended client.
- Accepting a review creates a separate .mstudio project file and does not overwrite the original.

Current scope:
- Client portal supports editing material names and colors and submitting notes.
- Image replacement and granular per-item approval are not implemented in this version.
