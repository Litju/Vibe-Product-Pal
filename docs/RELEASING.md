# Release operations

Vibe Product Pal uses the same Atelier application on Vercel and in the Windows desktop package. Build both from the commit tagged for the release. The GitHub release lists the public web URL, the Windows download, and the artifact checksums.

## Hosted configuration

Link the existing Vercel project to the release checkout. Its root directory is `apps/web` and its Node.js version is 24. Supply these settings through Vercel environment variables. Keep secret values in the platform's secret store.

| Settings                                                                    | Purpose                                                                                                                                      |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                              | Connection to the existing Neon database used by Better Auth and project storage.                                                            |
| `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`                                     | Set the origin to `https://vibe-product-pal.vercel.app`. Use the existing session signing secret. Keep the secret stable across deployments. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`           | Existing Google web client and its registered callback, `https://vibe-product-pal.vercel.app/api/auth/callback/google`.                      |
| `OPENCODE_API_KEY`, `VPP_EVE_PROVIDER`, `VPP_EVE_MODEL`, `VPP_EVE_BASE_URL` | Real Product Pal inference. The hosted provider is `opencode-go`.                                                                            |
| `VPP_TOOL_CALLBACK_TOKEN`, `VPP_TOOL_CALLBACK_USE_DEPLOYMENT_URL`           | Authenticated calls from Eve to the application. Set the latter to `1` on Vercel so staged and live builds call their own application.       |
| `VERCEL_AUTOMATION_BYPASS_SECRET`                                           | The Vercel project’s automation bypass used by Eve when the deployment is protected.                                                         |

Looking at a running app on the hosted version needs a saved sandbox image with a browser in it. Without `VPP_APP_VIEWER_SNAPSHOT_ID` the answer is that it is not available, and nothing else changes. `node packages/infrastructure/scripts/build-app-viewer.mjs --use-metered-sandbox-time` builds the image from the release checkout, checks one visit inside it and prints the id to set. **It has never been run. It opens a sandbox for some minutes and keeps a snapshot, both billed to the Vercel project, so the owner approves and starts it.** Build it again after a change under `packages/infrastructure/src/app-browser`. Once the id is set, looking at an app opens a second sandbox. It ends about 10 seconds after the last look, or after three minutes at the latest. Run checks makes many visits in a row, so an app with many screens needs several such sandboxes one after another, and a visit that fails always costs its own: count on one per failed screen.

Vercel OIDC supplies identity for hosted prototype execution. See [the environment template](../.env.example) for development options, admission settings, and deployment-specific configuration.

## Qualify the generated applications

This step is required for every release. CI does it for one application on each push (job `generated-app`). For a release, do it for all four on the release commit, on a computer with Docker (Linux containers) and Chrome:

```sh
VPP_WRITE_LIFECYCLE_APPS=<folder> pnpm -C packages/application exec vitest run tests/lifecycle-exports.test.ts
node scripts/qualify-generated-repository.mjs <folder>/<app> --spec <folder>/<app>-spec.json --postgres --json <app>.json
```

The applications are `roomly`, `moveplan`, `claimwell` and `lendwell`. Only exit 0 with `qualification PASSED` and `plan compared` counts. Exit 3 (`INVALID`) means that the computer gave way: run it again. Then run `scripts/qualify/mutation-controls.mjs` with each list in `scripts/qualify/mutations`, as [VERIFICATION.md](VERIFICATION.md#mutation-controls) describes. Every planted defect must be killed. Keep the verdict files with the release.

## Stage, qualify, and promote

Set `VPP_PUBLIC_REGISTRATION=true` to enable public Google registration. Legacy password sign-in requires prior email verification. Automatic Google linking requires the same verified email on both accounts and retains the original user and project memberships. Unverified legacy accounts require an ownership review before they can link. In private mode, the server checks `VPP_ALLOWED_EMAILS`. Hosted accounts can start up to 100 Product Pal turns per UTC day by default. Use `VPP_PRODUCT_PAL_DAILY_TURN_LIMIT` to configure that allowance.

1. VPPBench keeps the result of its controls in `tools/vpp-bench/registry/control-matrix.json`, and CI fails when the tasks or the judges changed after it was made. Run **Release gates** with `controls`, take the file from the job `VPPBench control matrix`, and commit it. Then check that GitHub CI passed on the exact release commit. Use a clean checkout and verify the linked Vercel project before running `vercel deploy --prod --skip-domain`.
2. Verify the Vercel deployment's commit metadata and successful build. The production build runs the idempotent Neon migration command before compiling the application. Check the migration history table and confirm that Better Auth and the project schema are ready.
3. If Google requires a stable callback, set `VPP_STAGED_AUTH_HOST` on the candidate deployment to the existing registered preview hostname and assign that preview alias to the candidate. Qualify the staged URL with disposable accounts and a benign project. Check that email registration and recovery endpoints return 404. Prove the hosted sandbox itself with `VPP_VERCEL_SANDBOX_TESTS=1` and a `VERCEL_OIDC_TOKEN` from `vercel env pull`, running `packages/infrastructure/tests/fullstack-container.integration.test.ts`. Exercise Google sign-in, session persistence, logout, project isolation, Product Pal in all five arenas, approved changes, source edits, real Sandbox runs, and the exported project's build. Remove test projects and accounts after collecting results.
4. Record the currently promoted deployment as the rollback target. Use `vercel promote <verified-deployment>` and check that the public URL serves the accepted build. Repeat sign-in, project readback, and a real Product Pal interaction on the public domain.
5. Monitor Vercel runtime errors and request status, Neon compute and database errors, and the inference provider's usage dashboard. If you roll back with `vercel rollback <previous-deployment>`, verify the public URL again. A deployment rollback leaves applied database migrations in place. It also leaves projects as the newer version saved them. **1.1.0 cannot read a project of 1.2.0 that has recorded requirements and reached Structure, so going back would lock people out of their new work.** Before the promotion of 1.2.0, make a branch of the Neon database as a copy, and decide with the owner that problems after it are fixed by a newer version. Go back only while nobody has saved anything yet, or together with that copy, which loses what was saved since.

### Checks the hosted sandbox still needs

None of these has been done. Checks 1 to 9 come before the hosted version is called qualified, and check 10 only before the viewer is switched on. **They open real sandboxes, use metered time and need the owner, who approves and starts them.** Use a benign project, write down how long each step took, and remove every sandbox afterwards.

1. **Addresses go.** Call `update({ ports: [] })` on a running sandbox. It is accepted, and `get({ resume: false })` shows no routes. Note how long that takes: the product waits about 4 seconds.
2. **They are dead at once.** Fetch the public URL right after check 1, and keep a connection opened before it. Neither gets another answer from the app.
3. **They come back.** Add port 3000 again and start an app with sign-in. It loads at the address the service names, and signing in works in the preview frame.
4. **Only what was asked for.** Read the routes back after each change. They list exactly the ports in the call.
5. **Tags are shared.** Set a tag on a running sandbox and on one that is still pending, and read it at once from another process. A change of ports leaves the tags as they were.
6. **A new sandbox is seen.** Call `Sandbox.list` in a loop while one is being created. Note when it first appears, and with which status.
7. **An ended one stays ended.** Let a sandbox time out. Commands, `get` and `update` answer 404, 410 or `sandbox_stopping`, and no call starts it again.
8. **A full round.** On a preview deployment, with the tokens of its requests: start an app, stop it from a second instance, start it again, run the checks, delete the project. No sandbox of it is left.
9. **A stubborn process.** Hold port 3000 with a process started through `sudo`, if the image allows that. Stop then ends the app or the whole sandbox, and the public URL is dead.
10. **The viewer.** Build its image, then make one visit to a running app. From inside the viewer, no other host can be reached.

### Checks with Docker Desktop on Windows

These need the owner's computer and Docker 28 or newer.

1. Install the packaged app. Set the computer up in Preview, start an app, stop it, start it again and quit the program.
2. Start an app and end the program in the Task Manager. Open it again and wait a minute.

After each, `docker ps -a`, `docker network ls` and `docker volume ls`, each with `--filter label=com.vibeproductpal.owner`, list nothing.

## Windows x64

Run `pnpm install --frozen-lockfile` and `pnpm package` from a clean checkout on Windows with Node.js 24 and pnpm 9.15.4. The packaging script stages the application and Product Pal alongside Electron. Package the entire `apps/desktop/out/VibeProductPal-win32-x64/` directory as a ZIP and verify the extracted copy on a disposable Windows profile. Include the license and third-party notices with the distribution.

Run the workflow **Release gates** on the release commit. On Windows it packages the app and runs the end-to-end tests, twin parity, the desktop lifecycle, the packaged journey, messages that carry a screenshot, and the responsive and accessibility checks. With its input `real_provider` it also runs the real provider qualification, which needs the secret `OPENCODE_API_KEY`.

One gate has to be run by hand, because it needs Linux containers and GitHub's Windows runners have none. On a Windows computer with Docker Desktop and the packaged build, run `node scripts/check-desktop-visual-loop.mjs --out <folder>`. It must print `DESKTOP_VISUAL_LOOP=PASS`.

Check the Authenticode status on the executable and report it in the release notes. Generate a SHA-256 digest of the final ZIP and publish it in `SHA256SUMS.txt` alongside the exact file tested.

The desktop app reads OpenCode Go credentials from the current user's existing OpenCode login or `OPENCODE_API_KEY`. It also reads `.env` from the `VibeProductPal` folder in the user's Documents directory. Keep this file outside the distributable. Start the app again after changing the configuration.
