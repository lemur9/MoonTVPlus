import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getConfig } from '@/lib/config';
import { safeFetch } from '@/lib/safe-http';
import { getNextApiKey } from '@/lib/tmdb.client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store' };

function error(status: number, message: string) {
  return NextResponse.json({ error: message }, { status, headers });
}

// Restrict requests to known TMDB resources. No caller-supplied URL or API key.
function resource(params: URLSearchParams) {
  const type = params.get('type');
  const action = params.get('action');
  const id = params.get('id');
  const page = params.get('page') ?? '1';
  if (type !== 'tv' && type !== 'movie') return null;
  if (!/^[1-9][0-9]{0,2}$/.test(page) || Number(page) > 500) return null;
  if (action === 'popular' || action === 'top_rated') {
    return { path: `${type}/${action}`, page };
  }
  if (!id || !/^[1-9][0-9]{0,9}$/.test(id)) return null;
  switch (action) {
    case 'recommendations':
    case 'similar':
      return { path: `${type}/${id}/${action}`, page };
    case 'external_ids':
      return { path: `${type}/${id}/external_ids` };
    case 'detail':
      return {
        path: `${type}/${id}`,
        append: 'credits,recommendations,similar,external_ids',
      };
    default:
      return null;
  }
}

export async function GET(request: NextRequest) {
  if (!getAuthInfoFromCookie(request)?.username) return error(401, '请先登录');
  const params = request.nextUrl.searchParams;
  const capabilities = params.get('action') === 'capabilities';
  const target = resource(params);
  if (!target && !capabilities) return error(400, '请求参数无效');
  try {
    const { SiteConfig: config } = await getConfig();
    const keys = config.TMDBApiKey?.trim();
    if (!keys) return error(400, '站点未配置 TMDB');
    if (!target) return NextResponse.json({ version: 1 }, { headers });

    const base = (
      config.TMDBReverseProxy?.trim() || 'https://api.themoviedb.org'
    ).replace(/\/+$/, '');
    const url = new URL(`${base}/3/${target.path}`);
    const key = getNextApiKey(keys);
    if (!key) return error(400, '站点未配置 TMDB');
    url.searchParams.set('api_key', key);
    url.searchParams.set('language', 'zh-CN');
    if (target.page) url.searchParams.set('page', target.page);
    if (target.append)
      url.searchParams.set('append_to_response', target.append);
    const options = {
      signal: AbortSignal.timeout(12000),
      redirect: 'error' as const,
    };
    const edge =
      process.env.CF_PAGES === '1' || process.env.BUILD_TARGET === 'cloudflare';
    const result = edge
      ? await fetch(url, { ...options, cache: 'no-store' })
      : await safeFetch(url.toString(), options, config.TMDBProxy);
    if (!result.ok) {
      // An upstream key failure must not expire the viewer's login.
      return error(
        [404, 429].includes(result.status) ? result.status : 502,
        'TMDB 暂不可用'
      );
    }
    const data = await result.json();
    if (params.get('action') === 'external_ids') {
      return NextResponse.json({ imdb_id: data.imdb_id ?? null }, { headers });
    }
    return NextResponse.json(data, { headers });
  } catch {
    return error(502, 'TMDB 请求失败');
  }
}
