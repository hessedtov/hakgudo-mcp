// 브이월드 주소→좌표 (https://www.vworld.kr/dev/v4dv_geocoderguide2_s001.do)
// fetch만 써서 Node 18+와 Cloudflare Workers에서 같이 돈다.

const ENDPOINT = 'https://api.vworld.kr/req/address';

/**
 * @returns {Promise<{lon:number, lat:number, type:'road'|'parcel', refined:string|null, level1:string|null}>}
 */
export async function geocodeVworld(address, { key, domain, timeoutMs = 8000, fetchImpl = fetch } = {}) {
  if (!key) throw new Error('VWORLD_API_KEY가 없습니다.');
  const errors = [];
  // 도로명 먼저, 안 되면 지번. 단 '…동 12-3', '…리 산5번지'처럼 지번 꼴이면 지번 먼저
  // (도로명 검색은 '병점동 1'을 '병점동로42번길 1'로 끌어다 맞추기도 한다)
  const looksParcel = /(동|리|가)\s*(산\s*)?\d+(-\d+)?\s*(번지)?\s*$/.test(address.trim()) && !/(로|길)\s*\d/.test(address);
  for (const type of looksParcel ? ['parcel', 'road'] : ['road', 'parcel']) {
    const qs = new URLSearchParams({
      service: 'address', request: 'getcoord', version: '2.0', crs: 'epsg:4326',
      address, refine: 'true', simple: 'false', format: 'json', type, key,
    });
    if (domain) qs.set('domain', domain);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let body;
    try {
      const res = await fetchImpl(`${ENDPOINT}?${qs}`, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      body = await res.json();
    } catch (e) {
      throw new Error(`브이월드 지오코더 호출 실패: ${e.name === 'AbortError' ? '시간 초과' : e.message}`);
    } finally {
      clearTimeout(timer);
    }
    const r = body?.response;
    if (r?.status === 'OK' && r.result?.point) {
      return {
        lon: Number(r.result.point.x),
        lat: Number(r.result.point.y),
        type,
        refined: r.refined?.text ?? null,
        level1: r.refined?.structure?.level1 ?? null,
        source: '브이월드',
      };
    }
    if (r?.status === 'ERROR') {
      // 키 오류 등은 지번으로 다시 해도 같으니 바로 알린다 (키 값은 메시지에 넣지 않는다)
      throw new Error(`브이월드 오류: ${r.error?.code ?? ''} ${r.error?.text ?? ''}`.trim());
    }
    errors.push(`${type === 'road' ? '도로명' : '지번'}: ${r?.status ?? '응답 없음'}`);
  }
  const err = new Error(`주소를 찾지 못했습니다 (${errors.join(', ')}). 주소를 더 자세히 쓰거나 좌표로 물어 주세요.`);
  err.code = 'NOT_FOUND';
  throw err;
}

// 카카오 로컬 주소 검색 (https://developers.kakao.com/docs/latest/ko/local/dev-guide#address-coord)
// 브이월드는 해외·클라우드 IP를 받지 않아 Cloudflare Workers에서는 이쪽을 쓴다.
const KAKAO_ENDPOINT = 'https://dapi.kakao.com/v2/local/search/address.json';

export async function geocodeKakao(address, { key, timeoutMs = 8000, fetchImpl = fetch } = {}) {
  if (!key) throw new Error('KAKAO_REST_KEY가 없습니다.');
  const qs = new URLSearchParams({ query: address, analyze_type: 'similar', size: '5' });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res, body;
  try {
    res = await fetchImpl(`${KAKAO_ENDPOINT}?${qs}`, { headers: { Authorization: `KakaoAK ${key}` }, signal: ctrl.signal });
    body = await res.json().catch(() => null);
  } catch (e) {
    throw new Error(`카카오 주소 검색 호출 실패: ${e.name === 'AbortError' ? '시간 초과' : e.message}`);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    // 키 값은 메시지에 넣지 않는다
    throw new Error(`카카오 주소 검색 오류: HTTP ${res.status} ${body?.errorType ?? ''} ${body?.message ?? ''}`.trim());
  }
  const docs = body?.documents ?? [];
  if (!docs.length) {
    // 주소로 못 찾으면 장소 이름(아파트·역·건물)으로 한 번 더 찾는다. 경기도 결과만 쓴다.
    const place = await kakaoKeyword(address, { key, timeoutMs, fetchImpl });
    if (place) return place;
    const err = new Error('주소를 찾지 못했습니다. 카카오는 실제로 있는 번지만 찾으니 번지를 정확히(예: 진안동 870-1) 쓰거나, 아파트·건물 이름이나 좌표로 물어 주세요.');
    err.code = 'NOT_FOUND';
    throw err;
  }
  const d = docs[0];
  const road = d.road_address, parcel = d.address;
  return {
    lon: Number(d.x),
    lat: Number(d.y),
    type: String(d.address_type).startsWith('ROAD') ? 'road' : 'parcel',
    refined: road?.address_name || parcel?.address_name || d.address_name,
    level1: road?.region_1depth_name || parcel?.region_1depth_name || null,
    candidates: docs.length > 1 ? docs.map((x) => x.address_name) : undefined,
    source: '카카오',
  };
}

async function kakaoKeyword(query, { key, timeoutMs, fetchImpl }) {
  const qs = new URLSearchParams({ query, size: '15' });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`https://dapi.kakao.com/v2/local/search/keyword.json?${qs}`, {
      headers: { Authorization: `KakaoAK ${key}` }, signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const body = await res.json().catch(() => null);
    const inGg = (body?.documents ?? []).filter((d) => String(d.address_name).startsWith('경기'));
    if (!inGg.length) return null;
    const d = inGg[0];
    return {
      lon: Number(d.x),
      lat: Number(d.y),
      type: 'place',
      refined: `${d.place_name} (${d.road_address_name || d.address_name})`,
      level1: '경기',
      candidates: inGg.length > 1 ? inGg.map((x) => `${x.place_name} (${x.road_address_name || x.address_name})`) : undefined,
      source: '카카오',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
