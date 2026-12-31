# Material Studio Cloud Review – Cloudflare Workers

A Cloudflare Workers + D1 implementation for Material Studio client reviews. The public review portal is served from the same `workers.dev` Worker as its API.

See `SETUP-EN.txt` for the Windows deployment guide. Configure the D1 binding and database ID in `wrangler.toml`, apply `schema.sql`, set the `OWNER_API_KEY` Worker secret, then deploy with Wrangler.
