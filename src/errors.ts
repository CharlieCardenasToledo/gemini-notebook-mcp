/**
 * Custom Error Types for NotebookLM MCP Server
 */

/**
 * Error thrown when NotebookLM rate limit is exceeded
 *
 * Limits vary by account and can change on Google's side.
 */
export class RateLimitError extends Error {
  constructor(message: string = "NotebookLM reported a rate or quota limit") {
    super(message);
    this.name = "RateLimitError";

    // Maintain proper stack trace for where error was thrown (V8 only)
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, RateLimitError);
    }
  }
}

export class UiChangedError extends Error {
  readonly code = "UI_CHANGED";

  constructor(public readonly selectorGroup: string) {
    super(`UI_CHANGED: NotebookLM selector group could not be verified: ${selectorGroup}`);
    this.name = "UiChangedError";
  }
}

export class OperationCancelledError extends Error {
  readonly code = "CANCELLED";

  constructor(message = "Operation cancelled by the MCP client") {
    super(message);
    this.name = "OperationCancelledError";
  }
}

/**
 * Turn lifecycle for ask_question. Only a turn that never reached
 * submitted may be retried automatically; any later failure must be
 * reported, never silently re-sent.
 */
export type TurnState =
  | "not_submitted"
  | "submitted"
  | "answer_observed"
  | "citations_extracted"
  | "completed";

/**
 * NotebookLM accepted the question, but its answer could not be observed or
 * recovered. Re-sending could duplicate the turn (and spend quota twice), so
 * the caller must decide explicitly whether to retry the whole job.
 */
export class SubmissionIndeterminateError extends Error {
  readonly code = "SUBMISSION_INDETERMINATE";

  constructor(
    public readonly turnState: TurnState,
    reason: string,
    options?: { cause?: unknown }
  ) {
    super(
      `SUBMISSION_INDETERMINATE: the question was submitted to NotebookLM but its outcome is unknown (${reason}). It was not re-sent.`,
      options
    );
    this.name = "SubmissionIndeterminateError";
  }
}

export class PolicyDeniedError extends Error {
  constructor(
    public readonly code: "TOOL_NOT_ALLOWED" | "NOTEBOOK_NOT_ALLOWED",
    message: string
  ) {
    super(`${code}: ${message}`);
    this.name = "PolicyDeniedError";
  }
}

export type ErrorCode =
  | "AUTH_REQUIRED"
  | "PROFILE_LOCKED"
  | "UI_CHANGED"
  | "TIMEOUT"
  | "QUOTA_EXCEEDED"
  | "SOURCE_NOT_READY"
  | "PERMISSION_DENIED"
  | "BROWSER_CRASHED"
  | "CANCELLED"
  | "INVALID_ARGUMENT"
  | "OUTPUT_PATH_DENIED"
  | "SUBMISSION_INDETERMINATE"
  | "QUEUE_FULL"
  | "TOOL_NOT_ALLOWED"
  | "NOTEBOOK_NOT_ALLOWED"
  | "INTERNAL_ERROR";

export interface StructuredToolError {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  recommended_action?: string;
}

export function classifyError(error: unknown): StructuredToolError {
  const message = error instanceof Error ? error.message : String(error);
  const explicitCode =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
  const candidate = `${explicitCode} ${message}`;

  if (/SUBMISSION_INDETERMINATE/.test(candidate)) {
    return {
      code: "SUBMISSION_INDETERMINATE",
      message,
      retryable: false,
      recommended_action:
        "Do not resend automatically. Retry the whole job explicitly; the next question on this notebook starts from a cleared conversation.",
    };
  }
  if (/TOOL_NOT_ALLOWED|NOTEBOOK_NOT_ALLOWED/.test(candidate)) {
    return {
      code: /TOOL_NOT_ALLOWED/.test(candidate) ? "TOOL_NOT_ALLOWED" : "NOTEBOOK_NOT_ALLOWED",
      message,
      retryable: false,
    };
  }
  if (/QUEUE_FULL/.test(candidate)) {
    return { code: "QUEUE_FULL", message, retryable: true };
  }

  if (/CANCELLED|canceled|cancelled|aborted/i.test(candidate)) {
    return { code: "CANCELLED", message, retryable: false };
  }

  if (/INVALID_ARGUMENT/i.test(candidate)) {
    return { code: "INVALID_ARGUMENT", message, retryable: false };
  }
  if (/OUTPUT_PATH_DENIED/i.test(candidate)) {
    return { code: "OUTPUT_PATH_DENIED", message, retryable: false };
  }
  if (/UI_CHANGED|selector.*could not be detected/i.test(candidate)) {
    return {
      code: "UI_CHANGED",
      message,
      retryable: false,
      recommended_action: "Enable redacted diagnostics and update the affected selector group.",
    };
  }
  if (
    /AUTH_REQUIRED|requested sign-in|needs authentication|failed to authenticate/i.test(candidate)
  ) {
    return {
      code: "AUTH_REQUIRED",
      message,
      retryable: false,
      recommended_action: "Run setup_auth only after Google visibly requests sign-in.",
    };
  }
  if (/profile.*(?:locked|already in use)|ProcessSingleton/i.test(candidate)) {
    return { code: "PROFILE_LOCKED", message, retryable: true };
  }
  if (/rate limit|quota/i.test(candidate)) {
    return { code: "QUOTA_EXCEEDED", message, retryable: true };
  }
  if (/timeout|timed out/i.test(candidate)) {
    return { code: "TIMEOUT", message, retryable: true };
  }
  if (/has been closed|browser.*closed|context.*closed|page.*closed|crash/i.test(candidate)) {
    return { code: "BROWSER_CRASHED", message, retryable: true };
  }
  if (/permission|access denied|EACCES|EPERM/i.test(candidate)) {
    return { code: "PERMISSION_DENIED", message, retryable: false };
  }
  if (/source.*not.*ready|indexing/i.test(candidate)) {
    return { code: "SOURCE_NOT_READY", message, retryable: true };
  }
  return { code: "INTERNAL_ERROR", message, retryable: false };
}

/**
 * Error thrown when authentication fails
 *
 * This error can suggest cleanup workflow for persistent issues.
 * Especially useful when upgrading from old installation (notebooklm-mcp-nodejs).
 */
export class AuthenticationError extends Error {
  suggestCleanup: boolean;

  constructor(message: string, suggestCleanup: boolean = false) {
    super(message);
    this.name = "AuthenticationError";
    this.suggestCleanup = suggestCleanup;

    // Maintain proper stack trace for where error was thrown (V8 only)
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, AuthenticationError);
    }
  }
}
