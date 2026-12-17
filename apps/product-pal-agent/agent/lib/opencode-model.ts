import { wrapLanguageModel } from 'ai';

const safeProviderFailure = (error: unknown): Error => {
  const status =
    error !== null && typeof error === 'object' && 'statusCode' in error
      ? error.statusCode
      : undefined;
  if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599)
    return new Error(`OpenCode provider request failed (HTTP ${status}).`);
  return new Error('OpenCode provider request failed.');
};

export const statelessOpenCodeModel = (
  model: Parameters<typeof wrapLanguageModel>[0]['model'],
): ReturnType<typeof wrapLanguageModel> =>
  wrapLanguageModel({
    model,
    middleware: {
      // Set this before the SDK serializes history. Go cannot resolve stored item references.
      transformParams: async ({ params }) => ({
        ...params,
        providerOptions: {
          ...params.providerOptions,
          openai: { ...params.providerOptions?.openai, store: false },
        },
      }),
      wrapGenerate: async ({ doGenerate, params }) => {
        try {
          return await doGenerate();
        } catch (error) {
          if (params.abortSignal?.aborted)
            throw new DOMException('OpenCode request aborted.', 'AbortError');
          throw safeProviderFailure(error);
        }
      },
      wrapStream: async ({ doStream, params }) => {
        try {
          const result = await doStream();
          type StreamPart = typeof result.stream extends ReadableStream<infer Part> ? Part : never;
          const stream = result.stream.pipeThrough(
            new TransformStream<StreamPart, StreamPart>({
              transform(part, controller) {
                controller.enqueue(
                  part.type === 'error'
                    ? { ...part, error: safeProviderFailure(part.error) }
                    : part,
                );
              },
            }),
          );
          return { ...result, stream };
        } catch (error) {
          if (params.abortSignal?.aborted)
            throw new DOMException('OpenCode request aborted.', 'AbortError');
          throw safeProviderFailure(error);
        }
      },
    },
  });
