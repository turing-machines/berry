// Sanitized API evidence, distinct from generated content or a Tool exception.
export type APIError = Readonly<{ error: Readonly<{
  type: 'api_error'; message: string; status: number | null; retryable: boolean; retry_after_ms: number | null
}> }>

export type Retry = Readonly<{ attempt: number; delay_ms: number }>
