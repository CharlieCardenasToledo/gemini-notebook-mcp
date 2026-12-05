/**
 * NotebookOperationCoordinator
 *
 * One instance per server process, shared by every MCP protocol connection.
 * It serialises browser work per Google principal: the persistent Chrome
 * profile belongs to exactly one account, and NotebookLM's chat panel, source
 * selection and ingestion dialogs are page-global state. Two connections that
 * each held their own in-memory queue (the pre-2.5 behaviour) could still
 * interleave and capture each other's answers or citations.
 *
 * Responsibilities:
 * - FIFO exclusion per principal key, independent of the MCP connection.
 * - Cancellation while waiting removes the waiter without running it.
 * - "Dirty" notebooks: when a turn was submitted but its outcome is unknown
 *   (timeout or cancellation after submission), the next question on that
 *   notebook must start from a verified clean conversation so a late answer
 *   from the abandoned turn cannot be captured by another job.
 */

import { OperationCancelledError } from "../errors.js";

export interface CoordinatorOperationInfo {
  /** Tool or internal operation name, for observability only. */
  operation: string;
  /** Normalised notebook URL when known. Never returned to public clients. */
  notebook?: string;
}

export interface CoordinatorSnapshot {
  principal: string;
  active: (CoordinatorOperationInfo & { started_at: number; running_ms: number }) | null;
  queued: number;
  max_queue: number;
  dirty_notebooks: number;
  completed: number;
  failed: number;
}

export class CoordinatorQueueFullError extends Error {
  readonly code = "QUEUE_FULL";

  constructor(maxQueue: number) {
    super(`QUEUE_FULL: browser operation queue is full (maximum ${maxQueue} waiting operations)`);
    this.name = "CoordinatorQueueFullError";
  }
}

interface Waiter {
  info: CoordinatorOperationInfo;
  start: () => void;
  cancel: (error: Error) => void;
}

interface PrincipalState {
  active: (CoordinatorOperationInfo & { started_at: number }) | null;
  queue: Waiter[];
  completed: number;
  failed: number;
}

export interface NotebookOperationCoordinatorOptions {
  /** Maximum operations waiting (not counting the running one). Default 32. */
  maxQueue?: number;
}

export class NotebookOperationCoordinator {
  private readonly principals = new Map<string, PrincipalState>();
  private readonly dirty = new Set<string>();
  private readonly maxQueue: number;

  constructor(
    private readonly defaultPrincipal: string = "default",
    options: NotebookOperationCoordinatorOptions = {}
  ) {
    this.maxQueue = options.maxQueue ?? 32;
  }

  get principal(): string {
    return this.defaultPrincipal;
  }

  /**
   * Run `operation` once every earlier operation for the same principal has
   * settled. Rejects with OperationCancelledError if `signal` aborts before the
   * operation starts; once started, cancellation is the operation's concern.
   */
  async run<T>(
    info: CoordinatorOperationInfo,
    operation: () => Promise<T>,
    signal?: AbortSignal,
    principal: string = this.defaultPrincipal
  ): Promise<T> {
    if (signal?.aborted) throw new OperationCancelledError();
    const state = this.stateFor(principal);

    if (state.active) {
      if (state.queue.length >= this.maxQueue) {
        throw new CoordinatorQueueFullError(this.maxQueue);
      }
      await new Promise<void>((resolve, reject) => {
        const waiter: Waiter = {
          info,
          start: () => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          },
          cancel: (error) => {
            signal?.removeEventListener("abort", onAbort);
            reject(error);
          },
        };
        const onAbort = () => {
          const index = state.queue.indexOf(waiter);
          if (index >= 0) state.queue.splice(index, 1);
          waiter.cancel(new OperationCancelledError());
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        state.queue.push(waiter);
      });
    }

    // Either the slot was free, or the previous holder handed it to us.
    state.active = { ...info, started_at: Date.now() };
    try {
      const value = await operation();
      state.completed++;
      return value;
    } catch (error) {
      state.failed++;
      throw error;
    } finally {
      state.active = null;
      const next = state.queue.shift();
      if (next) {
        // Reserve the slot synchronously so a new caller cannot overtake the
        // waiter that has been queued the longest.
        state.active = { ...next.info, started_at: Date.now() };
        next.start();
      }
    }
  }

  /** The notebook had a submitted turn whose outcome is unknown. */
  markDirty(notebook: string): void {
    this.dirty.add(notebook);
  }

  isDirty(notebook: string): boolean {
    return this.dirty.has(notebook);
  }

  /** Called only after a clean conversation was verified on the notebook. */
  markClean(notebook: string): void {
    this.dirty.delete(notebook);
  }

  snapshot(principal: string = this.defaultPrincipal): CoordinatorSnapshot {
    const state = this.stateFor(principal);
    const now = Date.now();
    return {
      principal,
      active: state.active
        ? {
            operation: state.active.operation,
            ...(state.active.notebook && { notebook: state.active.notebook }),
            started_at: state.active.started_at,
            running_ms: now - state.active.started_at,
          }
        : null,
      queued: state.queue.length,
      max_queue: this.maxQueue,
      dirty_notebooks: this.dirty.size,
      completed: state.completed,
      failed: state.failed,
    };
  }

  /** Reject every waiter (used on shutdown). The running operation is untouched. */
  drain(error: Error = new OperationCancelledError("Server is shutting down")): void {
    for (const state of this.principals.values()) {
      const waiters = state.queue.splice(0);
      for (const waiter of waiters) waiter.cancel(error);
    }
  }

  private stateFor(principal: string): PrincipalState {
    let state = this.principals.get(principal);
    if (!state) {
      state = { active: null, queue: [], completed: 0, failed: 0 };
      this.principals.set(principal, state);
    }
    return state;
  }
}
