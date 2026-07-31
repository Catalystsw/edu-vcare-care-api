import {PromiseTimeoutError, withTimeout} from '../../../src/pkg/utils/promise';

// Unit: `withTimeout` is the reason "fail closed" actually FAILS on this path. `ioredis` queues
// commands and retries the CONNECTION when Redis is unreachable, so an unbounded `await redis.get()`
// sat for >40s during smoke testing before its error surfaced (docs/ai/tasks.md as-built #6). A
// regression here re-introduces a 40-second hang on a money-spending endpoint, so the timeout path
// is asserted directly — with fake timers, so the test itself stays instant.
describe('pkg/utils/promise — withTimeout (the fail-closed timer)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('should resolve with the value when the promise settles inside the budget', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 1000)).resolves.toBe('ok');
  });

  it('should propagate the original rejection when the promise fails inside the budget', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), 1000)).rejects.toThrow('boom');
  });

  it('should reject with PromiseTimeoutError when the promise never settles (the ioredis hang)', async () => {
    jest.useFakeTimers();
    // A promise that NEVER settles — exactly what a queued ioredis command looks like while the
    // connection layer is retrying in the background.
    const hanging = new Promise<string>(() => undefined);
    const bounded = withTimeout(hanging, 1000);
    const assertion = expect(bounded).rejects.toBeInstanceOf(PromiseTimeoutError);
    await jest.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  it('should name the budget in the timeout error so a log line says which ceiling tripped', async () => {
    jest.useFakeTimers();
    const bounded = withTimeout(new Promise<string>(() => undefined), 1000);
    const assertion = expect(bounded).rejects.toThrow('Operation timed out after 1000ms');
    await jest.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  it('should not reject before the budget elapses', async () => {
    jest.useFakeTimers();
    let settled = false;
    void withTimeout(new Promise<string>(() => undefined), 1000).catch(() => {
      settled = true;
    });
    await jest.advanceTimersByTimeAsync(999);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
  });

  it('should swallow a LATE rejection of the abandoned promise (no unhandled rejection)', async () => {
    jest.useFakeTimers();
    let rejectLate: (err: Error) => void = () => undefined;
    const late = new Promise<string>((_resolve, reject) => {
      rejectLate = reject;
    });
    const bounded = withTimeout(late, 1000);
    const assertion = expect(bounded).rejects.toBeInstanceOf(PromiseTimeoutError);
    await jest.advanceTimersByTimeAsync(1000);
    await assertion;
    // The abandoned command finally errors out; it must not surface as an unhandled rejection.
    rejectLate(new Error('connection closed 40s later'));
    await jest.advanceTimersByTimeAsync(1);
  });

  it('should clear its timer once the promise settles, leaving no pending handle', async () => {
    jest.useFakeTimers();
    await withTimeout(Promise.resolve(1), 5000);
    expect(jest.getTimerCount()).toBe(0);
  });
});
