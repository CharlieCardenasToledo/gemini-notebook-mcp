/**
 * Global type definitions for NotebookLM MCP Server
 */

import type { StructuredToolError, TurnState } from "./errors.js";

/**
 * Session information returned by the API
 */
export interface SessionInfo {
  id: string;
  created_at: number;
  last_activity: number;
  age_seconds: number;
  inactive_seconds: number;
  message_count: number;
  notebook_url: string;
}

/**
 * Result from asking a question
 */
export interface AskQuestionResult {
  status: "success" | "error";
  question: string;
  answer?: string;
  /**
   * The answer without the AI-generated marker or follow-up reminder. Same
   * text as `answer` otherwise; intended for schema validation by services.
   */
  answer_text?: string;
  /** Unique id of this observed turn (server-generated, not from the model). */
  turn_id?: string;
  turn_state?: TurnState;
  /** True when the server cleared and verified an empty conversation first. */
  conversation_cleared?: boolean;
  error?: string;
  notebook_url: string;
  /** Library notebook used, when resolved from the library or the active notebook. */
  notebook_id?: string;
  notebook_name?: string;
  session_id?: string;
  session_info?: {
    age_seconds: number;
    message_count: number;
    last_activity: number;
  };
  /**
   * Provenance envelope (issue #42). Tells the host agent that `answer` is
   * LLM-generated synthesis over user-uploaded (potentially attacker-
   * influenceable) documents, not a deterministic retrieval result.
   */
  _provenance?: {
    provider: "google-notebooklm";
    model: "google-managed";
    model_selection: "managed-by-notebooklm";
    via: "chrome-automation";
    grounding: "user-uploaded-documents";
    ai_generated: true;
  };
  /**
   * Structured citations extracted from the answer (issue #20). Populated when
   * the caller passes `source_format` other than `none`.
   */
  sources?: Array<{
    marker: string;
    number: number;
    sourceName: string;
    sourceText: string;
    source_id: string | null;
    source_name: string;
    source_type: "web" | "youtube" | "pdf" | "audio" | "video" | "document" | "unknown";
    source_url: string | null;
    location: { page?: number; slide?: number; timestamp_seconds?: number } | null;
    excerpt: string | null;
    extraction_status: "complete" | "partial" | "unavailable";
  }>;
  /**
   * Effective `source_format` used to render `answer`. Mirrors what the caller
   * requested (or the default `none`) so downstream tools can adapt.
   */
  source_format?: "none" | "inline" | "footnotes" | "json";
}

/**
 * Tool call result for MCP (generic wrapper for tool responses)
 */
export interface ToolResult<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  error_details?: StructuredToolError;
  /** ask_question only: how far the failed turn progressed. */
  turn_state?: TurnState;
}

/**
 * MCP Tool definition
 */
export interface Tool {
  name: string;
  title?: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

/**
 * Options for human-like typing
 */
export interface TypingOptions {
  wpm?: number; // Words per minute
  withTypos?: boolean;
}

/**
 * Options for waiting for answers
 */
export interface WaitForAnswerOptions {
  question?: string;
  timeoutMs?: number;
  pollIntervalMs?: number;
  ignoreTexts?: string[];
  debug?: boolean;
}

/**
 * Progress callback function for MCP progress notifications
 */
export type ProgressCallback = (
  message: string,
  progress?: number,
  total?: number
) => Promise<void>;
