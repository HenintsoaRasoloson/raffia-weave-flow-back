import { describe, expect, it } from '@jest/globals';
import { resolvePagination } from './pagination.util';

describe('resolvePagination', () => {
  it('applies defaults', () => {
    expect(resolvePagination({})).toEqual({
      page: 1,
      pageSize: 20,
      skip: 0,
      take: 20,
    });
  });

  it('computes skip from page and pageSize', () => {
    expect(resolvePagination({ page: 3, pageSize: 10 })).toEqual({
      page: 3,
      pageSize: 10,
      skip: 20,
      take: 10,
    });
  });
});
