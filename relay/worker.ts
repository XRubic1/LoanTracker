/** Cloudflare Worker: passes documents between the browser and the portal so they do not go through Supabase. */
import type { RelayEnv } from '../src/lib/fileRelay';
import { handleRelay } from '../src/lib/relayUpload';

export default {
  fetch: (request: Request, env: RelayEnv) => handleRelay(request, env),
};
