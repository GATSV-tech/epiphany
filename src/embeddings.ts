// Type-only import: erased at compile time, so it does NOT pull the heavy ML runtime
// into module load. The real library is imported lazily below, on first use.
import type { FeatureExtractionPipeline } from '@huggingface/transformers'

// all-MiniLM-L6-v2: 384-dim, ~23MB, strong quality-for-size for semantic recall.
// It downloads once on first use, then runs entirely on-device. Nothing leaves the machine.
const MODEL = 'Xenova/all-MiniLM-L6-v2'

export const EMBEDDING_DIM = 384

// The model is expensive to load, so we build the pipeline once and reuse it.
let extractorPromise: Promise<FeatureExtractionPipeline> | null = null

function getExtractor(): Promise<FeatureExtractionPipeline> {
  if (!extractorPromise) {
    extractorPromise = (async () => {
      // Dynamic import keeps the ~10s+ cost of loading transformers/onnxruntime OUT of
      // process startup, so the MCP handshake responds immediately instead of timing out.
      const { pipeline } = await import('@huggingface/transformers')
      return (await pipeline('feature-extraction', MODEL)) as FeatureExtractionPipeline
    })()
  }
  return extractorPromise
}

/**
 * Turn text into a normalized 384-dim vector, entirely on-device.
 * Because vectors are normalized here, downstream similarity is a plain dot product.
 */
export async function embed(text: string): Promise<number[]> {
  const extractor = await getExtractor()
  const output = await extractor(text, { pooling: 'mean', normalize: true })
  return Array.from(output.data as Float32Array)
}
