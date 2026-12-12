/** Custom-provider wire payloads (`models.add`), shared by the form and
 *  the rpc command helpers. */

/** One model row as `models.add` takes it (null deletes an override). */
export interface CustomProviderModelPayload {
	id: string;
	name?: string;
	api?: string | null;
	supportsTools?: boolean | null;
	input?: string[] | null;
	contextWindow?: number | null;
	maxTokens?: number | null;
	compactionModel?: string;
}

/** The provider block `models.add` writes. */
export interface CustomProviderPayload {
	name: string;
	/** Display name; null removes one an earlier save wrote. */
	label: string | null;
	baseUrl: string;
	apiKey?: string;
	api?: string;
	models: CustomProviderModelPayload[];
}
