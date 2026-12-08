import { createRedisCacheStore } from './redis-cache.store';

const UNREACHABLE_REDIS_URL = 'redis://127.0.0.1:1';

describe('createRedisCacheStore', () => {
  it('treats an unreachable Redis as a cache miss instead of hanging', async () => {
    const store = createRedisCacheStore(UNREACHABLE_REDIS_URL);
    store.on('error', () => undefined);

    await expect(store.get('missing')).resolves.toBeUndefined();
    await expect(store.set('key', 'value')).resolves.toBeDefined();
    await expect(store.delete('key')).resolves.toBeDefined();

    await store.disconnect();
  }, 5000);
});
