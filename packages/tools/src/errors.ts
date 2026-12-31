const messages = {
  BACKPRESSURE:'Tool capacity exhausted',
  RATE_LIMIT:'Tool rate limit exceeded',
  UNKNOWN_TOOL: 'Tool is not registered',
  INVALID_ARGUMENTS: 'Invalid tool arguments',
  PERMISSION_DENIED: 'Tool permission denied',
  EXECUTION_FAILED: 'Tool execution failed',
  INVALID_OUTPUT: 'Tool returned invalid output',
  TIMEOUT: 'Tool execution timed out',
  CANCELLED: 'Tool execution cancelled',
} as const;

export type ToolErrorCode = keyof typeof messages;
export interface ToolExecutionError {
  code: ToolErrorCode;
  message: string;
}

export function failure(code: ToolErrorCode) {
  return { success: false, error: { code, message: messages[code] } } as const;
}
