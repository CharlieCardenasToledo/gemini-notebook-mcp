import assert from "node:assert/strict";
import test from "node:test";
import type { AuthManager } from "../src/auth/auth-manager.js";
import type { NotebookLibrary } from "../src/library/notebook-library.js";
import type { SessionManager } from "../src/session/session-manager.js";
import type { TurnTracker } from "../src/session/browser-session.js";
import { createTurnTracker, toTurnAwareError } from "../src/session/browser-session.js";
import {
  CoordinatorQueueFullError,
  NotebookOperationCoordinator,
} from "../src/coordination/operation-coordinator.js";
import {
  OperationCancelledError,
  SubmissionIndeterminateError,
  classifyError,
} from "../src/errors.js";
import { ToolHandlers, isSafeToRetryBeforeSubmission } from "../src/tools/handlers.js";
import {
  enforceNotebookPolicy,
  enforceToolPolicy,
  parseAllowedNotebooks,
} from "../src/tools/policy.js";

const NOTEBOOK = "https://notebook.google.com/notebook/11111111-2222-3333-4444-555555555555";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

// ─── Coordinator ────────────────────────────────────────────────────────────

test("coordinator serialises operations in FIFO order across callers", async () => {
  const coordinator = new NotebookOperationCoordinator("principal");
  const order: string[] = [];
  let active = 0;
  let maxActive = 0;
  const gate = deferred();

  const op = (label: string, wait?: Promise<void>) => async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    order.push(`start:${label}`);
    if (wait) await wait;
    await new Promise((r) => setImmediate(r));
    order.push(`end:${label}`);
    active--;
    return label;
  };

  const first = coordinator.run({ operation: "a" }, op("a", gate.promise));
  const second = coordinator.run({ operation: "b" }, op("b"));
  const third = coordinator.run({ operation: "c" }, op("c"));
  await new Promise((r) => setImmediate(r));
  assert.equal(coordinator.snapshot().queued, 2);
  assert.equal(coordinator.snapshot().active?.operation, "a");

  gate.resolve();
  assert.deepEqual(await Promise.all([first, second, third]), ["a", "b", "c"]);
  assert.equal(maxActive, 1);
  assert.deepEqual(order, ["start:a", "end:a", "start:b", "end:b", "start:c", "end:c"]);
  assert.equal(coordinator.snapshot().completed, 3);
  assert.equal(coordinator.snapshot().active, null);
});

test("coordinator releases the slot when an operation fails", async () => {
  const coordinator = new NotebookOperationCoordinator();
  await assert.rejects(
    coordinator.run({ operation: "boom" }, async () => {
      throw new Error("boom");
    })
  );
  assert.equal(await coordinator.run({ operation: "next" }, async () => "ok"), "ok");
  assert.equal(coordinator.snapshot().failed, 1);
});

test("cancelling a queued operation removes it without running it", async () => {
  const coordinator = new NotebookOperationCoordinator();
  const gate = deferred();
  let ranCancelled = false;
  const controller = new AbortController();

  const first = coordinator.run({ operation: "hold" }, () => gate.promise);
  const cancelled = coordinator.run(
    { operation: "cancelled" },
    async () => {
      ranCancelled = true;
    },
    controller.signal
  );
  const after = coordinator.run({ operation: "after" }, async () => "after");

  controller.abort();
  await assert.rejects(cancelled, OperationCancelledError);
  assert.equal(coordinator.snapshot().queued, 1);

  gate.resolve();
  await first;
  assert.equal(await after, "after");
  assert.equal(ranCancelled, false);
});

test("coordinator rejects new work when the queue is full", async () => {
  const coordinator = new NotebookOperationCoordinator("p", { maxQueue: 1 });
  const gate = deferred();
  const hold = coordinator.run({ operation: "hold" }, () => gate.promise);
  const queued = coordinator.run({ operation: "queued" }, async () => undefined);
  await assert.rejects(
    coordinator.run({ operation: "overflow" }, async () => undefined),
    CoordinatorQueueFullError
  );
  assert.equal(classifyError(new CoordinatorQueueFullError(1)).code, "QUEUE_FULL");
  gate.resolve();
  await Promise.all([hold, queued]);
});

test("drain rejects waiting operations on shutdown", async () => {
  const coordinator = new NotebookOperationCoordinator();
  const gate = deferred();
  const hold = coordinator.run({ operation: "hold" }, () => gate.promise);
  const waiting = coordinator.run({ operation: "waiting" }, async () => "never");
  coordinator.drain();
  await assert.rejects(waiting, OperationCancelledError);
  gate.resolve();
  await hold;
});

// ─── ask_question turn lifecycle ────────────────────────────────────────────

type AskBehaviour = (turn: TurnTracker, call: number) => Promise<string>;

interface FakeSessionStats {
  created: number;
  asks: number;
  resets: number;
  closed: number;
  maxConcurrentAsks: number;
}

function createHandlers(
  behaviour: AskBehaviour,
  coordinator = new NotebookOperationCoordinator(),
  stats: FakeSessionStats = {
    created: 0,
    asks: 0,
    resets: 0,
    closed: 0,
    maxConcurrentAsks: 0,
  }
) {
  let concurrent = 0;
  const sessions = {
    getOrCreateSession: async (_id: string | undefined, url: string | undefined) => {
      stats.created++;
      const sessionId = `00000000-0000-4000-8000-00000000000${stats.created}`;
      return {
        sessionId,
        notebookUrl: url ?? NOTEBOOK,
        reset: async () => {
          stats.resets++;
        },
        getInfo: () => ({ age_seconds: 1, message_count: 1, last_activity: Date.now() }),
        askAndExtractCitations: async (
          _question: string,
          _format: string,
          _progress: unknown,
          _signal: AbortSignal | undefined,
          turn: TurnTracker
        ) => {
          concurrent++;
          stats.maxConcurrentAsks = Math.max(stats.maxConcurrentAsks, concurrent);
          try {
            stats.asks++;
            const answer = await behaviour(turn, stats.asks);
            turn.state = "citations_extracted";
            return { citations: [], formattedAnswer: answer };
          } catch (error) {
            throw toTurnAwareError(error, turn);
          } finally {
            concurrent--;
          }
        },
      };
    },
    closeSession: async () => {
      stats.closed++;
      return true;
    },
    getStats: () => ({ active_sessions: 0, max_sessions: 10 }),
  } as unknown as SessionManager;
  const auth = { hasSavedState: async () => true } as unknown as AuthManager;
  const library = {
    getActiveNotebook: () => null,
    incrementUseCount: () => null,
  } as unknown as NotebookLibrary;

  return {
    handlers: new ToolHandlers(sessions, auth, library, "owner", undefined, coordinator),
    stats,
  };
}

test("a submitted turn that times out is reported as indeterminate and never re-sent", async () => {
  const { handlers, stats } = createHandlers(async (turn) => {
    turn.state = "submitted";
    throw new Error("TIMEOUT: ask_question exceeded 660000ms");
  });

  const result = await handlers.handleAskQuestion({ question: "hola", notebook_url: NOTEBOOK });

  assert.equal(result.success, false);
  assert.equal(result.error_details?.code, "SUBMISSION_INDETERMINATE");
  assert.equal(result.error_details?.retryable, false);
  assert.equal(result.turn_state, "submitted");
  assert.equal(stats.asks, 1, "the question must not be typed twice");
  assert.equal(stats.created, 1);
  assert.equal(stats.closed, 1);
  assert.equal(handlers.coordinator.isDirty(NOTEBOOK), true);
});

test("a dirty notebook is cleared and verified before the next question", async () => {
  const coordinator = new NotebookOperationCoordinator();
  coordinator.markDirty(NOTEBOOK);
  const { handlers, stats } = createHandlers(async () => "respuesta", coordinator);

  const result = await handlers.handleAskQuestion({ question: "hola", notebook_url: NOTEBOOK });

  assert.equal(result.success, true);
  assert.equal(stats.resets, 1);
  assert.equal(result.data?.conversation_cleared, true);
  assert.equal(coordinator.isDirty(NOTEBOOK), false);
});

test("fresh_conversation clears history even on a clean notebook", async () => {
  const { handlers, stats } = createHandlers(async () => "respuesta");
  const result = await handlers.handleAskQuestion({
    question: "hola",
    notebook_url: NOTEBOOK,
    fresh_conversation: true,
  });
  assert.equal(result.success, true);
  assert.equal(stats.resets, 1);
  assert.equal(result.data?.conversation_cleared, true);
});

test("a browser crash before submission is retried once on a fresh session", async () => {
  const { handlers, stats } = createHandlers(async (_turn, call) => {
    if (call === 1) throw new Error("Target page, context or browser has been closed");
    return "segunda";
  });

  const result = await handlers.handleAskQuestion({ question: "hola", notebook_url: NOTEBOOK });

  assert.equal(result.success, true);
  assert.equal(result.data?.answer_text, "segunda");
  assert.equal(stats.created, 2);
  assert.equal(handlers.coordinator.isDirty(NOTEBOOK), false);
});

test("cancellation after submission marks the notebook dirty without retrying", async () => {
  const { handlers, stats } = createHandlers(async (turn) => {
    turn.state = "submitted";
    throw new OperationCancelledError();
  });
  const result = await handlers.handleAskQuestion({ question: "hola", notebook_url: NOTEBOOK });
  assert.equal(result.error_details?.code, "CANCELLED");
  assert.equal(result.turn_state, "submitted");
  assert.equal(stats.asks, 1);
  assert.equal(handlers.coordinator.isDirty(NOTEBOOK), true);
});

test("successful answers expose answer_text without the AI marker", async () => {
  const { handlers } = createHandlers(async () => "Winia nuwe");
  const result = await handlers.handleAskQuestion({ question: "hola", notebook_url: NOTEBOOK });
  assert.equal(result.success, true);
  assert.equal(result.data?.answer_text, "Winia nuwe");
  assert.match(result.data?.answer ?? "", /AI-GENERATED/);
  assert.equal(result.data?.turn_state, "completed");
  assert.match(result.data?.turn_id ?? "", /^[0-9a-f-]{36}$/);
  assert.equal(result.data?._provenance?.provider, "google-notebooklm");
});

test("two connections sharing the coordinator never overlap browser turns", async () => {
  const coordinator = new NotebookOperationCoordinator();
  const stats: FakeSessionStats = {
    created: 0,
    asks: 0,
    resets: 0,
    closed: 0,
    maxConcurrentAsks: 0,
  };
  const slow: AskBehaviour = async (_turn, call) => {
    await new Promise((r) => setTimeout(r, 5));
    return `answer-${call}`;
  };
  const connectionA = createHandlers(slow, coordinator, stats).handlers;
  const connectionB = createHandlers(slow, coordinator, stats).handlers;

  // The dispatcher wraps every browser tool in coordinator.run.
  const call = (handlers: ToolHandlers, question: string) =>
    coordinator.run({ operation: "ask_question" }, () =>
      handlers.handleAskQuestion({ question, notebook_url: NOTEBOOK })
    );

  const results = await Promise.all([
    call(connectionA, "uno"),
    call(connectionB, "dos"),
    call(connectionA, "tres"),
    call(connectionB, "cuatro"),
  ]);

  assert.equal(stats.maxConcurrentAsks, 1);
  assert.deepEqual(
    results.map((r) => r.data?.answer_text),
    ["answer-1", "answer-2", "answer-3", "answer-4"]
  );
});

test("retry guard allows only transient failures before submission", () => {
  assert.equal(
    isSafeToRetryBeforeSubmission(new Error("page has been closed"), "not_submitted"),
    true
  );
  assert.equal(isSafeToRetryBeforeSubmission(new Error("TIMEOUT: x"), "not_submitted"), true);
  assert.equal(isSafeToRetryBeforeSubmission(new Error("TIMEOUT: x"), "submitted"), false);
  assert.equal(isSafeToRetryBeforeSubmission(new Error("AUTH_REQUIRED"), "not_submitted"), false);
});

test("toTurnAwareError keeps pre-submission errors and wraps later ones", () => {
  const before = createTurnTracker();
  const original = new Error("page has been closed");
  assert.equal(toTurnAwareError(original, before), original);

  const after = createTurnTracker();
  after.state = "answer_observed";
  const wrapped = toTurnAwareError(new Error("citation panel crashed"), after);
  assert.ok(wrapped instanceof SubmissionIndeterminateError);
  assert.equal((wrapped as SubmissionIndeterminateError).turnState, "answer_observed");
});

// ─── Policy ─────────────────────────────────────────────────────────────────

test("tool policy rejects tools outside the active profile at call time", () => {
  const allowed = new Set(["ask_question", "get_readiness"]);
  assert.doesNotThrow(() => enforceToolPolicy("ask_question", allowed));
  assert.throws(() => enforceToolPolicy("cleanup_data", allowed), /TOOL_NOT_ALLOWED/);
  try {
    enforceToolPolicy("setup_auth", allowed);
  } catch (error) {
    assert.equal(classifyError(error).code, "TOOL_NOT_ALLOWED");
  }
});

test("notebook policy requires an explicit allowed notebook_id", () => {
  const allowed = parseAllowedNotebooks(" shuar-r1 , shuar-r2 ");
  assert.deepEqual([...(allowed ?? [])], ["shuar-r1", "shuar-r2"]);
  assert.equal(parseAllowedNotebooks(""), null);
  assert.equal(parseAllowedNotebooks(undefined), null);

  assert.doesNotThrow(() =>
    enforceNotebookPolicy("ask_question", { question: "q", notebook_id: "shuar-r1" }, allowed)
  );
  assert.throws(
    () => enforceNotebookPolicy("ask_question", { question: "q" }, allowed),
    /NOTEBOOK_NOT_ALLOWED/
  );
  assert.throws(
    () => enforceNotebookPolicy("ask_question", { question: "q", notebook_id: "other" }, allowed),
    /NOTEBOOK_NOT_ALLOWED/
  );
  assert.throws(
    () =>
      enforceNotebookPolicy(
        "list_sources",
        { notebook_id: "shuar-r1", notebook_url: NOTEBOOK },
        allowed
      ),
    /notebook_url/
  );
  assert.throws(() => enforceNotebookPolicy("get_notebook", { id: "other" }, allowed));
  assert.doesNotThrow(() => enforceNotebookPolicy("get_notebook", { id: "shuar-r2" }, allowed));
  assert.doesNotThrow(() => enforceNotebookPolicy("list_notebooks", {}, allowed));
  // Without an allowlist the policy is inert.
  assert.doesNotThrow(() => enforceNotebookPolicy("ask_question", { question: "q" }, null));
});
