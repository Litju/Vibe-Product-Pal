# ADR 0002: Design to code

Status: accepted for ML-1069 (Worker D). Scope: how an accepted Design becomes a
working React client for the API described in `docs/GENERATED_FULLSTACK_PROFILE.md`.

## Context

The Design arena drew screens and nodes but nothing in them knew about the data
model, so a Design could not become software. The full-stack profile fixes the
HTTP contract a generated client must call. This ADR records the decisions that
connect the two, and the measurements behind them.

## Decisions

1. **Bindings are optional data on a node.** `DesignSceneNodeV1.binding` takes
   one of `collection`, `form`, `field`, `detail`, `metric`, `filter`. The shape
   and the node-kind rules are validated in the domain and in the contract
   parser with the same functions (`designBindingShapeProblem`,
   `designBindingProblem`). Entity and field names are checked against the
   System data model only when the client is generated, so an unknown name is a
   reported gap rather than a rejected scene. V1 scenes without bindings parse
   and scaffold exactly as before (checked against a captured baseline).
2. **The scaffold is bound when a data model exists.** With a model, the opening
   Design has an overview (a count per entity, navigation, a sum metric slot), and
   one screen per entity with a bound collection and a bound create form. Words
   come from the accepted brief and the entity labels only. Without a model the
   output is unchanged.
3. **Agent tools can bind.** `design_create` takes `binding` and `action`;
   `design_patch` takes `binding`. Both pass through eve-tools and the semantic
   application service to the same domain validation as every other Design edit.
4. **The client is compiled, not interpreted.** `generateClientFiles(spec, design)`
   emits ordinary React 19 and TypeScript: one module per entity
   (`src/entities/*.tsx`: table, form, filter, metric, detail), one file per
   screen (`src/screens/*.tsx`), a typed `src/api.ts` that is the only caller of
   `fetch`, and a router with deep links. Design nodes become JSX; free-layout
   coordinates become flow rows ordered by position. Every node that produced an
   element carries `data-node`.
5. **Gaps are explicit.** `collectDesignGaps(spec, design)` returns one
   `ImplementationGap` per thing the design asks for that the generated client
   does not provide: unknown entity or field, a free input, a non-hex colour, an
   operation the model lacks, an unreachable route, and any entity no design
   screen covers. An uncovered entity still gets a reachable management screen,
   and the gap says so.
6. **Design colours are kept and corrected.** Text, button and border colours are
   checked against WCAG AA (4.5:1 text, 3:1 UI). Where a pair fails, the colour
   moves toward white or black by the smallest amount that passes, verified after
   rounding.

## json-render: not adopted

Spike against `@json-render/core` and `@json-render/codegen` 0.24.0, both
Apache-2.0.

- Codegen exports seven helpers: `traverseSpec`, `collectUsedComponents`,
  `collectStatePaths`, `collectActions`, `escapeString`, `serializePropValue`,
  `serializeProps`. The package is 228 lines. Its escaping and prop serialisation
  match what the generator does with `JSON.stringify`, and traversal is a few
  lines of our own.
- Core is a 5,096-line runtime (state store, spec patching, validation,
  devtools) built around a flat element catalogue that renders at run time.
  This client does not interpret specs, so most of it would be unused weight.
- Transitive dependency: `zod` only.
- Neither package does what the generator needs: entity-aware table and form
  behaviour, flow layout from coordinates, contrast correction, gap reporting.

Verdict: it would replace only the escaping, prop serialisation and traversal
helpers (a few dozen lines here) and would add a runtime this client does not
use. Recommend not to adopt. Nothing was added to this worktree.

## Verification

Two hand-written mock servers follow the profile's HTTP contract (in-memory,
harness only, not the generator's server): room booking and expense tracker. Both
generated apps pass strict TypeScript (`strict`, `noUnusedLocals`,
`noUnusedParameters`), build with Vite, and were driven in Chrome 159 with
puppeteer-core 25.19.0 and axe-core 4.10.2. Results: room booking 47/47, expense
tracker 32/32. The checks cover create, validation failure with focus and
`aria-describedby`, keyboard submit, server field error with values kept, edit,
restricted and confirmed delete, status transitions, filter that survives reload
and back, deep links, the back button, not-found, retry after a failed load,
pagination past 50, the sum metric, no horizontal page scroll at 360, 768 and
1280 px, stacked cards at 360, reduced motion, zero serious or critical axe
findings, and no console errors.

## Assumptions still to check

- Cleared optional fields are sent as `null` on create and update. The profile
  does not say so; the server must accept `null` for optional fields.
- Sum and average metrics use the first 200 rows and say so in the UI. Counts
  are exact (from `total`).
- Boolean filters send the strings `true` and `false`.
- The System payload does not yet carry `dataModel`; `dataModelFromSystemPayload`
  reads it leniently until that schema lands.
- Not yet run against Worker B's generated server or PGlite. Authentication is
  not generated and is reported as a gap in the profile's terms.
