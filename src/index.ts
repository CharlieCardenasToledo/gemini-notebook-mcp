#!/usr/bin/env node

/**
 * NotebookLM MCP Server
 *
 * MCP Server for Google NotebookLM - grounded chat through NotebookLM
 * with session support and human-like behavior!
 *
 * Features:
 * - Session-based contextual conversations
 * - Auto re-login on session expiry
 * - Human-like typing and mouse movements
 * - Persistent browser fingerprint
 * - Stealth mode with Patchright
 * - Claude Code integration via npx
 *
 * Usage:
 *   npx notebooklm-mcp
 *   node dist/index.js
 *
 * Environment Variables:
 *   NOTEBOOK_URL - Default NotebookLM notebook URL
 *   AUTO_LOGIN_ENABLED - Enable automatic login (true/false)
 *   LOGIN_EMAIL - Google email for auto-login
 *   LOGIN_PASSWORD - Google password for auto-login
 *   HEADLESS - Run browser in headless mode (true/false)
 *   MAX_SESSIONS - Maximum concurrent sessions (default: 10)
 *   SESSION_TIMEOUT - Session timeout in seconds (default: 900)
 *
 * Based on the Python NotebookLM API implementation
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { randomUUID } from "node:crypto";
import { ArtifactStore } from "./notebooklm/artifact-store.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

import { AuthManager } from "./auth/auth-manager.js";
import { applyAccountToConfig, getRequestedAccount } from "./auth/account-switcher.js";
import { SessionManager } from "./session/session-manager.js";
import { NotebookLibrary } from "./library/notebook-library.js";
import { ToolHandlers, buildToolDefinitions } from "./tools/index.js";
import { ResourceHandlers } from "./resources/resource-handlers.js";
import { SettingsManager } from "./utils/settings-manager.js";
import { CliHandler } from "./utils/cli-handler.js";
import { CONFIG, ensureDirectories } from "./config.js";
import { startHttpTransport, type HttpTransportHandle } from "./transport/http.js";
import {
  parseHttpEnvironmentOptions,
  parseTransportOptions,
  type TransportOptions,
} from "./transport/options.js";
import { hashLogValue, log } from "./utils/logger.js";
import { APP_VERSION } from "./version.js";
import { validateToolArguments } from "./tools/validation.js";
import { classifyError } from "./errors.js";
import { NotebookOperationCoordinator } from "./coordination/operation-coordinator.js";
import { normalizeNotebookUrl } from "./notebooklm/url.js";
import { enforceNotebookPolicy, enforceToolPolicy, parseAllowedNotebooks } from "./tools/policy.js";

/**
 * Tools that drive the shared Chrome profile. They run one at a time per
 * Google principal through the shared coordinator, whichever MCP connection
 * they arrive on. Library-only tools and close_session stay concurrent.
 */
const BROWSER_TOOLS = new Set([
  "ask_question",
  "get_readiness",
  "list_account_notebooks",
  "import_account_notebook",
  "sync_library",
  "reset_session",
  "setup_auth",
  "re_auth",
  "add_source",
  "list_sources",
  "get_source",
  "get_source_status",
  "batch_add_sources",
  "generate_artifact",
  "get_artifact_status",
  "download_artifact",
  "generate_audio",
  "get_audio_status",
  "download_audio",
]);

function notebookLabel(args: Record<string, unknown>): string | undefined {
  if (typeof args.notebook_url === "string") {
    try {
      return normalizeNotebookUrl(args.notebook_url);
    } catch {
      return undefined;
    }
  }
  return typeof args.notebook_id === "string" ? `library:${args.notebook_id}` : undefined;
}

/**
 * Server-level instructions consumed by MCP clients during initialization.
 * Per the MCP spec, these describe **cross-tool workflows, ID flows, and
 * constraints** so an LLM agent can use the server end-to-end without prior
 * context. We deliberately keep individual tool descriptions terse — no
 * duplicating workflow advice across every tool.
 *
 * Reference: modelcontextprotocol typescript-sdk → "Server instructions".
 */
const SERVER_INSTRUCTIONS = `# notebooklm-mcp — research with Google NotebookLM

This server lets an LLM run a fully session-based research workflow against
a NotebookLM notebook (chat using Google's NotebookLM-managed model grounded
on user-uploaded sources, ingest sources, generate Audio Overviews).

## First-run flow

1. \`get_health\` reports whether a readable auth backup exists; it does not
   probe Google. On a first installation run \`setup_auth\` (opens a browser
   tab — user logs in once, cookies persist). Later, only re-authenticate when
   a NotebookLM operation confirms that Google redirected to sign-in.
2. \`add_notebook\` to register a NotebookLM share-URL into the local
   library (the user must provide the URL — see add_notebook for the link
   workflow). Optionally \`select_notebook\` to make it the default.
3. \`ask_question\` — start asking. Save the returned \`session_id\` and
   reuse it for follow-up questions to keep context.

## Notebook ID flow

\`list_notebooks\` / \`search_notebooks\` / \`get_notebook\` all return
notebook objects with an \`id\` field. That \`id\` feeds
\`select_notebook\`, \`update_notebook\`, \`remove_notebook\`, and the
optional \`notebook_id\` argument on \`ask_question\` / \`add_source\` /
audio tools.

## Session ID flow

\`ask_question\` returns \`session_id\` on every call. Pass that same id
back as \`session_id\` on later \`ask_question\` calls to maintain a
conversational context (NotebookLM uses session-RAG so follow-ups get
sharper). \`list_sessions\` enumerates live sessions; \`reset_session\`
clears chat history (same id), \`close_session\` ends a session.

## Service use and turn safety

Browser tools run one at a time per Google account across all connections.
A question NotebookLM accepted is never re-sent: if its answer cannot be
recovered, \`ask_question\` fails with \`SUBMISSION_INDETERMINATE\` and does not
retry. Pass \`fresh_conversation: true\` for an isolated turn (NotebookLM shares
one chat per notebook across tabs). \`get_readiness\` checks live access
without asking a question.

## Source ingestion (multi-source)

Use \`add_source\` for one text, website, or public YouTube source, or
\`batch_add_sources\` for several. Use \`list_sources\` to observe the live
indexing state instead of assuming a fixed delay.

## Audio Overview (async chain — important)

\`generate_audio\` is **non-blocking** by default: it triggers the render
and returns immediately with \`status: "started"\` (or \`"in_progress"\` if
a generation was already running, or \`"ready"\` if one already existed).
Generation typically takes 2–10 minutes.

To complete the workflow, poll \`get_audio_status\` every ~30 s. When it
returns \`status: "ready"\`, call \`download_audio\` with an absolute
\`destination_dir\` to save the file. Calling \`download_audio\` before
\`ready\` will surface a clear error.

For synchronous behaviour pass \`wait_for_completion: true\` to
\`generate_audio\` (legacy mode — blocks for up to \`timeout_ms\`).

The v2.3 persistent equivalent is \`generate_artifact(type="audio_overview")\`.
Keep its \`job_id\`, poll \`get_artifact_status\`, and finish with
\`download_artifact\`. Jobs survive MCP reconnects.

## Constraints

- Notebook and generation limits vary by account and plan; rely on the live
  Google interface rather than a hardcoded allowance.
- Session timeout: ~15 min idle (see \`get_health.session_timeout\`).
- File and Drive picker uploads are not yet exposed. Public YouTube URLs are.
- Audio Overview is the only Studio output currently exposed; Video,
  Presentation, Mindmap, Flashcards, Quiz, Infographic, and Datatable are
  generated by NotebookLM but not yet wrapped by this server.
`;

/**
 * MCP progress tokens are carried in `_meta.progressToken` on the tool-call
 * arguments object. The SDK types arguments as `Record<string, unknown>`,
 * so we narrow defensively.
 */
function extractProgressToken(
  args: Record<string, unknown> | undefined
): string | number | undefined {
  if (!args || typeof args !== "object") return undefined;
  const meta = (args as { _meta?: unknown })._meta;
  if (!meta || typeof meta !== "object") return undefined;
  const token = (meta as { progressToken?: unknown }).progressToken;
  return typeof token === "string" || typeof token === "number" ? token : undefined;
}

/**
 * Main MCP Server Class
 */
class NotebookLMMCPServer {
  private authManager: AuthManager;
  private sessionManager: SessionManager;
  private library: NotebookLibrary;
  private toolHandlers: ToolHandlers;
  private artifactStore: ArtifactStore;
  private resourceHandlers: ResourceHandlers;
  private settingsManager: SettingsManager;
  private toolDefinitions: Tool[];
  private allowedToolNames: ReadonlySet<string>;
  private allowedNotebooks: ReadonlySet<string> | null;
  private coordinator: NotebookOperationCoordinator;
  private connectedServers = new Set<Server>();
  private httpHandle?: HttpTransportHandle;

  constructor(principal = "default") {
    // Initialize managers shared by all MCP protocol sessions.
    this.authManager = new AuthManager();
    this.sessionManager = new SessionManager(this.authManager);
    this.library = new NotebookLibrary();
    this.settingsManager = new SettingsManager();
    this.artifactStore = new ArtifactStore();
    // One coordinator per process: the Chrome profile belongs to a single
    // Google principal, whatever MCP connection a request arrives on.
    this.coordinator = new NotebookOperationCoordinator(principal, {
      maxQueue: CONFIG.maxQueuedOperations,
    });

    this.toolHandlers = new ToolHandlers(
      this.sessionManager,
      this.authManager,
      this.library,
      "local-stdio-client",
      this.artifactStore,
      this.coordinator
    );
    this.resourceHandlers = new ResourceHandlers(this.library);

    const allTools = buildToolDefinitions() as Tool[];
    this.toolDefinitions = this.settingsManager.filterTools(allTools);
    this.allowedToolNames = new Set(this.toolDefinitions.map((tool) => tool.name));
    this.allowedNotebooks = parseAllowedNotebooks();
    if (this.allowedNotebooks) {
      log.info(`  Notebook allowlist: ${this.allowedNotebooks.size} notebook(s)`);
    }

    this.setupShutdownHandlers();

    const activeSettings = this.settingsManager.getEffectiveSettings();
    log.info("🚀 NotebookLM MCP Server initialized");
    log.info(`  Version: ${APP_VERSION}`);
    log.info(`  Node: ${process.version}`);
    log.info(`  Platform: ${process.platform}`);
    log.info(`  Profile: ${activeSettings.profile} (${this.toolDefinitions.length} tools active)`);
  }

  private createProtocolServer(): Server {
    const server = new Server(
      {
        name: "notebooklm-mcp",
        version: APP_VERSION,
      },
      {
        capabilities: {
          tools: {},
          resources: {},
          prompts: {},
          completions: {}, // Required for completion/complete support
          logging: {},
        },
        // MCP-spec server instructions (clients merge into the system prompt).
        // Use these for cross-tool workflow guidance — do not duplicate
        // information that already lives in individual tool descriptions.
        instructions: SERVER_INSTRUCTIONS,
      }
    );
    const ownerId = randomUUID();
    const toolHandlers = new ToolHandlers(
      this.sessionManager,
      this.authManager,
      this.library,
      ownerId,
      this.artifactStore,
      this.coordinator
    );
    this.setupHandlers(server, toolHandlers);
    this.connectedServers.add(server);
    server.onclose = () => {
      this.connectedServers.delete(server);
    };
    return server;
  }

  /**
   * Setup MCP request handlers
   */
  private setupHandlers(server: Server, toolHandlers: ToolHandlers): void {
    // Register Resource Handlers (Resources, Templates, Completions)
    this.resourceHandlers.registerHandlers(server);

    // List available tools
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      log.info("📋 [MCP] list_tools request received");
      return {
        tools: this.toolDefinitions,
      };
    });

    // Handle tool calls
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const { name, arguments: rawArgs } = request.params;
      const progressToken = extractProgressToken(rawArgs);

      log.info(`🔧 [MCP] Tool call: ${name}`);
      if (progressToken !== undefined) {
        log.info(`  📊 Progress token: ${progressToken}`);
      }

      // Create progress callback function
      const sendProgress = async (message: string, progress?: number, total?: number) => {
        if (progressToken !== undefined) {
          try {
            await extra.sendNotification({
              method: "notifications/progress",
              params: {
                progressToken,
                message,
                ...(progress !== undefined && { progress }),
                ...(total !== undefined && { total }),
              },
            });
            log.dim(`  📊 Progress: ${message}`);
          } catch (error) {
            // Progress is best-effort. Losing an Inspector/client connection
            // must not cancel authentication or another long operation.
            log.warning(`⚠️  Could not deliver progress notification: ${error}`);
          }
        }
      };

      try {
        enforceToolPolicy(name, this.allowedToolNames);
        const args = validateToolArguments(name, rawArgs);
        enforceNotebookPolicy(name, args, this.allowedNotebooks);

        const execute = async () => {
          let result;
          switch (name) {
            case "ask_question":
              result = await toolHandlers.handleAskQuestion(
                args as {
                  question: string;
                  session_id?: string;
                  notebook_id?: string;
                  notebook_url?: string;
                  show_browser?: boolean;
                  source_format?: "none" | "inline" | "footnotes" | "json";
                  clean?: boolean;
                  max_length?: number;
                  fresh_conversation?: boolean;
                },
                sendProgress,
                extra.signal
              );
              break;

            case "get_readiness":
              result = await toolHandlers.handleGetReadiness(
                args as {
                  notebook_id?: string;
                  check_notebook?: boolean;
                  include_sources?: boolean;
                },
                extra.signal
              );
              break;

            case "add_notebook":
              result = await toolHandlers.handleAddNotebook(
                args as {
                  url: string;
                  name: string;
                  description: string;
                  topics: string[];
                  content_types?: string[];
                  use_cases?: string[];
                  tags?: string[];
                }
              );
              break;

            case "list_notebooks":
              result = await toolHandlers.handleListNotebooks();
              break;

            case "list_account_notebooks":
              result = await toolHandlers.handleListAccountNotebooks(extra.signal);
              break;

            case "import_account_notebook":
              result = await toolHandlers.handleImportAccountNotebook(
                args as {
                  google_notebook_id: string;
                  description?: string;
                  topics?: string[];
                  content_types?: string[];
                  use_cases?: string[];
                  tags?: string[];
                },
                extra.signal
              );
              break;

            case "sync_library":
              result = await toolHandlers.handleSyncLibrary(
                args as { apply?: boolean },
                extra.signal
              );
              break;

            case "get_notebook":
              result = await toolHandlers.handleGetNotebook(args as { id: string });
              break;

            case "select_notebook":
              result = await toolHandlers.handleSelectNotebook(args as { id: string });
              break;

            case "update_notebook":
              result = await toolHandlers.handleUpdateNotebook(
                args as {
                  id: string;
                  name?: string;
                  description?: string;
                  topics?: string[];
                  content_types?: string[];
                  use_cases?: string[];
                  tags?: string[];
                  url?: string;
                }
              );
              break;

            case "remove_notebook":
              result = await toolHandlers.handleRemoveNotebook(args as { id: string });
              break;

            case "search_notebooks":
              result = await toolHandlers.handleSearchNotebooks(args as { query: string });
              break;

            case "get_library_stats":
              result = await toolHandlers.handleGetLibraryStats();
              break;

            case "list_sessions":
              result = await toolHandlers.handleListSessions();
              break;

            case "close_session":
              result = await toolHandlers.handleCloseSession(args as { session_id: string });
              break;

            case "reset_session":
              result = await toolHandlers.handleResetSession(
                args as { session_id: string },
                extra.signal
              );
              break;

            case "get_health":
              result = await toolHandlers.handleGetHealth();
              break;

            case "setup_auth":
              result = await toolHandlers.handleSetupAuth(
                args as { show_browser?: boolean },
                sendProgress,
                extra.signal
              );
              break;

            case "re_auth":
              result = await toolHandlers.handleReAuth(
                args as { show_browser?: boolean },
                sendProgress,
                extra.signal
              );
              break;

            case "cleanup_data":
              result = await toolHandlers.handleCleanupData(
                args as {
                  confirm: boolean;
                  preserve_library?: boolean;
                  preview_token?: string;
                }
              );
              break;

            case "add_source":
              result = await toolHandlers.handleAddSource(
                args as {
                  type: "url" | "text" | "youtube";
                  content: string;
                  title?: string;
                  session_id?: string;
                  notebook_id?: string;
                  notebook_url?: string;
                },
                extra.signal
              );
              break;

            case "list_sources":
              result = await toolHandlers.handleListSources(
                args as {
                  session_id?: string;
                  notebook_id?: string;
                  notebook_url?: string;
                  show_browser?: boolean;
                },
                extra.signal
              );
              break;

            case "get_source":
            case "get_source_status":
              result = await toolHandlers.handleGetSource(
                args as {
                  source_id?: string;
                  name?: string;
                  session_id?: string;
                  notebook_id?: string;
                  notebook_url?: string;
                  show_browser?: boolean;
                },
                extra.signal
              );
              break;

            case "batch_add_sources":
              result = await toolHandlers.handleBatchAddSources(
                args as {
                  sources: Array<{
                    type: "url" | "text" | "youtube";
                    content: string;
                    title?: string;
                  }>;
                  stop_on_error?: boolean;
                  session_id?: string;
                  notebook_id?: string;
                  notebook_url?: string;
                  show_browser?: boolean;
                },
                extra.signal
              );
              break;

            case "generate_artifact":
              result = await toolHandlers.handleGenerateArtifact(
                args as {
                  type: "audio_overview";
                  custom_prompt?: string;
                  wait_for_completion?: boolean;
                  timeout_ms?: number;
                  session_id?: string;
                  notebook_id?: string;
                  notebook_url?: string;
                  show_browser?: boolean;
                },
                extra.signal
              );
              break;

            case "list_artifacts":
              result = await toolHandlers.handleListArtifacts(
                args as { notebook_id?: string; notebook_url?: string }
              );
              break;

            case "get_artifact_status":
              result = await toolHandlers.handleGetArtifactStatus(
                args as { job_id: string; show_browser?: boolean },
                extra.signal
              );
              break;

            case "download_artifact":
              result = await toolHandlers.handleDownloadArtifact(
                args as { job_id: string; destination_dir: string; show_browser?: boolean },
                extra.signal
              );
              break;

            case "generate_audio":
              result = await toolHandlers.handleGenerateAudio(
                args as {
                  custom_prompt?: string;
                  timeout_ms?: number;
                  wait_for_completion?: boolean;
                  session_id?: string;
                  notebook_id?: string;
                  notebook_url?: string;
                  show_browser?: boolean;
                },
                extra.signal
              );
              break;

            case "get_audio_status":
              result = await toolHandlers.handleGetAudioStatus(
                args as {
                  session_id?: string;
                  notebook_id?: string;
                  notebook_url?: string;
                  show_browser?: boolean;
                },
                extra.signal
              );
              break;

            case "download_audio":
              result = await toolHandlers.handleDownloadAudio(
                args as {
                  destination_dir: string;
                  session_id?: string;
                  notebook_id?: string;
                  notebook_url?: string;
                  show_browser?: boolean;
                },
                extra.signal
              );
              break;

            default:
              log.error(`❌ [MCP] Unknown tool: ${name}`);
              throw new Error(`Unknown tool: ${name}`);
          }
          return result;
        };

        const result = BROWSER_TOOLS.has(name)
          ? await this.coordinator.run(
              { operation: name, notebook: notebookLabel(args) },
              execute,
              extra.signal
            )
          : await execute();

        const payload =
          result.success === false && result.error && !result.error_details
            ? { ...result, error_details: classifyError(result.error) }
            : result;

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(payload, null, 2),
            },
          ],
          structuredContent: payload,
          isError: payload.success === false,
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        const errorDetails = classifyError(error);
        log.error(`❌ [MCP] Tool execution error: ${errorMessage}`);

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: false,
                  error: errorMessage,
                  error_details: errorDetails,
                },
                null,
                2
              ),
            },
          ],
          structuredContent: {
            success: false,
            error: errorMessage,
            error_details: errorDetails,
          },
          isError: true,
        };
      }
    });
  }

  /**
   * Setup graceful shutdown handlers
   */
  private setupShutdownHandlers(): void {
    let shuttingDown = false;

    const shutdown = async (signal: string) => {
      if (shuttingDown) {
        return;
      }
      shuttingDown = true;

      log.info(`\n🛑 Received ${signal}, shutting down gracefully...`);

      // Hard ceiling on cleanup so a wedged browser context can't keep the
      // process alive (issue #29 — orphan Chrome on macOS after MCP reconnects).
      // After 5 s we give up gracefully and let `process.exit` reap children.
      const watchdog = setTimeout(() => {
        log.error("⏱️  Shutdown stalled — forcing exit (issue #29 watchdog)");
        process.exit(1);
      }, 5_000);
      watchdog.unref();

      try {
        this.coordinator.drain();
        if (this.httpHandle) {
          await this.httpHandle.close();
          this.httpHandle = undefined;
        }
        await this.toolHandlers.cleanup();
        for (const server of Array.from(this.connectedServers)) {
          await server.close();
        }
        this.connectedServers.clear();
        log.success("✅ Shutdown complete");
        clearTimeout(watchdog);
        process.exit(0);
      } catch (error) {
        log.error(`❌ Error during shutdown: ${error}`);
        clearTimeout(watchdog);
        process.exit(1);
      }
    };

    const requestShutdown = (signal: string) => {
      void shutdown(signal);
    };

    process.on("SIGINT", () => requestShutdown("SIGINT"));
    process.on("SIGTERM", () => requestShutdown("SIGTERM"));

    process.on("uncaughtException", (error) => {
      log.error(`💥 Uncaught exception: ${error}`);
      log.error(error.stack || "");
      requestShutdown("uncaughtException");
    });

    process.on("unhandledRejection", (reason, promise) => {
      log.error(`💥 Unhandled rejection at: ${promise}`);
      log.error(`Reason: ${reason}`);
      requestShutdown("unhandledRejection");
    });
  }

  /**
   * Start the MCP server using stdio (default) or HTTP transport (issue #4).
   */
  async start(options: TransportOptions = { kind: "stdio" }): Promise<void> {
    log.info("🎯 Starting NotebookLM MCP Server...");
    log.info("");
    log.info("📝 Configuration:");
    log.diagnostic("Config directory", CONFIG.configDir);
    log.diagnostic("Data directory", CONFIG.dataDir);
    log.info(`  Headless: ${CONFIG.headless}`);
    log.info(`  Max Sessions: ${CONFIG.maxSessions}`);
    log.info(`  Session Timeout: ${CONFIG.sessionTimeout}s`);
    log.info(`  Stealth: ${CONFIG.stealthEnabled}`);
    log.info(`  Transport: ${options.kind}`);
    log.info("");

    if (options.kind === "http") {
      this.httpHandle = await startHttpTransport({
        port: options.port,
        host: options.host,
        ...parseHttpEnvironmentOptions(),
        readiness: async () => ({
          auth_state_present: await this.authManager.hasSavedState().catch(() => false),
          queue: this.coordinator.snapshot(),
        }),
        connect: async (transport) => {
          const server = this.createProtocolServer();
          try {
            await server.connect(transport);
          } catch (error) {
            this.connectedServers.delete(server);
            throw error;
          }
        },
      });
      log.success("✅ MCP Server connected via Streamable HTTP");
    } else {
      const transport = new StdioServerTransport();
      const server = this.createProtocolServer();
      await server.connect(transport);
      log.success("✅ MCP Server connected via stdio");
    }

    log.success("🎉 Ready to receive requests from Claude Code!");
    log.info("");
    log.info("💡 Available tools:");
    for (const tool of this.toolDefinitions) {
      const desc = tool.description ? tool.description.split("\n")[0] : "No description";
      log.info(`  - ${tool.name}: ${desc.substring(0, 80)}...`);
    }
    log.info("");
    log.info("📖 For documentation, see: README.md");
    log.info("");
  }
}

/**
 * Main entry point
 */
async function main() {
  // Handle CLI commands
  const args = process.argv.slice(2);
  if (args.length > 0 && args[0] === "config") {
    const cli = new CliHandler();
    await cli.handleCommand(args);
    process.exit(0);
  }

  // Apply --account / NOTEBOOKLM_ACCOUNT before any directory or browser is
  // touched (issue #2). The account-switcher rewrites CONFIG paths so each
  // Google account gets an isolated Chrome profile + auth state directory.
  const account = getRequestedAccount();
  if (account) {
    applyAccountToConfig(CONFIG, account);
    log.info(`👤 Account profile active: ${hashLogValue(account)}`);
  }
  ensureDirectories();

  // Print banner
  console.error("╔══════════════════════════════════════════════════════════╗");
  console.error("║                                                          ║");
  console.error(`║           NotebookLM MCP Server v${APP_VERSION.padEnd(24)}║`);
  console.error("║                                                          ║");
  console.error("║   Grounded chat through Google NotebookLM via MCP       ║");
  console.error("║                                                          ║");
  console.error("╚══════════════════════════════════════════════════════════╝");
  console.error("");

  try {
    const transportOptions = parseTransportOptions(args);
    const server = new NotebookLMMCPServer(account ?? "default");
    await server.start(transportOptions);
  } catch (error) {
    log.error(`💥 Fatal error starting server: ${error}`);
    if (error instanceof Error) {
      log.error(error.stack || "");
    }
    process.exit(1);
  }
}

// Run the server
main();
