import { OpenAiChat } from "../../adapters/model/openai/chat.ts"
import { OpenRouterChat } from "../../adapters/model/openrouter/chat.ts"
import { runModelSuite } from "./model-suite.ts"

// §10.1: BOTH live adapters answer the one event grammar — the suite is
// the contract, the adapters are its two signatories.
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
