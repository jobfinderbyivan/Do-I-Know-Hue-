/** Test-only: builds an API client around a mock fetch (nothing in the app imports this file). */
import { createApi, type FetchLike, type SocialApi } from './api';

export function createSocialApiForTest(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>, timeoutMs = 10_000): SocialApi {
  return createApi({ fetchImpl: fetchImpl as FetchLike, timeoutMs });
}
