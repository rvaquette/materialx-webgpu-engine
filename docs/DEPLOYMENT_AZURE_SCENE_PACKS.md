# GitHub Pages and Azure scene packs

The Pages artifact contains the application only. Scene sources, compiled scene payloads, and example scene assets are stored in Azure Blob Storage and loaded directly by the browser. You upload the packs yourself; GitHub Actions has no Azure write credentials or permissions.

## Azure setup

The storage account can remain configured for static website hosting. Use the Blob service endpoint for the scene packs, not the static website endpoint: Azure static website hosting does not support CORS, while the Blob endpoint supports the CORS policy required for browser fetches. The existing `$web` container can hold the pack.

1. Use the existing `$web` container or create a separate Blob container. For the Blob endpoint, enable anonymous **blob** read access on the selected container and ensure the storage account permits public blob access. This setting does not change the static website endpoint's anonymous read behavior. Do not grant anonymous container listing or write access.
2. In the Azure portal, open the storage account, then **Settings > Resource sharing (CORS) > Blob service**. Add a rule:
   - Allowed origins: the exact origin of the deployed Pages site, for example `https://rvaquette.github.io`.
   - Allowed methods: `GET`, `HEAD`, and `OPTIONS`.
   - Allowed headers: `*`.
   - Exposed headers: `*`.
   - Max age: `3600`.
3. Add these GitHub Actions **variables** (not secrets):
   - `SCENE_ASSET_BASE_URL`: the public Blob URL for the container, for example `https://<account>.blob.core.windows.net/$web`; omit a trailing slash. Do not use the `*.web.core.windows.net` static website URL.
   - `PAGES_ORIGIN`: the exact origin allowed by the CORS rule, without a path.

No Entra app registration, federated credential, or Azure write role for GitHub is required. You need your own permission to upload files to the container.

## Deployment flow

The container holds a single pack, served directly at `SCENE_ASSET_BASE_URL` (`<container>/scenes/...`, `<container>/examples/scenes/...`). No version path and no marker file. From the repository root:

```powershell
git lfs pull --include="scenes/**,examples/scenes/**"
npm run deploy:scenes            # uploads only new or changed files (account key)
npm run deploy:scenes -- --delete   # also removes remote files deleted locally
```

The script validates the LFS-hydrated pack, then runs `az storage blob sync` for `scenes\` and `examples\scenes\`. Account and container come from `SCENE_ASSET_BASE_URL` (or `--account`/`--container`); `--auth-mode login` needs the *Storage Blob Data Contributor* role; the default `key` reads the account key with `az storage account keys list`, unless `AZURE_STORAGE_KEY` (or a connection string) is already set in the environment, which is the way to go when the account is in another subscription. Use `--dry-run` to preview. `sync` relies on azcopy, which `az` downloads on first use; if that download is blocked (network/proxy), install azcopy 10.13.0 manually into `%USERPROFILE%\.azcopy` or use `--method upload`, which re-uploads everything without azcopy.

The Pages workflow only checks that a reference scene is publicly readable with the CORS header; it performs no Azure login or upload. Deploy scene changes first, then push. The packaging script omits `dist/scenes` and fails if the remaining Pages artifact exceeds 950 MiB.
After building, the workflow tests library colorspace preservation against the packaged minimal MaterialX Core, not the full development module. Keep its element bindings in sync with the library loader; the UI smoke test alone does not detect library initialization failures reported as viewer messages.

Because the pack is replaced in place, browsers may cache updated files for a while; set a short `Cache-Control` on the container if that matters.
## Remote rendering and grid workers

The static package records the pack URL in `dist/scene-assets.json`.
Copy this file with the rest of `dist/` to render servers. The remote renderer
automatically downloads textures, OBJ/MTL, GLB/glTF and other scene assets from
that pack into a persistent local cache. No Azure write permissions or browser
CORS rule for each worker are needed: the server performs public read-only
downloads and supplies the bytes to the isolated browser.

For older builds, explicitly configure `--asset-base-url` or
`MX_REMOTE_ASSET_BASE_URL`. See [remote rendering](REMOTE_RENDER.md#ressources-azure-et-cache-local)
for the allowed paths, cache limits and error reporting.

## Local viewer with Azure scenes

The local Vite server defaults to local scene files. To use the same Azure pack,
set `VITE_SCENE_ASSET_BASE_URL` to the pack URL before starting
Vite, or set it in an untracked `.env.local` file, then restart the server.
The value is the container URL. The Blob CORS rule must also allow the local viewer's exact
origin, for example `http://127.0.0.1:5173`.

For a PowerShell session, using the deployed pack:

```powershell
$env:VITE_SCENE_ASSET_BASE_URL = 'https://<account>.blob.core.windows.net/<container>'
npm run dev -- --host 127.0.0.1
```
