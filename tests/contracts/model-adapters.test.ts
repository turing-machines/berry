import { OpenAiChat } from "../../adapters/model/openai/chat.ts"
import { OpenRouterChat } from "../../adapters/model/openrouter/chat.ts"
import { AnthropicChat } from "../../adapters/model/anthropic/chat.ts"
import { ANTHROPIC_DIALECT, runModelSuite } from "./model-suite.ts"

// §10.1: EVERY chat adapter answers the one event grammar — the suite
// is the contract and each Model implementation signs it (an
// implementation outside the suite is held to nothing; AnthropicChat
// once shipped unsigned). The live modality (GeminiLive) speaks the
// wire through its own dedicated witnesses — its transport is a
// standing session, not a request stream, so this suite's fixtures
// cannot reach it; that exception is conscious, not an omission.
runModelSuite("openai", {
  make: (baseURL) => new OpenAiChat({ apiKey: "test", baseURL }),
  provider: "openai",
  model: "gpt-5",
})

runModelSuite("openrouter", {
  make: (baseURL) => new OpenRouterChat({ apiKey: "test", baseURL }),
  provider: "openrouter",
  model: "some/model",
})

runModelSuite("anthropic", {
  make: (baseURL) => new AnthropicChat({ apiKey: "test", baseURL }),
  provider: "anthropic",
  model: "claude-sonnet-5",
  dialect: ANTHROPIC_DIALECT,
})
