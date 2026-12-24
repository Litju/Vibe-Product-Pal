type JsonRecord = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is JsonRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Takes the picture out of the report, so the model gets it as a picture and not as text. */
export const observationParts = (
  output: unknown,
): {
  readonly report: unknown;
  readonly image: { readonly base64: string; readonly mediaType: string } | null;
} => {
  if (!isRecord(output) || !isRecord(output.data) || !isRecord(output.data.image))
    return { report: output, image: null };
  const { image, ...data } = output.data;
  const { base64, mediaType } = image as JsonRecord;
  const known = mediaType === 'image/png' || mediaType === 'image/jpeg';
  return {
    report: { ...output, data },
    image: typeof base64 === 'string' && base64 !== '' && known ? { base64, mediaType } : null,
  };
};
