// 통학구역 판정·검색 로직. 파일·네트워크에 의존하지 않아 Cloudflare Workers에서도 그대로 쓴다.

export const NOTICE =
  '기준일 2026-09-20. 행정예고 중인 변경과 미확정 신축 단지는 반영되지 않음. 최종 확인은 교육지원청 공고로.';

// 데이터를 갱신하면 이 세 값과 NOTICE의 기준일을 함께 바꾼다.
export const DATA_INFO = {
  baseDate: '2026-09-20',
  nextUpdate: '2027-03-31', // 공공데이터포털 다음 등록 예정일
  nextSchoolYear: '2027학년도',
};

// 공식 학구도 조회 서비스 (2026-12-21 접속 확인, 제목 '학구도안내서비스')
export const OFFICIAL_SERVICE_URL = 'https://schoolzone.emac.kr';

/** 응답마다 붙는 주의사항. 날짜에 따라 문구가 바뀐다. */
export function cautions(now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const list = [];
  if (today <= DATA_INFO.nextUpdate) {
    list.push(
      `${DATA_INFO.nextSchoolYear} 통학구역 변경분은 ${DATA_INFO.nextUpdate} 등록 예정 자료부터 반영됩니다. ` +
        `그 전까지 ${DATA_INFO.nextSchoolYear} 취학·전학 배정은 교육지원청 공고와 취학통지서를 기준으로 하세요.`,
    );
  } else {
    list.push(
      `다음 갱신 예정일(${DATA_INFO.nextUpdate})이 지났습니다. 이 서버 데이터(기준일 ${DATA_INFO.baseDate})가 최신이 아닐 수 있습니다.`,
    );
  }
  list.push('통학구역 판정은 참고용이며 실제 학교 배정 결정이 아닙니다.');
  list.push(`주소 한 곳의 통학구역을 지도로 확인하려면 공식 학구도안내서비스(${OFFICIAL_SERVICE_URL})를 함께 보세요.`);
  return list;
}

const GB_LABEL = { 0: '통학구역', 1: '공동통학구역' };

// 경기도 대략 범위(여유 포함)
export const GYEONGGI_BOUNDS = { minLon: 126.2, maxLon: 127.95, minLat: 36.85, maxLat: 38.35 };

// ---------- 이름 정리 ----------
const compact = (s) => String(s ?? '').replace(/\s+/g, '');

/** 사용자가 쓴 학교명을 데이터의 표기(…초, …분교장)에 맞춘다. */
export function normalizeSchool(q) {
  let s = compact(q).replace(/초등학교/g, '초').replace(/분교장?$/, '분교장');
  s = s.replace(/(통학구역|공동통학구역)$/, '');
  return s;
}

function normalizeOffice(q) {
  return compact(q).replace(/^경기도?/, '').replace(/(교육지원청|교육청)$/, '');
}

/**
 * HAKGUDO_NM 해석.
 *  정현초통학구역 → [정현초]
 *  병점초새봄초공동통학구역 → [병점초, 새봄초]
 *  수원금호초호매실초공동(일방)통학구역 → 일방 공동
 *  연천초대광초상리초 소규모학교 공동통학구역 → 소규모학교 공동
 *  화성청계초여울초공동통학구역[조건…] → 적용 조건 분리
 */
export function parseZoneName(name, vocab = new Set()) {
  const raw = String(name ?? '');
  const m = raw.match(/^([^[]*)(?:\[(.*)\])?\s*$/s);
  let body = (m?.[1] ?? raw).trim();
  const condition = m?.[2]?.trim() || null;
  const oneWay = /\(일방\)/.test(body);
  const smallSchool = /소규모학교/.test(body);

  const parts = body.split(/\s*및\s*/);
  const schools = [];
  for (let p of parts) {
    p = compact(p)
      .replace(/\(일방\)/g, '')
      .replace(/소규모학교/g, '')
      .replace(/(공동)?통학구역$/, '');
    for (const s of splitSchools(p, vocab)) if (!schools.includes(s)) schools.push(s);
  }
  return { schools, condition, oneWay, smallSchool };
}

// 학교명이 이어 붙은 문자열을 나눈다. 아는 학교명(vocab)을 가장 길게 먼저 맞추고, 모르면 '…초'/'…분교(장)' 단위로 자른다.
function splitSchools(s, vocab) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    let hit = null;
    for (let j = s.length; j > i + 1; j--) {
      const cand = s.slice(i, j);
      if (vocab.has(cand)) { hit = cand; break; }
      // 공동구역 이름에는 '…분교'로, 단독 구역 이름에는 '…분교장'으로 적히는 경우가 있다
      if (cand.endsWith('분교') && vocab.has(cand + '장')) { hit = cand; break; }
    }
    if (!hit) {
      const rest = s.slice(i);
      // '장락분교장'처럼 본교 이름 없이 분교로 시작하면 분교까지, 아니면 '…초'까지 자른다
      const mm = rest.match(/^[^초]{1,}?분교장?/) || rest.match(/^.{2,}?초/);
      hit = mm ? mm[0] : rest;
    }
    let name = hit.endsWith('분교') ? hit + '장' : hit;
    i += hit.length;
    if (!vocab.has(name) && /^[^초]+분교장$/.test(name)) {
      // 분교 이름만 적힌 경우 사전의 '본교+분교' 이름으로 맞춘다 (장락분교장 → 미원초장락분교장)
      const full = [...vocab].filter((v) => v.endsWith(name));
      if (full.length === 1) name = full[0];
      // 사전에 없으면 바로 앞 본교에 붙인다 ('백암초' + '수정분교장' → '백암초수정분교장')
      else if (out.length && out.at(-1).endsWith('초')) { out[out.length - 1] += name; continue; }
    }
    out.push(name);
  }
  return out;
}

// ---------- 기하 ----------
function bboxOf(polys) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of polys) for (const r of p) for (const [x, y] of r) {
    if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

// 짝수-홀수 규칙: 구멍과 여러 조각을 한 번에 처리
function containsPoint(polys, x, y) {
  let inside = false;
  for (const p of polys) for (const r of p) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i], [xj, yj] = r[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

// 점에서 경계까지 거리(m). 짧은 거리라 위도 기준 등장방형 근사로 충분하다.
function distanceToBoundaryM(polys, lon, lat) {
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110574;
  let best = Infinity;
  for (const p of polys) for (const r of p) for (let i = 0; i < r.length - 1; i++) {
    const ax = (r[i][0] - lon) * kx, ay = (r[i][1] - lat) * ky;
    const bx = (r[i + 1][0] - lon) * kx, by = (r[i + 1][1] - lat) * ky;
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    let t = len ? -(ax * dx + ay * dy) / len : 0;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best) best = d;
  }
  return best;
}

// 선 단순화(Douglas-Peucker). 허용 오차는 m 단위.
function simplifyLine(pts, tolM) {
  const ky = 110574, kx = 111320 * Math.cos((pts[0][1] * Math.PI) / 180);
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    const dx = (pts[e][0] - pts[s][0]) * kx, dy = (pts[e][1] - pts[s][1]) * ky, len = dx * dx + dy * dy;
    let best = tolM, at = -1;
    for (let i = s + 1; i < e; i++) {
      const px = (pts[i][0] - pts[s][0]) * kx, py = (pts[i][1] - pts[s][1]) * ky;
      const t = len ? Math.max(0, Math.min(1, (px * dx + py * dy) / len)) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy);
      if (d > best) { best = d; at = i; }
    }
    if (at > 0) { keep[at] = 1; stack.push([s, at], [at, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// 닫힌 고리는 시작점에서 가장 먼 점에서 둘로 나눠 단순화한다. 면이 사라질 정도면 원래 고리를 둔다.
function simplifyRing(ring, tolM) {
  let far = 0, best = -1;
  ring.forEach(([x, y], i) => {
    const d = (x - ring[0][0]) ** 2 + (y - ring[0][1]) ** 2;
    if (d > best) { best = d; far = i; }
  });
  if (far === 0) return ring;
  const out = [...simplifyLine(ring.slice(0, far + 1), tolM), ...simplifyLine(ring.slice(far), tolM).slice(1)];
  return out.length >= 4 ? out : ring;
}

const countPoints = (list) => list.reduce((n, polys) => n + polys.flat().reduce((m, r) => m + r.length, 0), 0);

/** 구역들의 경계를 GeoJSON으로 만든다. 점이 maxPoints를 넘으면 들어갈 때까지 더 단순화한다. */
export function zonesToGeoJSON(zones, { maxPoints = 600 } = {}) {
  const original = zones.map((z) => z.polys);
  const originalPoints = countPoints(original);
  let shapes = original, points = originalPoints, toleranceM = 0;
  for (const tol of [3, 5, 8, 12, 20, 30, 50]) {
    if (points <= maxPoints) break;
    shapes = original.map((polys) => polys.map((p) => p.map((r) => simplifyRing(r, tol))));
    points = countPoints(shapes);
    toleranceM = tol;
  }
  const geojson = {
    type: 'FeatureCollection',
    features: zones.map((z, i) => ({
      type: 'Feature',
      properties: {
        구역ID: z.p.HAKGUDO_ID,
        구역명: z.p.HAKGUDO_NM,
        구분: GB_LABEL[String(z.p.HAKGUDO_GB)],
        학교: z.schools,
      },
      geometry: { type: 'MultiPolygon', coordinates: shapes[i] },
    })),
  };
  const b = bboxOf(zones.flatMap((z) => z.polys));
  return { geojson, points, originalPoints, toleranceM, bounds: { 서: b[0], 남: b[1], 동: b[2], 북: b[3] } };
}

// ---------- 색인 ----------
export class ZoneIndex {
  constructor(geojson) {
    const feats = geojson.features ?? [];
    this.metadata = geojson.metadata ?? {};
    // 단독 통학구역 이름으로 학교명 사전을 만든다
    const vocab = new Set();
    for (const f of feats) {
      if (String(f.properties.HAKGUDO_GB) === '0') vocab.add(compact(f.properties.HAKGUDO_NM).replace(/통학구역$/, ''));
    }
    this.vocab = vocab;
    this.zones = feats.map((f) => {
      const p = f.properties;
      const g = f.geometry;
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
      const parsed = parseZoneName(p.HAKGUDO_NM, vocab);
      return { p, polys, bbox: bboxOf(polys), ...parsed };
    });
    this.offices = [...new Set(this.zones.map((z) => z.p.EDU_NM))].sort();
  }

  describe(z, extra = {}) {
    const gb = String(z.p.HAKGUDO_GB);
    return {
      구역ID: z.p.HAKGUDO_ID,
      구역명: z.p.HAKGUDO_NM,
      구분: GB_LABEL[gb] ?? gb,
      공동통학구역: gb === '1',
      ...(gb === '1'
        ? { 공동_유형: z.oneWay ? '일방(한쪽 방향으로만 선택 가능, 방향은 교육지원청 공고 확인)' : z.smallSchool ? '소규모학교 공동' : '공동' }
        : {}),
      학교: z.schools,
      ...(z.condition ? { 적용조건: z.condition } : {}),
      교육지원청: z.p.EDU_NM,
      시군구코드: z.p.SD_CD && z.p.SGG_CD ? `${z.p.SD_CD}${z.p.SGG_CD}` : null,
      생성일: z.p.CRE_DT ?? null,
      갱신일: z.p.UPD_DT ?? null,
      기준일: z.p.BASE_DT ?? null,
      ...extra,
    };
  }

  /** 좌표가 속한 모든 구역(통학구역 + 공동통학구역). 없으면 가까운 구역을 참고로 준다. */
  findAt(lon, lat, { nearBoundaryM = 30, nearestWithinM = 300 } = {}) {
    const hits = [];
    const near = [];
    for (const z of this.zones) {
      const [a, b, c, d] = z.bbox;
      const pad = 0.004; // 약 350m
      if (lon < a - pad || lon > c + pad || lat < b - pad || lat > d + pad) continue;
      const inside = lon >= a && lon <= c && lat >= b && lat <= d && containsPoint(z.polys, lon, lat);
      const dist = distanceToBoundaryM(z.polys, lon, lat);
      if (inside) hits.push({ z, dist });
      else if (dist <= nearestWithinM) near.push({ z, dist });
    }
    hits.sort((x, y) => Number(x.z.p.HAKGUDO_GB) - Number(y.z.p.HAKGUDO_GB));
    near.sort((x, y) => x.dist - y.dist);
    const boundaryRisk = hits.some((h) => h.dist < nearBoundaryM) || near.some((n) => n.dist < nearBoundaryM);
    return {
      zones: hits.map((h) => this.describe(h.z, { 경계까지_m: Math.round(h.dist) })),
      nearby: near.slice(0, 5).map((n) => this.describe(n.z, { 떨어진_거리_m: Math.round(n.dist) })),
      boundaryRisk,
    };
  }

  /** 학교명으로 관련 구역(그 학교가 들어간 모든 구역). 정확히 맞는 학교가 있으면 그것만, 없으면 부분 일치. */
  zonesForSchool(query) {
    const q = normalizeSchool(query);
    if (!q) return { matched: [], zones: [] };
    const variants = new Set([q]);
    if (!/(초|분교장)$/.test(q)) variants.add(q + '초');
    let matched = [...this.allSchools()].filter((s) => variants.has(s));
    if (!matched.length) matched = [...this.allSchools()].filter((s) => s.includes(q));
    const set = new Set(matched);
    const zones = this.zones.filter((z) => z.schools.some((s) => set.has(s)));
    return { matched, zones };
  }

  allSchools() {
    if (!this._schools) {
      this._schools = new Set();
      for (const z of this.zones) for (const s of z.schools) this._schools.add(s);
    }
    return this._schools;
  }

  matchOffice(query) {
    const q = normalizeOffice(query);
    if (!q) return [];
    return this.offices.filter((o) => normalizeOffice(o).includes(q));
  }
}

export function inGyeonggi(lon, lat) {
  const b = GYEONGGI_BOUNDS;
  return lon >= b.minLon && lon <= b.maxLon && lat >= b.minLat && lat <= b.maxLat;
}
