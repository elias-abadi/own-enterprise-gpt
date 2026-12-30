import OpenAI from "openai";

// Finds texts with a similar meaning even if they use other words: "sick note" finds "medical certificate".
// A small model of its own does this. It turns every text into a series of numbers. Similar texts get similar series.
const { SEARCH_MODEL, SEARCH_MODEL_URL, SEARCH_MODEL_KEY, MODEL_URL, MODEL_KEY } = process.env;
const address = SEARCH_MODEL_URL || MODEL_URL;
// Without an address the package would send company documents to its own default provider.
export const searchModel = (address && SEARCH_MODEL) || undefined;

const client = new OpenAI({ baseURL: address || "http://127.0.0.1", apiKey: SEARCH_MODEL_KEY || (SEARCH_MODEL_URL ? "" : MODEL_KEY) || "lokal", maxRetries: 0, fetchOptions: { redirect: "error" } });

/** The series of numbers, all scaled to length 1. A simple sum is then enough to compare them. */
export async function toMeaning(texts: string[], signal?: AbortSignal) {
  const { data } = await client.embeddings.create({ model: searchModel!, input: texts, encoding_format: "float" }, { signal, timeout: 60_000 });
  if (data.length !== texts.length) throw new Error("The search model did not read all texts");
  return data.map(({ embedding }) => {
    const length = Math.hypot(...embedding) || 1;
    return Float32Array.from(embedding, (x) => x / length);
  });
}

/** 1 means same meaning, 0 means: nothing to do with each other. */
export function similarity(a: Float32Array, b: Float32Array) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}
