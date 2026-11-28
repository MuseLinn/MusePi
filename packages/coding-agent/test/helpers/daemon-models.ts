/**
 * Minimal `models.yml` for daemon suites that need a resolvable model.
 *
 * `session.create` refuses to boot a session without one, but the suites that
 * exercise the lane/owner plumbing never stream a real turn — they only need
 * the create to succeed. Pointing the mock provider at a loopback address is
 * deliberate: a test that accidentally reaches for the network fails visibly
 * instead of silently calling a real provider.
 */
export const MODELS_YML = `providers:
  mock:
    baseUrl: http://127.0.0.1
    apiKey: test-key
    api: openai-completions
    models:
      - id: mock-model
        name: Mock Model
        reasoning: false
        input: [text]
        supportsTools: true
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
        contextWindow: 128000
        maxTokens: 4096
`;
