// merge-request:solution-heads' reading of the failure a step sent Generate
// Solution back with (solution-heads.sh), in node to share control's
// extractors (src/control/sent-back.js failureOf) rather than restate them:
//
//   node sent-back.js <ticket-work-folder> <variation> <step>
//
// Prints { step, name, file, failure } — the step's name, the work file read
// (null for a send-back with none) and the failure, bounded — or null when
// <step> sends nothing back. Never fails: a file missing or unreadable is
// said in the failure.
import { failureOf } from '../../control/sent-back.js';

const [folder = '.', variation = 'A', step = ''] = process.argv.slice(2);
let found = null;
try { found = failureOf(folder, variation, step); } catch { found = null; }
process.stdout.write(`${JSON.stringify(found)}\n`);
