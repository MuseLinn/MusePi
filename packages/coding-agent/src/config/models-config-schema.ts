import { getModelsConfigSchemaBundle } from "./models-config-schema-bundle";

export const {
	OpenAICompatSchema,
	ModelKindSchema,
	ModelOverrideSchema,
	ProviderDiscoverySchema,
	ProviderAuthSchema,
	ModelsConfigSchema,
} = getModelsConfigSchemaBundle();

export type ModelKind = typeof ModelKindSchema.infer;
export type ModelOverride = typeof ModelOverrideSchema.infer;
export type ProviderAuthMode = typeof ProviderAuthSchema.infer;
export type ProviderDiscovery = typeof ProviderDiscoverySchema.infer;
export type ModelsConfig = typeof ModelsConfigSchema.infer;
