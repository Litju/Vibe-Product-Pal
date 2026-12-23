# Windows portable package

The Windows x64 portable artifact is a ZIP containing the Electron Forge
package directory. Extract the ZIP to a writable folder and launch
`VibeProductPal.exe`. Forge makers are not configured in this repository, so
the ZIP is the distributable format.

`pnpm package` stages the preview, Eve, and Next runtimes before invoking
Electron Forge. During Eve staging only, the packaging script points
`EVE_DOCKER_PATH` at a deterministic nonexistent CLI path. Eve therefore
prewarms the portable just-bash fallback even when the build host has Docker.
This value is passed to build processes only and is not included in the app.
The packaged runtime retains Eve's normal host-based backend selection.

The version is written once, in `apps/desktop/package.json`. Packaging stamps it into the
executable (`1.2.0-rc.0`, and `1.2.0.0` in the four-number form Windows wants), then reads
it back and fails when the two disagree. The executable is **not signed**, so Windows may show
a SmartScreen warning; say so in the release notes.

Release checklist:

1. Set the version, then package on Windows x64 with the pinned Node and package-manager
   versions. Tag the same version: `v1.2.0-rc.0`.
2. Copy `out/VibeProductPal-win32-x64` into a versioned portable ZIP and include
   release notes.
3. Extract the ZIP into a fresh directory and validate that extracted copy.
4. Check that the package contains no `.env` files or credentials.
5. Record the ZIP's SHA-256 beside the artifact.

The portable package needs no Node.js installation. Product Pal provider
credentials are supplied by the owner at runtime and must never be stored in
the archive.
