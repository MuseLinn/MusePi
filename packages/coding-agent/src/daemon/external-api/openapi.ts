/** OpenAPI 3.1 document for MusePi's unified external API gateway (Rakazo-style discoverability). */
export function buildExternalApiOpenApi(baseUrl: string): Record<string, unknown> {
	return {
		openapi: "3.1.0",
		info: {
			title: "MusePi External API",
			version: "1.0.0",
			description:
				"Unified local gateway exposing authorized MusePi bots and groups over REST, SSE, OpenAI-compatible chat completions, and dual-stack MCP (2026-07-28 + 2024-11-05..2025-11-25).",
		},
		servers: [{ url: baseUrl }],
		components: {
			securitySchemes: {
				bearerAuth: {
					type: "http",
					scheme: "bearer",
					bearerFormat: "mp_live_<keyId>_<secret>",
				},
			},
		},
		security: [{ bearerAuth: [] }],
		paths: {
			"/v1/health": {
				get: {
					summary: "Health probe (unauthenticated)",
					security: [],
					responses: { "200": { description: "Gateway is running" } },
				},
			},
			"/v1/capabilities": {
				get: {
					summary: "Advertise supported scopes, protocols, and endpoints",
					responses: { "200": { description: "Capability manifest" } },
				},
			},
			"/v1/bots": {
				get: {
					summary: "List bots authorized for this token (requires scope: read)",
					responses: { "200": { description: "Authorized bot list" } },
				},
			},
			"/v1/groups": {
				get: {
					summary: "List groups authorized for this token (requires scope: read)",
					responses: { "200": { description: "Authorized group list" } },
				},
			},
			"/v1/runs": {
				get: {
					summary: "List recent runs for this token (requires scope: read)",
					responses: { "200": { description: "Run list" } },
				},
				post: {
					summary: "Start a bot message, group post, or delegation run (requires scope: message)",
					parameters: [
						{
							name: "Idempotency-Key",
							in: "header",
							schema: { type: "string" },
							description: "Deduplicates retries with the same request body.",
						},
					],
					responses: {
						"200": { description: "Run completed or settled synchronously (or SSE stream)" },
						"202": { description: "Run accepted asynchronously" },
						"409": { description: "Idempotency-Key reused with a different payload" },
					},
				},
			},
			"/v1/runs/{runId}": {
				get: {
					summary: "Fetch one run record (requires scope: read)",
					parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }],
					responses: { "200": { description: "Run record" }, "404": { description: "Not found" } },
				},
			},
			"/v1/runs/{runId}/events": {
				get: {
					summary: "Stream SSE lifecycle updates for a run (requires scope: read)",
					parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }],
					responses: { "200": { description: "text/event-stream updates" } },
				},
			},
			"/v1/runs/{runId}/cancel": {
				post: {
					summary: "Cancel a running delegation or mark run stopped (requires scope: message)",
					parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }],
					responses: { "200": { description: "Updated run record" } },
				},
			},
			"/compat/openai/v1/models": {
				get: {
					summary: "OpenAI-compatible list of authorized bots as selectable models (scope: read)",
					responses: { "200": { description: "OpenAI model list" } },
				},
			},
			"/compat/openai/v1/chat/completions": {
				post: {
					summary: "OpenAI-compatible chat completion routed to an authorized bot (scope: message)",
					responses: {
						"200": { description: "Chat completion JSON or SSE stream" },
					},
				},
			},
			"/mcp": {
				post: {
					summary: "Dual-stack MCP Streamable HTTP endpoint scoped by token permissions",
					responses: { "200": { description: "JSON-RPC response" } },
				},
			},
		},
	};
}
