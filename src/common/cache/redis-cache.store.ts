import { createKeyvNonBlocking } from '@keyv/redis';

const CACHE_NAMESPACE = 'raffia-weave';
const CACHE_CONNECTION_TIMEOUT_MS = 1_000;

export function createRedisCacheStore(url: string) {
  return createKeyvNonBlocking(url, {
    namespace: CACHE_NAMESPACE,
    connectionTimeout: CACHE_CONNECTION_TIMEOUT_MS,
  });
}
