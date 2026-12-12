// agent:dispatch's {production-query} (prompt.bash fill_ticket):
//
//   node guidance.js <project.json>
//
// Prints the paragraph telling an agent to query production data itself with
// db:query (production-query.js productionQueryGuidance), its {agent-sh},
// {project}, {ticket} and {variation} left for fill_ticket; prints nothing
// when the project has no production-query, or a wrong one (db:query would
// refuse it), or the file cannot be read.
import { readFileSync } from 'node:fs';
import { productionQuery, productionQueryGuidance } from '../../control/production-query.js';

let config = null;
try { config = productionQuery(JSON.parse(readFileSync(process.argv[2], 'utf8'))); } catch { /* none */ }
if (config) process.stdout.write(productionQueryGuidance(config));
