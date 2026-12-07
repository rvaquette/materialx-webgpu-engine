# GitHub Pages and Azure scene packs

The Pages artifact contains the application only. Scene sources, compiled scene payloads, and example scene assets are stored in Azure Blob Storage and loaded directly by the browser. You upload the packs yourself; GitHub Actions has no Azure write credentials or permissions.

## Azure setup

The storage account can remain configured for static website hosting. Use the Blob service endpoint for the scene packs, not the static website endpoint: Azure static website hosting does not support CORS, while the Blob endpoint supports the CORS policy required for browser fetches. The existing `$web` container can hold the versioned packs.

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

Run these commands in PowerShell from the repository root, at the exact commit you intend to deploy:

```powershell
git lfs pull --include="scenes/**,examples/scenes/**"
node scripts/validate-scene-pack.mjs
$version = node scripts/scene-pack-version.mjs
[System.IO.File]::WriteAllText("$env:TEMP\_complete", $version)
Write-Host "Upload pack version: $version"
```

In Azure Storage Explorer, upload while preserving the directory structure:

- The contents of local `scenes\` to `$web/versions/<version>/scenes/`.
- The contents of local `examples\scenes\` to `$web/versions/<version>/examples/scenes/`.
- The generated `%TEMP%\_complete` file to `$web/versions/<version>/_complete`.

Replace `<version>` with the value printed by the command. The marker must contain that version string. For example, its public URL should be `https://<account>.blob.core.windows.net/$web/versions/<version>/_complete`.

The Pages workflow computes the same version and only checks that the marker, CORS response, and a reference scene are publicly readable. It performs no Azure login or upload. If scene files changed, upload the new version before rerunning the Pages workflow; code-only deployments reuse the current pack. The packaging script omits `dist/scenes` and fails if the remaining Pages artifact exceeds 950 MiB.

Old versioned packs are retained for cacheability and rollback. Remove obsolete `versions/<version>/` paths manually after confirming that no deployed app refers to them.

## Remote rendering and grid workers

The static package records the versioned URL in `dist/scene-assets.json`.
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
set `VITE_SCENE_ASSET_BASE_URL` to the full versioned pack URL before starting
Vite, or set it in an untracked `.env.local` file, then restart the server.
The value is the container URL followed by `/versions/<version>` (not just the
container URL). The Blob CORS rule must also allow the local viewer's exact
origin, for example `http://127.0.0.1:5173`.

For a PowerShell session, using a version already uploaded to Azure:

```powershell
$env:VITE_SCENE_ASSET_BASE_URL = 'https://<account>.blob.core.windows.net/<container>/versions/<version>'
npm run dev -- --host 127.0.0.1
```
