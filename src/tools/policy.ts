/**
 * Call-time policy enforcement.
 *
 * Tool profiles used to filter only `tools/list`; a client could still call a
 * hidden tool by name. These checks run in the dispatcher before any handler.
 *
 *  - Tool policy: a call to a tool outside the effective profile is rejected.
 *  - Notebook policy (`NOTEBOOKLM_ALLOWED_NOTEBOOKS`, comma-separated library
 *    ids): when set, notebook-scoped tools must name an allowed `notebook_id`
 *    explicitly; direct `notebook_url` targets and the implicit active
 *    notebook are refused. Intended for service deployments where the client
 *    (for example a translation worker) may only reach its release notebooks.
 */

import { PolicyDeniedError } from "../errors.js";

/** Tools whose target notebook comes from notebook_id / notebook_url. */
const NOTEBOOK_TARGET_TOOLS = new Set([
  "ask_question",
  "add_source",
  "list_sources",
  "get_source",
  "get_source_status",
  "batch_add_sources",
  "generate_artifact",
  "list_artifacts",
  "generate_audio",
  "get_audio_status",
  "download_audio",
  "get_readiness",
]);

/** Library tools that address a notebook through `id`. */
const NOTEBOOK_ID_TOOLS = new Set([
  "get_notebook",
  "select_notebook",
  "update_notebook",
  "remove_notebook",
]);

export function parseAllowedNotebooks(
  value: string | undefined = process.env.NOTEBOOKLM_ALLOWED_NOTEBOOKS
): ReadonlySet<string> | null {
  if (value === undefined || value.trim() === "") return null;
  const ids = value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return new Set(ids);
}

export function enforceToolPolicy(toolName: string, allowedTools: ReadonlySet<string>): void {
  if (!allowedTools.has(toolName)) {
    throw new PolicyDeniedError(
      "TOOL_NOT_ALLOWED",
      `tool "${toolName}" is not enabled in the active tool profile`
    );
  }
}

export function enforceNotebookPolicy(
  toolName: string,
  args: Record<string, unknown>,
  allowedNotebooks: ReadonlySet<string> | null
): void {
  if (!allowedNotebooks) return;

  if (typeof args.notebook_url === "string") {
    throw new PolicyDeniedError(
      "NOTEBOOK_NOT_ALLOWED",
      "direct notebook_url targets are disabled; use an allowed notebook_id"
    );
  }

  if (NOTEBOOK_TARGET_TOOLS.has(toolName)) {
    const id = args.notebook_id;
    if (typeof id !== "string" || !allowedNotebooks.has(id)) {
      throw new PolicyDeniedError(
        "NOTEBOOK_NOT_ALLOWED",
        "an explicit notebook_id from the allowed list is required"
      );
    }
    return;
  }

  if (NOTEBOOK_ID_TOOLS.has(toolName)) {
    const id = args.id;
    if (typeof id !== "string" || !allowedNotebooks.has(id)) {
      throw new PolicyDeniedError("NOTEBOOK_NOT_ALLOWED", "notebook id is not in the allowed list");
    }
    if (toolName === "update_notebook" && typeof args.url === "string") {
      throw new PolicyDeniedError(
        "NOTEBOOK_NOT_ALLOWED",
        "changing the URL of an allowed notebook is disabled"
      );
    }
  }
}
