// Flags the next deploy as urgent: every open tab built before now refreshes itself. Commit the change and push.
import { writeFileSync } from 'node:fs';

writeFileSync(new URL('../urgent-update.json', import.meta.url), JSON.stringify({ since: Date.now() }) + '\n');
console.log('Marked urgent. Commit urgent-update.json together with the fix, then push.');
