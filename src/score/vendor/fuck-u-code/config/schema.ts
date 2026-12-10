// Refuctor: stands in for upstream src/config/schema.ts. The scorer only reads the weights.
export interface RuntimeConfig {
  metrics: {
    weights: {
      complexity: number;
      duplication: number;
      size: number;
      structure: number;
      error: number;
      documentation: number;
      naming: number;
    };
  };
}
