import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const sql = (psql, statement) => execFileSync('docker', [...psql, '-c', statement], { encoding: 'utf8' }).trim();
async function waitFor(predicate, label) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(100);
  }
  throw new Error('Did not observe ' + label);
}

// Hold the real row used by production, wait until both HTTP transactions queue,
// then release it. Running each order checks both winners without timing guesses.
export async function inOrder(psql, lock, queryPattern, first, second) {
  const blocker = spawn('docker', psql, { stdio: ['pipe','pipe','pipe'] });
  const exited = once(blocker, 'exit');
  let output = '';
  blocker.stdout.on('data', (data) => { output += data.toString(); });
  blocker.stderr.resume();
  blocker.stdin.on('error', () => {});
  blocker.stdin.write("BEGIN; SET LOCAL idle_in_transaction_session_timeout='35s'; " + lock + "; SELECT 'm5-ready';\n");
  const pending = [];
  const queue = (request) => {
    const result = request();
    result.catch(() => {});
    pending.push(result);
  };
  const waiters = () => Number(sql(psql,"SELECT count(*) FROM pg_stat_activity WHERE state='active' AND wait_event_type='Lock' AND cardinality(pg_blocking_pids(pid))>0 AND query LIKE '" + queryPattern + "'"));
  try {
    await waitFor(() => output.includes('m5-ready'), 'fixture row lock');
    queue(first);
    await waitFor(() => waiters() === 1, 'first queued transaction');
    queue(second);
    await waitFor(() => waiters() === 2, 'both queued transactions');
  } finally {
    blocker.stdin.end('COMMIT;\n');
    await exited;
  }
  return Promise.all(pending);
}
