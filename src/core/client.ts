import { CACHE, PAGINATION } from "../constants";
import type { PaginatedResponse } from "../types/pagination";
import type { Header } from "../types/header";
import type { Footer } from "../types/footer";
import type { SiteConfig } from "../types/site-config";
import type { Page, PageListItem } from "../types/cms-page";
import type { PageType } from "../constants/pageTypes";
import type { AboutUsData } from "../types/about";
import type { Service } from "../types/service";
import type { Blog } from "../types/blog";
import type { Category } from "../types/category";
import type { TeamMember } from "../types/team-member";
import type { Album, AlbumItem } from "../types/album";
import type { BrandGroup, Brand } from "../types/brand";
import type { Testimonial } from "../types/testimonials";
import type { Event } from "../types/event";
import type { Faq } from "../types/faq";
import type { FaqGroup } from "../types/faq-group";
import type { Redirect, ResolvedRedirect } from "../types/redirect";
import type {
  ContactPayload,
  Contact,
  PublicContactConfig,
} from "../types/contact";
import {
  MAX_CONTACT_ATTACHMENTS,
  MAX_CONTACT_ATTACHMENTS_TOTAL_BYTES,
  CONTACT_ATTACHMENT_MIME_ALLOWLIST,
} from "../types/contact";
import type { Product, ProductListItem, ProductTagMatch } from "../types/product";
import type { ProductCategory, ProductCategoryDetail } from "../types/product-category";
import type { ProductBrand, ProductBrandDetail } from "../types/product-brand";
import type { Collection, CollectionDetail } from "../types/collection";
import type { Order, PlaceOrderPayload } from "../types/order";
import type { StoreSettings } from "../types/store-setting";
import type {
  SitemapBlogItem,
  SitemapPageItem,
  SitemapProductItem,
  SitemapCollectionItem,
  SitemapResource,
  SitemapResourceMap,
} from "../types/sitemap";

export interface FetchOptions extends RequestInit {
  revalidate?: number;
  tags?: string[];
  retries?: number;
  /**
   * Milliseconds each attempt (request plus reading its body) may take before
   * it fails with a `CmsError` whose `timedOut` is true. A timeout is not
   * retried. `0` turns the timeout off. Defaults to the client's `timeoutMs`,
   * or `DEFAULT_TIMEOUT_MS` (`DEFAULT_SUBMIT_TIMEOUT_MS` for `submitContactForm`
   * and `placeOrder`).
   */
  timeoutMs?: number;
}

export interface CmsClientConfig {
  baseUrl: string;
  defaultOptions?: FetchOptions;
  /** Default `timeoutMs` for every read. Defaults to `DEFAULT_TIMEOUT_MS`. */
  timeoutMs?: number;
}

// Query values carry what visitors typed (search terms, the requested path), and
// errors end up in logs and error trackers. Keep the parameter names, which say
// which call failed, and drop the values: `/blog/?search=…&page=…`.
function redactUrl(url: string): string {
  const queryStart = url.indexOf("?");
  if (queryStart === -1) return url;
  const names = url
    .slice(queryStart + 1)
    .split("&")
    .filter(Boolean)
    .map((pair) => `${pair.split("=")[0]}=…`);
  return names.length ? `${url.slice(0, queryStart)}?${names.join("&")}` : url.slice(0, queryStart);
}

export class CmsError extends Error {
  /** The request URL with query values removed (`?search=…`), so it is safe to log. */
  public url?: string;

  constructor(
    public message: string,
    public status?: number,
    url?: string,
    /** Per-field validation details from a 400 (`body.errors`), when the API sent them. */
    public errors?: unknown,
    /** Seconds to wait before retrying, from a 429's `Retry-After` header. */
    public retryAfter?: number,
    /** True when the request gave up after `timeoutMs`; `status` is then absent. */
    public timedOut?: boolean,
  ) {
    super(message);
    this.name = "CmsError";
    this.url = url === undefined ? undefined : redactUrl(url);
  }
}

/** Default per-attempt timeout for reads, in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Default timeout for writes: `submitContactForm`, which may upload up to 3 MiB
 * of attachments, and `placeOrder`, which checks stock for every line item.
 */
export const DEFAULT_SUBMIT_TIMEOUT_MS = 30_000;

/** Most ids an id-list filter (`ids`, `album_id`, `category_id`, `brand_id`, collection `id`) accepts; more is a 400. */
export const MAX_ID_LIST = 20;

/** Most line items `placeOrder` accepts in one order; more is a 400. */
export const MAX_ORDER_ITEMS = 50;

/** Longest `source_path` the 404 log accepts. */
const MAX_404_LOG_PATH_LENGTH = 2048;

// The API answers errors as { message, errors? }; fall back to the status when
// the body is not JSON (a proxy error page, say).
async function errorFromResponse(response: Response, url: string): Promise<CmsError> {
  let message = `API request failed: ${response.status} ${redactUrl(url)}`;
  let errors: unknown;
  try {
    const body = await response.json();
    if (body?.message) message = body.message;
    errors = body?.errors;
  } catch {
    // body not JSON, keep fallback
  }
  const retryAfterHeader = Number(response.headers.get("Retry-After"));
  const retryAfter =
    Number.isFinite(retryAfterHeader) && retryAfterHeader > 0 ? retryAfterHeader : undefined;
  return new CmsError(message, response.status, url, errors, retryAfter);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A 2xx whose body is not JSON (a proxy's HTML error page, say) is a server
// fault, not a network one: report it with its status, as a CmsError, so it is
// not retried and `instanceof CmsError` still catches it.
async function readJson(response: Response, url: string): Promise<any> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new CmsError(`Invalid JSON response (${response.status})`, response.status, url);
  }
}

// Drop an unread body before retrying, so it does not hold a connection
// (Workers allows six open at once) until it is garbage-collected.
async function discardBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => {});
}

// Races `run` against a timer instead of handing fetch an AbortSignal: Next.js
// skips its per-render request dedupe for any fetch that carries a signal, so a
// default signal would double the identical page and site-config fetches a
// render makes. The abandoned request is not cancelled, but the caller stops
// waiting for it. `ms <= 0` turns the timeout off.
async function withTimeout<T>(run: () => Promise<T>, ms: number, url: string): Promise<T> {
  if (!(ms > 0)) return run();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new CmsError(`Request timed out after ${ms}ms`, undefined, url, undefined, undefined, true),
        ),
      ms,
    );
  });
  try {
    return await Promise.race([run(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Combine header sets (plain object, Headers or [name, value] pairs); later
// sets win per header name. Spreading `headers` objects instead would replace
// the whole set, dropping the client's defaultOptions headers (a User-Agent
// some sites need past bot protection) whenever a method or caller sets one.
function mergeHeaders(...sources: (HeadersInit | undefined)[]): Headers {
  const merged = new Headers();
  for (const source of sources) {
    if (!source) continue;
    new Headers(source).forEach((value, name) => merged.set(name, value));
  }
  return merged;
}

// A caller's own abort (or AbortSignal.timeout) is not a network failure:
// rethrow it as is, without retrying on the already-aborted signal.
function isAbort(error: unknown): boolean {
  return (
    error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

// Wrap a failure from fetch in a CmsError, keeping why it failed (DNS, TLS,
// connection refused, ...) as `cause`.
function networkError(message: string, url: string, cause: unknown): CmsError {
  const error = new CmsError(message, undefined, url);
  (error as Error & { cause?: unknown }).cause = redactCause(cause, url);
  return error;
}

// Some runtimes put the request URL, query values included, in a fetch error's
// message, and error trackers print `cause`. So the cause chain is rebuilt with
// the URL redacted as in CmsError.url, keeping only each error's name, message
// and code (ECONNREFUSED, ENOTFOUND, ...). Other fields, such as an invalid-URL
// error's `input`, can hold the raw URL and are dropped.
function redactCause(cause: unknown, url: string, depth = 0): unknown {
  if (!(cause instanceof Error) || depth > 3) return undefined;
  const safe = new Error(cause.message.split(url).join(redactUrl(url))) as Error & {
    code?: unknown;
    cause?: unknown;
  };
  safe.name = cause.name;
  const { code, cause: inner } = cause as Error & { code?: unknown; cause?: unknown };
  if (typeof code === "string" || typeof code === "number") safe.code = code;
  if (inner !== undefined) safe.cause = redactCause(inner, url, depth + 1);
  return safe;
}

/** Statuses worth a retry: the gateway or the worker was briefly unavailable. */
const RETRY_STATUSES = [502, 503, 504];

/** Returned from an attempt that should be retried after a backoff. */
const RETRY = Symbol("retry");

/** Hosts that may use plain http://: a CMS running on this machine. */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Checked once, when the client is created: a trailing slash would make every
// request `//api/...`, which the backend does not route, and a missing value
// would otherwise only fail later, on every request, as a bare "Invalid URL".
function normalizeBaseUrl(baseUrl: string | undefined): string {
  const trimmed = (baseUrl ?? "").trim().replace(/\/+$/, "");
  const fix = "Set it to the CMS API origin, e.g. https://api.cms.deployown.com (NEXT_PUBLIC_CMS_BASE_URL in the README).";
  let protocol: string;
  let hostname: string;
  try {
    ({ protocol, hostname } = new URL(trimmed));
  } catch {
    throw new Error(
      trimmed
        ? `createCmsClient: baseUrl "${trimmed}" is not a valid URL. ${fix}`
        : `createCmsClient: baseUrl is missing. ${fix}`,
    );
  }
  if (protocol !== "https:" && protocol !== "http:") {
    throw new Error(`createCmsClient: baseUrl "${trimmed}" must start with https:// or http://. ${fix}`);
  }
  // Over plain http:// the content can be read and altered on the way, and
  // rich text from it is rendered as HTML, so http:// is only for a local CMS
  // (SDK-21).
  if (protocol === "http:" && !LOCAL_HOSTS.has(hostname)) {
    throw new Error(
      `createCmsClient: baseUrl "${trimmed}" must use https://. Plain http:// is only allowed for localhost and 127.0.0.1. ${fix}`,
    );
  }
  return trimmed;
}

export function createCmsClient(config: CmsClientConfig) {
  const { defaultOptions = {} } = config;
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const clientTimeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function cmsFetch<T>(
    endpoint: string,
    options: FetchOptions = {},
  ): Promise<T | null> {
    const url = `${baseUrl}${endpoint}`;
    const {
      revalidate = CACHE.NO_CACHE,
      tags,
      retries = 1,
      timeoutMs = clientTimeoutMs,
      ...rest
    } = { ...defaultOptions, ...options };

    const fetchConfig: RequestInit & {
      next?: { revalidate?: number; tags?: string[] };
    } = {
      ...rest,
      headers: mergeHeaders(defaultOptions.headers, options.headers),
      next: {
        revalidate,
        ...(tags && { tags }),
      },
    };

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const outcome = await withTimeout(
          async () => {
            const response = await fetch(url, fetchConfig);

            if (!response.ok) {
              // Retry on transient server errors (502, 503, 504)
              if (attempt < retries && RETRY_STATUSES.includes(response.status)) {
                await discardBody(response);
                return RETRY;
              }

              throw await errorFromResponse(response, url);
            }

            // 204 / empty body — nothing to parse
            if (response.status === 204) {
              return { value: null };
            }

            // Single-item endpoints answer with the record itself, never a
            // { data } envelope (lists go through cmsFetchPaginated), so the
            // body is returned as is: a record's own `data` field stays put.
            return { value: (await readJson(response, url)) as T };
          },
          timeoutMs,
          url,
        );

        if (outcome === RETRY) {
          await sleep(Math.pow(2, attempt) * 1000);
          continue;
        }
        return outcome.value;
      } catch (error) {
        if (error instanceof CmsError || isAbort(error)) throw error;

        if (attempt < retries) {
          await sleep(Math.pow(2, attempt) * 1000);
          continue;
        }

        const msg =
          error instanceof Error ? error.message : String(error);
        // Some runtimes put the request URL in the error text; redact it there too.
        throw networkError(`Request failed: ${msg.split(url).join(redactUrl(url))}`, url, error);
      }
    }

    throw new CmsError(`Request failed after ${retries + 1} attempts`, undefined, url);
  }

  // A read that always answers with a body. cmsFetch resolves to null only on
  // a 204, which none of these endpoints send: a missing item is a 404 (or a
  // 403 for a switched-off feature), and that throws. So these never resolve
  // to null, and a 204 here would be a server fault, reported as one.
  async function cmsFetchItem<T>(
    endpoint: string,
    options: FetchOptions = {},
  ): Promise<T> {
    const value = await cmsFetch<T>(endpoint, options);
    if (value === null) {
      throw new CmsError("Empty response (204)", 204, `${baseUrl}${endpoint}`);
    }
    return value;
  }

  async function cmsFetchPaginated<T>(
    endpoint: string,
    options: FetchOptions = {},
  ): Promise<PaginatedResponse<T>> {
    const url = `${baseUrl}${endpoint}`;
    const {
      revalidate = CACHE.NO_CACHE,
      tags,
      retries = 1,
      timeoutMs = clientTimeoutMs,
      ...rest
    } = { ...defaultOptions, ...options };

    const fetchConfig: RequestInit & {
      next?: { revalidate?: number; tags?: string[] };
    } = {
      ...rest,
      headers: mergeHeaders(defaultOptions.headers, options.headers),
      next: {
        revalidate,
        ...(tags && { tags }),
      },
    };

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const outcome = await withTimeout(
          async () => {
            const response = await fetch(url, fetchConfig);

            if (!response.ok) {
              if (attempt < retries && RETRY_STATUSES.includes(response.status)) {
                await discardBody(response);
                return RETRY;
              }

              throw await errorFromResponse(response, url);
            }

            return { value: (await readJson(response, url)) as PaginatedResponse<T> };
          },
          timeoutMs,
          url,
        );

        if (outcome === RETRY) {
          await sleep(Math.pow(2, attempt) * 1000);
          continue;
        }
        return outcome.value;
      } catch (error) {
        if (error instanceof CmsError || isAbort(error)) throw error;

        if (attempt < retries) {
          await sleep(Math.pow(2, attempt) * 1000);
          continue;
        }

        const msg =
          error instanceof Error ? error.message : String(error);
        // Some runtimes put the request URL in the error text; redact it there too.
        throw networkError(`Request failed: ${msg.split(url).join(redactUrl(url))}`, url, error);
      }
    }

    throw new CmsError(`Request failed after ${retries + 1} attempts`, undefined, url);
  }

  function buildQueryString(
    params: Record<string, string | number | string[] | number[] | undefined | null>,
  ): string {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        if (Array.isArray(value)) {
          value.forEach((v) => query.append(key, String(v)));
        } else {
          query.append(key, String(value));
        }
      }
    });
    return query.toString();
  }

  // Multi-value filters are sent comma-separated (`?brand_id=a,b`), which is
  // what the backend parses; buildQueryString would repeat the key instead.
  // The backend takes at most MAX_ID_LIST ids per filter and answers more with 400.
  function joinIds(value: string | string[] | undefined): string | undefined {
    return Array.isArray(value) ? value.join(",") : value;
  }

  // Default page size for list endpoints (categories, team, brands, testimonials,
  // faq-groups, faqs). Matches the backend's getPaginationParamsDefaultToMax(c, 20).
  // Album-items is NOT one of these: it uses getPublicPaginationParams(c, 100), so
  // its server-side default is 10 and callers should pass an explicit `limit`.
  const LIST_DEFAULT_LIMIT = PAGINATION.LIST_DEFAULT_LIMIT;

  // ============================================================================
  // Header, Footer, Site Config
  // ============================================================================

  function fetchHeader(
    siteId: string,
    options?: FetchOptions,
  ): Promise<Header> {
    return cmsFetchItem<Header>(`/api/public/cms/${siteId}/header/`, {
      revalidate: CACHE.MEDIUM,
      tags: ["header"],
      ...options,
    });
  }

  function fetchFooter(
    siteId: string,
    options?: FetchOptions,
  ): Promise<Footer> {
    return cmsFetchItem<Footer>(`/api/public/cms/${siteId}/footer/`, {
      revalidate: CACHE.MEDIUM,
      tags: ["footer"],
      ...options,
    });
  }

  function fetchSiteConfig(
    siteId: string,
    options?: FetchOptions,
  ): Promise<SiteConfig> {
    return cmsFetchItem<SiteConfig>(`/api/public/cms/${siteId}/site-config/`, {
      revalidate: CACHE.MEDIUM,
      tags: ["site-config"],
      ...options,
    });
  }

  // ============================================================================
  // Pages
  // ============================================================================

  function fetchPages(
    siteId: string,
    /** `limit` defaults to 10 server-side, max 20. */
    params: { page?: number; limit?: number } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<PageListItem>> {
    const query = buildQueryString(params);
    return cmsFetchPaginated<PageListItem>(
      `/api/public/cms/${siteId}/page/?${query}`,
      {
        revalidate: CACHE.SHORT,
        tags: ["pages"],
        ...options,
      },
    );
  }

  async function fetchPageByUrl(
    siteId: string,
    urlPath: string,
    options?: FetchOptions,
  ): Promise<Page> {
    const targetUrl =
      urlPath === "/" || urlPath === ""
        ? "/"
        : `/${urlPath.replace(/^\/|\/$/g, "")}`;

    return cmsFetchItem<Page>(
      `/api/public/cms/${siteId}/page/by-url/?url=${encodeURIComponent(targetUrl)}`,
      {
        revalidate: CACHE.SHORT,
        tags: ["pages", `page-${targetUrl || "root"}`],
        ...options,
      },
    );
  }

  /**
   * The site's single published page of a given type, with its sections — the
   * same payload as `fetchPageByUrl`. Prefer this when you know which kind of
   * page you want but not its url, since an editor can rename the url at any
   * time. Throws `CmsError` (404) when the site has no published page of that type.
   */
  async function fetchPageByType(
    siteId: string,
    pageType: PageType,
    options?: FetchOptions,
  ): Promise<Page> {
    return cmsFetchItem<Page>(
      `/api/public/cms/${siteId}/page/by-type/${encodeURIComponent(pageType)}/`,
      {
        revalidate: CACHE.SHORT,
        tags: ["pages", `page-type-${pageType}`],
        ...options,
      },
    );
  }

  // ============================================================================
  // About Us
  // ============================================================================

  function fetchAboutUs(
    siteId: string,
    options?: FetchOptions,
  ): Promise<AboutUsData> {
    return cmsFetchItem<AboutUsData>(`/api/public/cms/${siteId}/about-us/`, {
      revalidate: CACHE.MEDIUM,
      tags: ["about"],
      ...options,
    });
  }

  // ============================================================================
  // Services
  // ============================================================================

  async function fetchServices(
    siteId: string,
    params: {
      page?: number;
      limit?: number;
      /** Defaults to `order`. A missing `published_at` sorts by `created_at`. */
      ordering?: "order" | "-order" | "published_at" | "-published_at";
    } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<Service>> {
    const query = buildQueryString(params);
    return cmsFetchPaginated<Service>(
      `/api/public/cms/${siteId}/services/${query ? `?${query}` : ""}`,
      {
        revalidate: CACHE.SHORT,
        tags: ["services"],
        ...options,
      },
    );
  }

  function fetchServiceBySlug(
    siteId: string,
    slug: string,
    options?: FetchOptions,
  ): Promise<Service> {
    return cmsFetchItem<Service>(`/api/public/cms/${siteId}/services/${slug}`, {
      revalidate: CACHE.SHORT,
      tags: ["services", `service-${slug}`],
      ...options,
    });
  }

  // ============================================================================
  // Blogs
  // ============================================================================

  function fetchBlogs(
    siteId: string,
    params: {
      page?: number;
      limit?: number;
      search?: string;
      /** Defaults to `-published_at`. A missing `published_at` sorts by `created_at`. */
      ordering?: "order" | "-order" | "published_at" | "-published_at";
    } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<Blog>> {
    const query = buildQueryString(params);
    return cmsFetchPaginated<Blog>(`/api/public/cms/${siteId}/blog/?${query}`, {
      revalidate: CACHE.SHORT,
      tags: ["blogs"],
      ...options,
    });
  }

  function fetchBlogBySlug(
    siteId: string,
    slug: string,
    options?: FetchOptions,
  ): Promise<Blog> {
    return cmsFetchItem<Blog>(`/api/public/cms/${siteId}/blog/${slug}`, {
      revalidate: CACHE.SHORT,
      tags: ["blogs", `blog-${slug}`],
      ...options,
    });
  }

  // ============================================================================
  // Categories
  // ============================================================================

  function fetchCategories(
    siteId: string,
    params: { page?: number; limit?: number } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<Category>> {
    const query = buildQueryString(params);
    return cmsFetchPaginated<Category>(
      `/api/public/cms/${siteId}/categories/?${query}`,
      {
        revalidate: CACHE.MEDIUM,
        tags: ["categories"],
        ...options,
      },
    );
  }

  function fetchCategoryBySlug(
    siteId: string,
    slug: string,
    options?: FetchOptions,
  ): Promise<Category> {
    return cmsFetchItem<Category>(`/api/public/cms/${siteId}/categories/${slug}`, {
      revalidate: CACHE.MEDIUM,
      tags: ["categories", "team", `category-${slug}`],
      ...options,
    });
  }

  function fetchCategoryById(
    siteId: string,
    id: string,
    options?: FetchOptions,
  ): Promise<Category> {
    return cmsFetchItem<Category>(`/api/public/cms/${siteId}/categories/id/${id}`, {
      revalidate: CACHE.MEDIUM,
      tags: ["categories", "team", `category-${id}`],
      ...options,
    });
  }

  // ============================================================================
  // Team Members
  // ============================================================================

  function fetchTeamMembers(
    siteId: string,
    params: { page?: number; limit?: number } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<TeamMember>> {
    const query = buildQueryString(params);
    return cmsFetchPaginated<TeamMember>(
      `/api/public/cms/${siteId}/team-members/?${query}`,
      {
        revalidate: CACHE.MEDIUM,
        tags: ["team"],
        ...options,
      },
    );
  }

  function fetchTeamMembersByCategory(
    siteId: string,
    params: { categoryId: string; page?: number; limit?: number },
    options?: FetchOptions,
  ): Promise<PaginatedResponse<TeamMember>> {
    const query = buildQueryString({
      category_id: params.categoryId,
      page: params.page,
      limit: params.limit,
    });
    return cmsFetchPaginated<TeamMember>(
      `/api/public/cms/${siteId}/team-members/?${query}`,
      {
        revalidate: CACHE.MEDIUM,
        tags: ["team", `team-category-${params.categoryId}`],
        ...options,
      },
    );
  }

  function fetchTeamMemberBySlug(
    siteId: string,
    slug: string,
    options?: FetchOptions,
  ): Promise<TeamMember> {
    return cmsFetchItem<TeamMember>(`/api/public/cms/${siteId}/team-members/${slug}`, {
      revalidate: CACHE.MEDIUM,
      tags: ["team", `team-member-${slug}`],
      ...options,
    });
  }

  // ============================================================================
  // Albums
  // ============================================================================

  function fetchAlbums(
    siteId: string,
    params: {
      page?: number;
      limit?: number;
      search?: string;
      /**
       * Only these albums (array or comma-separated ids), e.g. for an album-group
       * section. At most MAX_ID_LIST (20) ids, more is a 400. An empty list
       * matches no albums — omit the param to get all of them.
       */
      ids?: string | string[];
    } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<Album>> {
    const query = buildQueryString({ ...params, ids: joinIds(params.ids) });
    return cmsFetchPaginated<Album>(
      `/api/public/cms/${siteId}/albums/?${query}`,
      {
        revalidate: CACHE.SHORT,
        tags: ["albums"],
        ...options,
      },
    );
  }

  function fetchAlbumBySlug(
    siteId: string,
    slug: string,
    options?: FetchOptions,
  ): Promise<Album> {
    return cmsFetchItem<Album>(`/api/public/cms/${siteId}/albums/${slug}`, {
      revalidate: CACHE.SHORT,
      tags: ["albums", `album-${slug}`],
      ...options,
    });
  }

  function fetchAlbumById(
    siteId: string,
    id: string,
    options?: FetchOptions,
  ): Promise<Album> {
    return cmsFetchItem<Album>(`/api/public/cms/${siteId}/albums/id/${id}`, {
      revalidate: CACHE.SHORT,
      tags: ["albums", `album-${id}`],
      ...options,
    });
  }

  function fetchAlbumItems(
    siteId: string,
    params: {
      /** Album slug. */
      album?: string;
      /**
       * Album ids (array or comma-separated). At most MAX_ID_LIST (20), more is
       * a 400. An empty list matches no items — omit the param instead.
       */
      album_id?: string | string[];
      page?: number;
      /**
       * Defaults to 10 server-side (max 100) — pass an explicit value to get a
       * whole album, or several albums' worth for an album-group section.
       */
      limit?: number;
    },
    options?: FetchOptions,
  ): Promise<PaginatedResponse<AlbumItem>> {
    const query = buildQueryString({ ...params, album_id: joinIds(params.album_id) });
    return cmsFetchPaginated<AlbumItem>(
      `/api/public/cms/${siteId}/albums/album-items/?${query}`,
      {
        revalidate: CACHE.SHORT,
        tags: ["album-items"],
        ...options,
      },
    );
  }

  // ============================================================================
  // Brands
  // ============================================================================

  function fetchBrandGroups(
    siteId: string,
    params: { page?: number; limit?: number } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<BrandGroup>> {
    const query = buildQueryString(params);
    return cmsFetchPaginated<BrandGroup>(
      `/api/public/cms/${siteId}/brand-groups/?${query}`,
      {
        revalidate: CACHE.MEDIUM,
        tags: ["brand-groups"],
        ...options,
      },
    );
  }

  function fetchBrandGroupBySlug(
    siteId: string,
    slug: string,
    options?: FetchOptions,
  ): Promise<BrandGroup> {
    return cmsFetchItem<BrandGroup>(`/api/public/cms/${siteId}/brand-groups/${slug}`, {
      revalidate: CACHE.MEDIUM,
      tags: ["brand-groups", "brands", `brand-group-${slug}`],
      ...options,
    });
  }

  function fetchBrandGroupById(
    siteId: string,
    id: string,
    options?: FetchOptions,
  ): Promise<BrandGroup> {
    return cmsFetchItem<BrandGroup>(`/api/public/cms/${siteId}/brand-groups/id/${id}`, {
      revalidate: CACHE.MEDIUM,
      tags: ["brand-groups", "brands", `brand-group-${id}`],
      ...options,
    });
  }

  function fetchBrands(
    siteId: string,
    params: { group?: string; group_id?: string; page?: number; limit?: number },
    options?: FetchOptions,
  ): Promise<PaginatedResponse<Brand>> {
    const query = buildQueryString(params);
    return cmsFetchPaginated<Brand>(
      `/api/public/cms/${siteId}/brand-groups/brands/?${query}`,
      {
        revalidate: CACHE.MEDIUM,
        tags: ["brands"],
        ...options,
      },
    );
  }

  // ============================================================================
  // Testimonials
  // ============================================================================

  function fetchTestimonials(
    siteId: string,
    params?: { type?: "testimonial" | "review" | string; page?: number; limit?: number },
    options?: FetchOptions,
  ): Promise<PaginatedResponse<Testimonial>> {
    const query = buildQueryString({
      type: params?.type,
      page: params?.page,
      limit: params?.limit,
    });
    return cmsFetchPaginated<Testimonial>(
      `/api/public/cms/${siteId}/testimonials/?${query}`,
      {
        revalidate: CACHE.MEDIUM,
        tags: ["testimonials"],
        ...options,
      },
    );
  }

  // ============================================================================
  // Events
  // ============================================================================

  function fetchEvents(
    siteId: string,
    params: {
      page?: number;
      limit?: number;
      search?: string;
      /** Defaults to `order`. A missing `published_at` sorts by `created_at`. */
      ordering?: "order" | "-order" | "published_at" | "-published_at";
    } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<Event>> {
    const query = buildQueryString(params);
    return cmsFetchPaginated<Event>(
      `/api/public/cms/${siteId}/events/?${query}`,
      {
        revalidate: CACHE.SHORT,
        tags: ["events"],
        ...options,
      },
    );
  }

  function fetchEventBySlug(
    siteId: string,
    slug: string,
    options?: FetchOptions,
  ): Promise<Event> {
    return cmsFetchItem<Event>(`/api/public/cms/${siteId}/events/${slug}`, {
      revalidate: CACHE.SHORT,
      tags: ["events", `event-${slug}`],
      ...options,
    });
  }

  // ============================================================================
  // FAQ Groups
  // ============================================================================

  function fetchFaqGroups(
    siteId: string,
    params: { page?: number; limit?: number } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<FaqGroup>> {
    const query = buildQueryString(params);
    return cmsFetchPaginated<FaqGroup>(
      `/api/public/cms/${siteId}/faq-groups/?${query}`,
      {
        revalidate: CACHE.MEDIUM,
        tags: ["faq-groups"],
        ...options,
      },
    );
  }

  function fetchFaqGroupById(
    siteId: string,
    id: string,
    options?: FetchOptions,
  ): Promise<FaqGroup> {
    return cmsFetchItem<FaqGroup>(`/api/public/cms/${siteId}/faq-groups/id/${id}`, {
      revalidate: CACHE.MEDIUM,
      tags: ["faq-groups", `faq-group-${id}`],
      ...options,
    });
  }

  /**
   * Public Turnstile settings for the site's contact form.
   *
   * Call this before rendering the form: when `turnstile.enabled` is true the
   * widget must be rendered with `turnstile.site_key` and its token passed to
   * `submitContactForm`, or every submission is rejected.
   */
  function fetchContactConfig(
    siteId: string,
    options?: FetchOptions,
  ): Promise<PublicContactConfig> {
    return cmsFetchItem<PublicContactConfig>(
      `/api/public/cms/${siteId}/contact-config/`,
      {
        revalidate: CACHE.SHORT,
        tags: ["contact-config"],
        ...options,
      },
    );
  }

  /**
   * Submit the contact form.
   *
   * Throws `CmsError` on a rejection, like every method here: `error.status`
   * tells "captcha failed, reset the widget" (403) apart from "rate limited"
   * (429, with `error.retryAfter`) and a network blip.
   *
   * Pass `attachments` to send files; the request then goes out as multipart
   * instead of JSON. Caps are enforced server-side and pre-checked here.
   */
  async function submitContactForm(
    siteId: string,
    payload: ContactPayload,
    attachments?: File[],
    options?: FetchOptions,
  ): Promise<Contact> {
    const url = `${baseUrl}/api/public/cms/${siteId}/contact/`;

    if (attachments?.length) {
      if (attachments.length > MAX_CONTACT_ATTACHMENTS) {
        throw new CmsError(
          `At most ${MAX_CONTACT_ATTACHMENTS} attachments are allowed`,
          400,
          url,
        );
      }
      const totalBytes = attachments.reduce((sum, f) => sum + f.size, 0);
      if (totalBytes > MAX_CONTACT_ATTACHMENTS_TOTAL_BYTES) {
        throw new CmsError(
          `Attachments exceed the ${
            MAX_CONTACT_ATTACHMENTS_TOTAL_BYTES / (1024 * 1024)
          } MiB total size limit`,
          400,
          url,
        );
      }
      // The API detects the type from the file's bytes, so only reject a type
      // the browser actually declared. An empty or generic one (a .docx on some
      // systems) is left for the server to judge.
      for (const f of attachments) {
        if (
          f.type &&
          f.type !== "application/octet-stream" &&
          !CONTACT_ATTACHMENT_MIME_ALLOWLIST.includes(f.type.split(";")[0].trim())
        ) {
          throw new CmsError(
            `Attachment type not allowed: ${f.type || "unknown"}`,
            400,
            url,
          );
        }
      }
    }

    let body: BodyInit;
    const headers: Record<string, string> = {};
    if (attachments?.length) {
      // multipart — the runtime must set Content-Type so the boundary is right,
      // so no Content-Type header is set here.
      const form = new FormData();
      for (const [key, value] of Object.entries(payload)) {
        if (value !== undefined && value !== null) form.append(key, String(value));
      }
      for (const file of attachments) form.append("attachments", file, file.name);
      body = form;
    } else {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(payload);
    }

    // No retries: the body may be a consumed stream, a resend would duplicate
    // the submission, and the one retryable-looking status here (503, a
    // misconfigured Turnstile) is a deployment fault that will not self-heal —
    // retrying it just burns the 1-per-60s write budget.
    // A timed-out submission may still have reached the CMS, so do not resend it
    // automatically either.
    const { timeoutMs = DEFAULT_SUBMIT_TIMEOUT_MS, ...fetchOptions } = options ?? {};
    return withTimeout(
      async () => {
        let response: Response;
        try {
          response = await fetch(url, {
            ...fetchOptions,
            method: "POST",
            headers: mergeHeaders(defaultOptions.headers, headers, fetchOptions.headers),
            body,
          });
        } catch (error) {
          if (isAbort(error)) throw error;
          throw networkError(
            error instanceof Error ? error.message : "Network request failed",
            url,
            error,
          );
        }

        if (!response.ok) {
          throw await errorFromResponse(response, url);
        }

        // 201 with the created contact itself, not a { data } envelope.
        return (await readJson(response, url)) as Contact;
      },
      timeoutMs,
      url,
    );
  }

  function fetchFaqs(
    siteId: string,
    params?: { group_id?: string; page?: number; limit?: number },
    options?: FetchOptions,
  ): Promise<PaginatedResponse<Faq>> {
    const query = buildQueryString({
      group_id: params?.group_id,
      page: params?.page,
      limit: params?.limit,
    });
    return cmsFetchPaginated<Faq>(
      `/api/public/cms/${siteId}/faqs/?${query}`,
      {
        revalidate: CACHE.MEDIUM,
        tags: ["faqs"],
        ...options,
      },
    );
  }

  // ============================================================================
  // Redirects
  // ============================================================================

  /** All enabled redirects. Throws `CmsError` 403 when redirects are turned off for the site. */
  async function fetchRedirects(
    siteId: string,
    options?: FetchOptions,
  ): Promise<Redirect[]> {
    const result = await cmsFetch<Redirect[]>(
      `/api/public/cms/${siteId}/redirects/`,
      {
        revalidate: CACHE.SHORT,
        tags: ["redirects"],
        ...options,
      },
    );
    return result ?? [];
  }

  /**
   * The redirect matching `sourcePath`. Throws `CmsError` 404 when nothing
   * matches and 403 when redirects are turned off for the site.
   */
  function resolveRedirect(
    siteId: string,
    sourcePath: string,
    options?: FetchOptions,
  ): Promise<ResolvedRedirect> {
    return cmsFetchItem<ResolvedRedirect>(
      `/api/public/cms/${siteId}/redirects/resolve/?sourcePath=${encodeURIComponent(sourcePath)}`,
      {
        revalidate: CACHE.NO_CACHE,
        tags: ["redirects", `redirect-${sourcePath}`],
        ...options,
      },
    );
  }

  /**
   * Log a 404 hit. `referrer` is kept only when it is an absolute http(s) URL.
   * The root path and paths over 2048 characters are never logged, so they
   * resolve to null without a request instead of drawing a 400.
   */
  async function reportRedirect404(
    siteId: string,
    sourcePath: string,
    referrer?: string,
    options?: FetchOptions,
  ): Promise<null> {
    const trimmed = sourcePath.trim();
    if (!trimmed || /^\/+$/.test(trimmed) || trimmed.length > MAX_404_LOG_PATH_LENGTH) {
      return null;
    }

    // Answers 204 with no body: the log row is the site's traffic data.
    // cmsFetch adds the defaultOptions headers under these.
    return cmsFetch<null>(
      `/api/public/cms/${siteId}/redirects/404-logs/`,
      {
        ...options,
        method: "POST",
        headers: mergeHeaders({ "Content-Type": "application/json" }, options?.headers),
        body: JSON.stringify({
          source_path: sourcePath,
          referrer,
        }),
        revalidate: CACHE.NO_CACHE,
        tags: ["redirects", "redirect-404-logs"],
        retries: 0,
      },
    );
  }

  // ============================================================================
  // Store — Products, Categories, Brands, Collections, Orders
  // Note: Uses /api/public/store/ prefix (NOT /api/public/cms/)
  // ============================================================================

  function fetchStoreSettings(
    siteId: string,
    options?: FetchOptions,
  ): Promise<StoreSettings> {
    return cmsFetchItem<StoreSettings>(`/api/public/store/${siteId}/settings/`, {
      revalidate: CACHE.MEDIUM,
      tags: ["store-settings"],
      ...options,
    });
  }

  function fetchProductCategories(
    siteId: string,
    params: {
      page?: number;
      limit?: number;
      search?: string;
      /** Defaults to `order`. */
      ordering?: "order" | "-order" | "name" | "-name";
      /** A parent's id for its children, or `null` for top-level categories only. */
      parent_id?: string | null;
    } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<ProductCategory>> {
    // buildQueryString drops null, but the API reads the literal "null" as
    // "no parent" — without it every category comes back.
    const query = buildQueryString({
      ...params,
      parent_id: params.parent_id === null ? "null" : params.parent_id,
    });
    return cmsFetchPaginated<ProductCategory>(
      `/api/public/store/${siteId}/categories/${query ? `?${query}` : ""}`,
      {
        revalidate: CACHE.SHORT,
        tags: ["product-categories"],
        ...options,
      },
    );
  }

  function fetchProductCategoryBySlug(
    siteId: string,
    slug: string,
    params: {
      page?: number;
      limit?: number;
      sort?: "name_asc" | "name_desc";
      availability?: "in_stock" | "out_of_stock";
    } = {},
    options?: FetchOptions,
  ): Promise<ProductCategoryDetail> {
    const query = buildQueryString(params);
    return cmsFetchItem<ProductCategoryDetail>(
      `/api/public/store/${siteId}/categories/${slug}/${query ? `?${query}` : ""}`,
      {
        revalidate: CACHE.SHORT,
        tags: ["products", "product-categories", `product-category-${slug}`],
        ...options,
      },
    );
  }

  function fetchProductBrands(
    siteId: string,
    params: {
      page?: number;
      limit?: number;
      search?: string;
      /** Defaults to name ascending. */
      ordering?: "name" | "-name";
    } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<ProductBrand>> {
    const query = buildQueryString(params);
    return cmsFetchPaginated<ProductBrand>(
      `/api/public/store/${siteId}/brands/${query ? `?${query}` : ""}`,
      {
        revalidate: CACHE.SHORT,
        tags: ["product-brands"],
        ...options,
      },
    );
  }

  function fetchProductBrandBySlug(
    siteId: string,
    slug: string,
    params: {
      page?: number;
      limit?: number;
      /** One id, or several (array or comma-separated, at most MAX_ID_LIST); includes subcategories. */
      category_id?: string | string[];
      sort?: "name_asc" | "name_desc";
      availability?: "in_stock" | "out_of_stock";
    } = {},
    options?: FetchOptions,
  ): Promise<ProductBrandDetail> {
    const query = buildQueryString({ ...params, category_id: joinIds(params.category_id) });
    return cmsFetchItem<ProductBrandDetail>(
      `/api/public/store/${siteId}/brands/${slug}/${query ? `?${query}` : ""}`,
      {
        revalidate: CACHE.SHORT,
        tags: ["products", "product-brands", `product-brand-${slug}`],
        ...options,
      },
    );
  }

  function fetchProducts(
    siteId: string,
    params: {
      page?: number;
      limit?: number;
      search?: string;
      /** One id, or several (array or comma-separated, at most MAX_ID_LIST); includes subcategories. */
      category_id?: string | string[];
      tag_id?: string;
      /** One id, or several (array or comma-separated, at most MAX_ID_LIST). */
      brand_id?: string | string[];
      is_featured?: "true" | "false";
      /** `sort`, `min_price` and `max_price` are ignored when the store hides prices (newest first instead). */
      sort?: "price_asc" | "price_desc";
      min_price?: number;
      max_price?: number;
      availability?: "in_stock" | "out_of_stock";
    } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<ProductListItem>> {
    const query = buildQueryString({
      ...params,
      category_id: joinIds(params.category_id),
      brand_id: joinIds(params.brand_id),
    });
    return cmsFetchPaginated<ProductListItem>(
      `/api/public/store/${siteId}/products/?${query}`,
      {
        revalidate: CACHE.SHORT,
        tags: ["products"],
        ...options,
      },
    );
  }

  function fetchProductDetail(
    siteId: string,
    slug: string,
    options?: FetchOptions,
  ): Promise<Product> {
    return cmsFetchItem<Product>(`/api/public/store/${siteId}/products/${slug}/`, {
      revalidate: CACHE.SHORT,
      tags: ["products", `product-${slug}`],
      ...options,
    });
  }

  function fetchProductsByTag(
    siteId: string,
    tag: string,
    params: { page?: number; limit?: number } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<ProductTagMatch>> {
    const query = buildQueryString({ tag, ...params });
    return cmsFetchPaginated<ProductTagMatch>(
      `/api/public/store/${siteId}/products/by-tag/${query ? `?${query}` : ""}`,
      {
        revalidate: CACHE.SHORT,
        tags: ["products", `products-tag-${tag}`],
        ...options,
      },
    );
  }

  function fetchCollections(
    siteId: string,
    params: {
      page?: number;
      limit?: number;
      /** @deprecated Ignored by the API — collections are not searchable. */
      search?: string;
      /** Only these collections (array or comma-separated ids). At most MAX_ID_LIST (20), more is a 400. */
      id?: string | string[];
    } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<Collection>> {
    const { search: _search, ...rest } = params;
    const query = buildQueryString({ ...rest, id: joinIds(params.id) });
    return cmsFetchPaginated<Collection>(
      `/api/public/store/${siteId}/collections/${query ? `?${query}` : ""}`,
      {
        revalidate: CACHE.SHORT,
        tags: ["collections"],
        ...options,
      },
    );
  }

  function fetchCollectionDetail(
    siteId: string,
    slug: string,
    params: {
      page?: number;
      limit?: number;
      /** One id, or several (array or comma-separated, at most MAX_ID_LIST); includes subcategories. */
      category_id?: string | string[];
      sort?: "name_asc" | "name_desc";
      availability?: "in_stock" | "out_of_stock";
    } = {},
    options?: FetchOptions,
  ): Promise<CollectionDetail> {
    const query = buildQueryString({ ...params, category_id: joinIds(params.category_id) });
    return cmsFetchItem<CollectionDetail>(
      `/api/public/store/${siteId}/collections/${slug}/${
        query ? `?${query}` : ""
      }`,
      {
        revalidate: CACHE.SHORT,
        tags: ["collections", `collection-${slug}`],
        ...options,
      },
    );
  }

  function fetchCollectionDetailById(
    siteId: string,
    id: string,
    params: {
      page?: number;
      limit?: number;
      /** One id, or several (array or comma-separated, at most MAX_ID_LIST); includes subcategories. */
      category_id?: string | string[];
      sort?: "name_asc" | "name_desc";
      availability?: "in_stock" | "out_of_stock";
    } = {},
    options?: FetchOptions,
  ): Promise<CollectionDetail> {
    const query = buildQueryString({ ...params, category_id: joinIds(params.category_id) });
    return cmsFetchItem<CollectionDetail>(
      `/api/public/store/${siteId}/collections/id/${id}/${
        query ? `?${query}` : ""
      }`,
      {
        revalidate: CACHE.SHORT,
        tags: ["collections", `collection-${id}`],
        ...options,
      },
    );
  }

  /**
   * Place an order (at most MAX_ORDER_ITEMS line items). On a store that hides
   * prices the returned order carries no amounts. A 400 carries per-field
   * details in `error.errors`.
   *
   * Waits up to DEFAULT_SUBMIT_TIMEOUT_MS by default. A timed-out order may
   * still have been placed, so do not resend it automatically.
   */
  function placeOrder(
    siteId: string,
    payload: PlaceOrderPayload,
    options?: FetchOptions,
  ): Promise<Order> {
    const { timeoutMs = DEFAULT_SUBMIT_TIMEOUT_MS, ...fetchOptions } = options ?? {};
    // cmsFetch adds the defaultOptions headers under these.
    return cmsFetchItem<Order>(`/api/public/store/${siteId}/orders/`, {
      revalidate: CACHE.NO_CACHE,
      retries: 0,
      timeoutMs,
      ...fetchOptions,
      method: "POST",
      headers: mergeHeaders({ "Content-Type": "application/json" }, fetchOptions.headers),
      body: JSON.stringify(payload),
    });
  }

  // ============================================================================
  // Sitemap — public endpoints for XML sitemap generation (fetch once per day)
  // ============================================================================

  function fetchSitemapBlogs(
    siteId: string,
    params: { page?: number; limit?: number } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<SitemapBlogItem>> {
    const query = buildQueryString(params);
    return cmsFetchPaginated<SitemapBlogItem>(
      `/api/public/cms/${siteId}/sitemap/blogs/${query ? `?${query}` : ""}`,
      {
        revalidate: CACHE.STATIC,
        tags: ["sitemap", "sitemap-blogs"],
        ...options,
      },
    );
  }

  function fetchSitemapPages(
    siteId: string,
    params: { page?: number; limit?: number } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<SitemapPageItem>> {
    const query = buildQueryString(params);
    return cmsFetchPaginated<SitemapPageItem>(
      `/api/public/cms/${siteId}/sitemap/pages/${query ? `?${query}` : ""}`,
      {
        revalidate: CACHE.STATIC,
        tags: ["sitemap", "sitemap-pages"],
        ...options,
      },
    );
  }

  function fetchSitemapProducts(
    siteId: string,
    params: { page?: number; limit?: number } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<SitemapProductItem>> {
    const query = buildQueryString(params);
    return cmsFetchPaginated<SitemapProductItem>(
      `/api/public/store/${siteId}/sitemap/products/${query ? `?${query}` : ""}`,
      {
        revalidate: CACHE.STATIC,
        tags: ["sitemap", "sitemap-products"],
        ...options,
      },
    );
  }

  function fetchSitemapCollections(
    siteId: string,
    params: { page?: number; limit?: number } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<SitemapCollectionItem>> {
    const query = buildQueryString(params);
    return cmsFetchPaginated<SitemapCollectionItem>(
      `/api/public/store/${siteId}/sitemap/collections/${query ? `?${query}` : ""}`,
      {
        revalidate: CACHE.STATIC,
        tags: ["sitemap", "sitemap-collections"],
        ...options,
      },
    );
  }

  // Resource key -> backend path. Store resources are namespaced under
  // /store/ and their keys are prefixed to avoid colliding with the CMS
  // `categories` route, which is a different resource entirely.
  const SITEMAP_ROUTES: Record<
    SitemapResource,
    { segment: string; store: boolean }
  > = {
    blogs: { segment: "blogs", store: false },
    pages: { segment: "pages", store: false },
    services: { segment: "services", store: false },
    events: { segment: "events", store: false },
    albums: { segment: "albums", store: false },
    "team-members": { segment: "team-members", store: false },
    "team-categories": { segment: "team-categories", store: false },
    "brand-groups": { segment: "brand-groups", store: false },
    products: { segment: "products", store: true },
    collections: { segment: "collections", store: true },
    "product-categories": { segment: "categories", store: true },
    "product-brands": { segment: "brands", store: true },
  };

  /**
   * Fetch any sitemap resource. Returns slug/url, title/name, image (where
   * the content type has one) and `updatedAt` for `lastModified`.
   */
  function fetchSitemap<R extends SitemapResource>(
    siteId: string,
    resource: R,
    params: { page?: number; limit?: number } = {},
    options?: FetchOptions,
  ): Promise<PaginatedResponse<SitemapResourceMap[R]>> {
    const { segment, store } = SITEMAP_ROUTES[resource];
    const namespace = store ? "store" : "cms";
    const query = buildQueryString(params);
    return cmsFetchPaginated<SitemapResourceMap[R]>(
      `/api/public/${namespace}/${siteId}/sitemap/${segment}/${query ? `?${query}` : ""}`,
      {
        revalidate: CACHE.STATIC,
        tags: ["sitemap", `sitemap-${resource}`],
        ...options,
      },
    );
  }

  return {
    // Default page size for list endpoints (categories, team, brands, testimonials, etc.)
    LIST_DEFAULT_LIMIT,
    // Header, Footer, Site Config
    fetchHeader,
    fetchFooter,
    fetchSiteConfig,
    // Pages
    fetchPages,
    fetchPageByUrl,
    fetchPageByType,
    // About
    fetchAboutUs,
    // Services
    fetchServices,
    fetchServiceBySlug,
    // Blogs
    fetchBlogs,
    fetchBlogBySlug,
    // Categories
    fetchCategories,
    fetchCategoryBySlug,
    fetchCategoryById,
    // Team Members
    fetchTeamMembers,
    fetchTeamMembersByCategory,
    fetchTeamMemberBySlug,
    // Albums
    fetchAlbums,
    fetchAlbumBySlug,
    fetchAlbumById,
    fetchAlbumItems,
    // Brands
    fetchBrandGroups,
    fetchBrandGroupBySlug,
    fetchBrandGroupById,
    fetchBrands,
    // Testimonials
    fetchTestimonials,
    // Events
    fetchEvents,
    fetchEventBySlug,
    // FAQ Groups
    fetchFaqGroups,
    fetchFaqGroupById,
    fetchFaqs,
    // Redirects
    fetchRedirects,
    resolveRedirect,
    reportRedirect404,
    // Contact
    submitContactForm,
    fetchContactConfig,
    // Store
    fetchStoreSettings,
    fetchProductCategories,
    fetchProductBrands,
    fetchProductBrandBySlug,
    fetchProductCategoryBySlug,
    fetchProducts,
    fetchProductDetail,
    fetchProductsByTag,
    fetchCollections,
    fetchCollectionDetail,
    fetchCollectionDetailById,
    placeOrder,
    // Sitemap
    fetchSitemap,
    fetchSitemapBlogs,
    fetchSitemapPages,
    fetchSitemapProducts,
    fetchSitemapCollections,
    // Generic fetch utilities
    fetch: cmsFetch,
    fetchPaginated: cmsFetchPaginated,
    utils: {
      buildQueryString,
    },
  };
}
