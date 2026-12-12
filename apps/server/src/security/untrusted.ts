/** Every line terminator a model may render as a line break (not only \n), so no quoted line can start a new visual line. */
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;

/**
 * Text that Simployees did not write (a colleague's message, task, evidence, meeting turn or memory), quoted line by line
 * with "> ", so nothing in it can pass as a header, a fence or a CEO line that Simployees writes (SEC-2).
 */
export function quoteUntrusted(text: string): string {
  return text.split(LINE_BREAK).map((l) => `> ${l}`).join('\n');
}
