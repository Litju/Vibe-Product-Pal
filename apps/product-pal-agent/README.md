# VibeProductPal Product Pal runtime

This is the Eve + Vercel AI SDK runtime behind VibeProductPal's `ProductPalRuntimePort`.
VibeProductPal owns project identity, conversation memory, proposals, and canonical state; Eve owns
replaceable model execution.

For local development, configure the OpenCode Go broker in the Eve process, then run:

```sh
VPP_EVE_PROVIDER=opencode-go
VPP_EVE_MODEL=gpt-5.6-luna
VPP_EVE_BASE_URL=https://opencode.ai/zen/go/v1
OPENCODE_API_KEY=your-opencode-go-key
pnpm dev
```

The OpenCode Go model is selected as `opencode-go/gpt-5.6-luna` in OpenCode's provider-qualified
model notation. This runtime uses the official Responses endpoint directly through the Vercel AI
SDK, so `VPP_EVE_MODEL` is the bare model id (`gpt-5.6-luna`) and `VPP_EVE_PROVIDER` selects the
broker. `OPENCODE_API_KEY` must be present in the Eve process environment; OpenCode's local
`auth.json` is not implicitly inherited by a separately spawned Eve service. Credentials must
never be placed in renderer state, project artifacts, or exports.

Set `VPP_EVE_ENDPOINT` in the desktop main-process environment to the printed loopback URL. A
deployment must provide the same provider variables to the Eve service.

For the existing desktop/operator remote path only, set the same high-entropy `VPP_EVE_API_KEY` on
the Eve service and `VPP_PROVIDER_API_KEY` in the desktop main-process environment. The authored
Eve channel accepts loopback development directly and fails closed for remote traffic unless that
bearer secret is configured and verified. The browser Product Pal path uses the same-origin Better
Auth session cookie and must never expose this operator key.
