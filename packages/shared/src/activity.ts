import type { Activity } from './enums';

const MESSAGING = new Set([
  'send_message', 'reply_to_message', 'broadcast_message', 'create_thread',
  'request_help', 'request_review', 'share_artifact',
]);
const TEST_WORDS = new Set(['test', 'vitest', 'jest', 'pytest']);

/** Pure mapping from a tool call to the activity an employee is shown doing. */
export function activityForTool(name: string, args: unknown): Activity {
  switch (name) {
    case 'write_file':
    case 'edit_file':
    case 'commit_work':
      return 'coding';
    case 'read_file':
    case 'list_dir':
    case 'search_files':
      return 'reading';
    case 'run_tests':
      return 'testing';
    case 'run_command': {
      const argv = args && typeof args === 'object' ? (args as { argv?: unknown }).argv : undefined;
      const isTest = Array.isArray(argv) && argv.some((a) => typeof a === 'string' && TEST_WORDS.has(a));
      return isTest ? 'testing' : 'debugging';
    }
    case 'fetch_url':
    case 'query_knowledge':
      return 'researching';
    case 'request_approval':
      return 'awaiting_approval';
    case 'report_completion':
      return 'completed';
    default:
      return MESSAGING.has(name) ? 'communicating' : 'thinking';
  }
}
