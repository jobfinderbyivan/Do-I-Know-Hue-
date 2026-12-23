import type { z } from 'zod';
import { HttpError } from './errors';

/** Parses a body or query with zod; on failure throws a 400 listing the first few problems (never echoing the input). */
export function parse<S extends z.ZodType>(schema: S, data: unknown, what: 'body' | 'query'): z.infer<S> {
  const result = schema.safeParse(data ?? {});
  if (!result.success) {
    const issues = result.error.issues.slice(0, 10).map((i) => ({ path: i.path.join('.'), message: i.message }));
    throw new HttpError(400, 'bad-request', `The request ${what} is not valid.`, { issues });
  }
  return result.data;
}
