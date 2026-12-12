/** Poll until `fn` is true. The ceiling only matters on failure, so it is generous for loaded machines. */
export async function waitFor(fn: () => boolean, ms = 15_000, label = fn.toString()): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`waitFor timed out after ${ms} ms: ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
