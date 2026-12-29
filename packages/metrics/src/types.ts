export interface Usage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface InferenceRecord {
  latencyMs: number;
  usage?: Usage;
}
