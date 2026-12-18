import { afterAll, vi } from 'vitest';

// Preact flushes passive effects (useEffect) on an afterPaint timer:
// requestAnimationFrame with a 35ms setTimeout fallback, then a
// setTimeout(0) for the flush itself. Component tests unmount
// synchronously, so a render near the end of a file can leave that
// timer pending. If it fires after Vitest tears down the jsdom
// environment, the effect runs with no `window` and the whole run
// fails with an unhandled "window is not defined" from preact/hooks,
// even though every test passed (issue #201).
//
// Drain pending effect flushes once per file, in afterAll, while the
// environment is still alive. The wait must outlast the 35ms fallback
// plus the flush macrotask; an effect that setStates can schedule a
// further render/effect cycle, so allow several cycles. This is a
// wide margin over one cycle, not a proof: the flush is a second
// timer hop armed when the first fires, so an event-loop stall
// longer than the whole wait could still let the drain resolve
// first. The pending queue is not observable, so a bounded wait is
// the available mechanism; it removes the race at any plausible load.
//
// Node-environment files have no window and nothing to drain. Files
// that end with fake timers installed cannot drain by waiting; none
// of them render components, so skip rather than hang the hook.
export async function drainPassiveEffects(): Promise<void> {
  if (typeof window === 'undefined' || vi.isFakeTimers()) return;
  await new Promise<void>((resolve) => setTimeout(resolve, 150));
}

afterAll(drainPassiveEffects);
