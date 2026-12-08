import { DEFAULT_PAGE, DEFAULT_PAGE_SIZE } from './pagination.constants';

export interface PaginationQuery {
  page?: number;
  pageSize?: number;
}

export function resolvePagination(query: PaginationQuery) {
  const page = query.page ?? DEFAULT_PAGE;
  const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}
