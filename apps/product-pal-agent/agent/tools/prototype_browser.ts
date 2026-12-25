import { defineTool, toolOutput, toolOutputPart } from 'eve/tools';
import { z } from 'zod';
import { observationParts } from '../lib/browser-output.js';
import { executeSemanticTool } from '../lib/vpp-tool-client.js';

const nth = z.number().int().min(1).max(50).optional();
const named = { role: z.string().min(1).max(40), name: z.string().min(1).max(200), nth };
const labelled = { label: z.string().min(1).max(200), nth };
const forTarget = <Shape extends z.ZodRawShape>(shape: Shape) => [
  z.strictObject({ ...shape, ...named }),
  z.strictObject({ ...shape, ...labelled }),
];
const step = z.union([
  z.strictObject({ action: z.literal('navigate'), path: z.string().min(1).max(500) }),
  ...forTarget({ action: z.literal('click') }),
  ...forTarget({ action: z.literal('fill'), value: z.string().max(1_000) }),
  ...forTarget({ action: z.literal('select'), option: z.string().min(1).max(200) }),
  ...forTarget({ action: z.literal('press'), key: z.string().min(1).max(20) }),
  z.strictObject({ action: z.literal('press'), key: z.string().min(1).max(20) }),
]);
const view = {
  path: z.string().min(1).max(500).optional(),
  viewport: z.union([z.literal(360), z.literal(768), z.literal(1280)]).optional(),
  screenshot: z.boolean().optional(),
};

export default defineTool({
  description:
    'Look at the running app in a real browser, or try it. `observe` returns a picture, the page outline, console errors, failed requests, horizontal overflow and accessibility problems at a width of 360, 768 or 1280. `act` first carries out up to 12 `steps` in one fresh visit: navigate to a `path` inside the app, or click, fill, select or press on an element named by `role` and `name`, or by its `label`. Each call starts at `path` in an empty browser, so put a whole task in one call. Start the app with prototype_preview first. Leave the picture out with `screenshot: false` when the outline is enough. It answers `available: false` with a reason where there is no browser.',
  inputSchema: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('observe'), ...view }),
    z.strictObject({ action: z.literal('act'), ...view, steps: z.array(step).min(1).max(12) }),
  ]),
  execute: (input, ctx) => executeSemanticTool('prototype_browser', input, ctx),
  toModelOutput: (output) => {
    const { report, image } = observationParts(output);
    return image === null
      ? toolOutput.json(report)
      : toolOutput.content([
          toolOutputPart.text(JSON.stringify(report)),
          toolOutputPart.file(image.base64, { mediaType: image.mediaType }),
        ]);
  },
});
