/** Cloudflare Worker: passes portal documents to the browser so they do not go through Supabase. */
import { handleRelayRequest, type RelayEnv } from '../src/lib/fileRelay';

export default {
  fetch: (request: Request, env: RelayEnv) => handleRelayRequest(request, env),
};
