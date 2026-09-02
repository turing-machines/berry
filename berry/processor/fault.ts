type ProcessorFaultCode =
  | "invalid_registers"
  | "context_overflow"
  | "output_overflow"
  | "parse_failure"
  | "unknown_tool"
  | "address_not_found"
  | "infer_failed"
  | "spend_limit"
  | "processor_failed"

export class ProcessorFault extends Error {
  readonly code: ProcessorFaultCode

  constructor(code: ProcessorFaultCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
  }
}
