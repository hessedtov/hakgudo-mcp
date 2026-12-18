// MCP 도구 정의. stdio 서버와 (나중의) Cloudflare Workers 서버가 같이 쓴다.
import { z } from 'zod';
import { NOTICE, cautions, inGyeonggi, zonesToGeoJSON } from './zones.mjs';
import { geocodeVworld, geocodeKakao } from './geocode.mjs';

const GB = { 통학구역: '0', 공동통학구역: '1' };

export const SERVER_INFO = { name: 'gyeonggi-hakgudo', version: '0.3.0' };
export const SERVER_INSTRUCTIONS =
  '경기도 초등학교 통학구역 판정 전용 서버다. 위치→통학구역(find_school_zone), 목록(list_zones), 학교별 구역 정보(zone_info), 지도용 구역 경계(zone_geometry)를 준다. ' +
  '통학구역을 지도로 보여 달라고 하면 zone_geometry의 GeoJSON으로 지도를 그린다. ' +
  '학생 수·학급 수 등 학교 현황은 학교알리미 쪽 도구를 쓴다. ' +
  '응답 끝의 ※ 기준일·주의 문구(다음 학년도 통학구역은 다음 갱신 자료부터 반영된다는 점 포함)를 답변에 빠짐없이 함께 전한다.';

function reply(obj, { isError = false, extra = [] } = {}) {
  return {
    content: [
      { type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) },
      ...extra.map((text) => ({ type: 'text', text })),
      { type: 'text', text: [`※ ${NOTICE}`, ...cautions().map((c) => `※ ${c}`)].join('\n') },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

const fail = (msg) => reply({ 오류: msg }, { isError: true });

/**
 * @param {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} server
 * 지오코더: kakaoKey가 있으면 카카오, 없고 vworldKey가 있으면 브이월드, 둘 다 없으면 좌표만 받는다.
 * @param {{ index: import('./zones.mjs').ZoneIndex, vworldKey?: string, vworldDomain?: string, kakaoKey?: string, fetchImpl?: typeof fetch }} ctx
 */
export function registerTools(server, ctx) {
  const { index } = ctx;
  const geocode = ctx.kakaoKey
    ? (a) => geocodeKakao(a, { key: ctx.kakaoKey, fetchImpl: ctx.fetchImpl })
    : ctx.vworldKey
      ? (a) => geocodeVworld(a, { key: ctx.vworldKey, domain: ctx.vworldDomain, fetchImpl: ctx.fetchImpl })
      : null;
  const geocoderName = ctx.kakaoKey ? '카카오 로컬 주소 검색' : '브이월드 지오코더(도로명 우선, 지번 꼴이면 지번 먼저)';
  const canGeocode = Boolean(geocode);

  server.registerTool(
    'find_school_zone',
    {
      title: '위치로 초등학교 통학구역 찾기',
      description:
        '경기도의 한 위치(위도·경도' + (canGeocode ? ' 또는 주소' : '') + ')가 속한 초등학교 통학구역과 공동통학구역을 모두 돌려준다. ' +
        '공동통학구역은 단독 통학구역과 겹치지 않는 별도 구역이며, 그 안이면 구역에 적힌 학교들 중에서 고를 수 있다는 뜻이다. ' +
        (canGeocode
          ? `주소는 ${geocoderName}으로 좌표로 바꾼다.`
          : '이 서버에는 지오코더 키가 없어 주소는 받지 않는다. 위도·경도(WGS84)를 넣어야 한다.') +
        ' 학생 수·학급 수 같은 학교 정보는 이 도구가 주지 않는다.',
      inputSchema: {
        latitude: z.number().min(-90).max(90).optional().describe('위도(WGS84), 예: 37.2005'),
        longitude: z.number().min(-180).max(180).optional().describe('경도(WGS84), 예: 127.0251'),
        ...(canGeocode
          ? { address: z.string().min(2).optional().describe('도로명 또는 지번 주소, 예: 경기도 화성시 병점중앙로 100') }
          : {}),
      },
      annotations: { readOnlyHint: true, openWorldHint: canGeocode },
    },
    async ({ latitude, longitude, address }) => {
      const 위치 = {};
      let lat = latitude, lon = longitude;
      if (lat == null || lon == null) {
        if (lat != null || lon != null) return fail('위도와 경도를 둘 다 넣어 주세요.');
        if (!address) return fail(canGeocode ? '위도·경도나 주소 중 하나를 넣어 주세요.' : '위도와 경도를 넣어 주세요. (이 주소에서는 주소 검색을 쓸 수 없습니다.)');
        if (!canGeocode) return fail('이 서버 주소에서는 주소 검색을 쓸 수 없습니다. 위도·경도로 물어 주세요.');
        try {
          const g = await geocode(address);
          lat = g.lat; lon = g.lon;
          const kind = g.type === 'road' ? '도로명 주소 검색' : g.type === 'place' ? '장소 이름 검색' : '지번 주소 검색';
          Object.assign(위치, { 입력주소: address, 정제주소: g.refined, 좌표출처: `${g.source} ${kind}` });
          if (g.type === 'place') 위치.확인 = '주소가 아니라 장소 이름으로 찾은 위치입니다. 단지·건물의 대표 지점이라, 큰 단지는 동마다 통학구역이 다를 수 있습니다.';
          if (g.candidates) 위치.다른_후보 = g.candidates.slice(1, 6);
          if (g.level1 && !g.level1.includes('경기')) 위치.주의 = `주소가 ${g.level1}로 해석됐습니다. 이 서버는 경기도 구역만 가지고 있습니다.`;
        } catch (e) {
          return fail(e.message);
        }
      } else {
        위치.좌표출처 = '입력 좌표';
        if (address) 위치.참고 = '좌표와 주소가 함께 와서 좌표를 썼습니다.';
      }
      위치.위도 = lat; 위치.경도 = lon;

      if (!inGyeonggi(lon, lat)) {
        return reply({ 위치, 판정: '경기도 범위 밖', 설명: '이 서버는 경기도교육청 관할 통학구역만 다룹니다. 위도·경도 순서가 바뀌지 않았는지도 확인해 주세요.' });
      }

      const r = index.findAt(lon, lat);
      const 통학구역 = r.zones.filter((z) => !z.공동통학구역);
      const 공동통학구역 = r.zones.filter((z) => z.공동통학구역);
      const out = {
        위치,
        판정: r.zones.length
          ? `통학구역 ${통학구역.length}곳, 공동통학구역 ${공동통학구역.length}곳`
          : '어느 통학구역에도 들어가지 않음',
        통학구역,
        공동통학구역,
      };
      if (공동통학구역.length) out.설명 = '공동통학구역은 그 구역에 적힌 학교 가운데에서 고를 수 있는 구역입니다. 일방·조건부 구역은 적용 조건을 확인하세요.';
      if (r.zones.length > 1) out.주의 = '구역이 2곳 이상 겹칩니다(이 데이터에서 공동통학구역은 보통 단독 통학구역과 겹치지 않음). 경계 데이터 겹침일 수 있으니 교육지원청에 확인하세요.';
      if (r.boundaryRisk) {
        out.경계주의 = '구역 경계에서 30m 안쪽입니다. 경계는 2m 단위로 단순화했고 주소 좌표도 건물 대표점이라, 실제 배정이 다를 수 있습니다.';
      }
      if (!r.zones.length || r.boundaryRisk) out.가까운구역 = r.nearby;
      if (!r.zones.length) out.설명 = '통학구역 밖(하천·산지·도 경계 등)이거나 좌표가 부정확할 수 있습니다. 가까운 구역을 참고로 붙였습니다.';
      return reply(out);
    },
  );

  server.registerTool(
    'list_zones',
    {
      title: '통학구역 목록',
      description:
        '교육지원청이나 학교명으로 경기도 초등학교 통학구역 목록을 준다. 둘 다 비우면 교육지원청별 구역 수를 준다. ' +
        '교육지원청은 "수원", "화성오산", "경기도고양교육지원청"처럼 일부만 써도 된다.',
      inputSchema: {
        education_office: z.string().optional().describe('교육지원청, 예: 화성오산 / 경기도수원교육지원청'),
        school: z.string().optional().describe('학교명, 예: 병점초 / 병점초등학교'),
        zone_type: z.enum(['전체', '통학구역', '공동통학구역']).default('전체').describe('구역 구분'),
        limit: z.number().int().min(1).max(2000).default(300).describe('최대 개수'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ education_office, school, zone_type = '전체', limit = 300 }) => {
      if (!education_office && !school) {
        const counts = {};
        for (const z of index.zones) {
          const c = (counts[z.p.EDU_NM] ??= { 교육지원청: z.p.EDU_NM, 통학구역: 0, 공동통학구역: 0 });
          String(z.p.HAKGUDO_GB) === '1' ? c.공동통학구역++ : c.통학구역++;
        }
        return reply({ 설명: '교육지원청이나 학교명을 넣으면 구역 목록을 줍니다.', 전체_구역수: index.zones.length, 교육지원청별: Object.values(counts).sort((a, b) => a.교육지원청.localeCompare(b.교육지원청, 'ko')) });
      }
      let zones = index.zones;
      const 조건 = {};
      if (education_office) {
        const offices = index.matchOffice(education_office);
        if (!offices.length) return fail(`'${education_office}'에 맞는 교육지원청이 없습니다. 가능한 값: ${index.offices.join(', ')}`);
        조건.교육지원청 = offices;
        const set = new Set(offices);
        zones = zones.filter((z) => set.has(z.p.EDU_NM));
      }
      if (school) {
        const { matched, zones: zs } = index.zonesForSchool(school);
        if (!matched.length) return fail(`'${school}'이(가) 들어간 구역을 찾지 못했습니다.`);
        조건.학교 = matched;
        const ids = new Set(zs.map((z) => z.p.HAKGUDO_ID));
        zones = zones.filter((z) => ids.has(z.p.HAKGUDO_ID));
      }
      if (zone_type !== '전체') zones = zones.filter((z) => String(z.p.HAKGUDO_GB) === GB[zone_type]);
      zones = [...zones].sort((a, b) => a.p.EDU_NM.localeCompare(b.p.EDU_NM, 'ko') || a.p.HAKGUDO_NM.localeCompare(b.p.HAKGUDO_NM, 'ko'));
      const list = zones.slice(0, limit).map((z) => {
        const d = index.describe(z);
        return { 구역ID: d.구역ID, 구역명: d.구역명, 구분: d.구분, ...(d.공동_유형 ? { 공동_유형: d.공동_유형 } : {}), 학교: d.학교, 교육지원청: d.교육지원청, 갱신일: d.갱신일 };
      });
      return reply({
        조건, 구분: zone_type, 개수: zones.length,
        ...(zones.length > limit ? { 잘림: `${limit}개만 보였습니다. limit를 늘리거나 조건을 좁히세요.` } : {}),
        구역: list,
      });
    },
  );

  server.registerTool(
    'zone_info',
    {
      title: '학교의 통학구역 정보',
      description:
        '학교명으로 그 학교의 통학구역 ID·갱신일·기준일과 공동통학구역에 들어가는지, 들어가면 어느 학교와 묶였는지를 준다. ' +
        '이름이 같은 학교가 여러 교육지원청에 있으면 모두 준다.',
      inputSchema: {
        school: z.string().min(1).describe('학교명, 예: 정현초 / 정현초등학교 / 팔탄초대방분교장'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ school }) => {
      const { matched, zones } = index.zonesForSchool(school);
      if (!matched.length) return fail(`'${school}'이(가) 들어간 통학구역을 찾지 못했습니다. 학교명을 확인하세요(예: 정현초).`);
      if (matched.length > 15) return reply({ 설명: `'${school}'에 맞는 학교가 ${matched.length}곳입니다. 더 정확히 써 주세요.`, 후보: matched.slice(0, 50) });

      const 결과 = [];
      for (const s of matched) {
        const own = zones.filter((z) => z.schools.includes(s));
        const byOffice = new Map();
        for (const z of own) {
          if (!byOffice.has(z.p.EDU_NM)) byOffice.set(z.p.EDU_NM, []);
          byOffice.get(z.p.EDU_NM).push(z);
        }
        for (const [office, zs] of byOffice) {
          const single = zs.filter((z) => String(z.p.HAKGUDO_GB) === '0');
          const joint = zs.filter((z) => String(z.p.HAKGUDO_GB) === '1');
          결과.push({
            학교: s,
            교육지원청: office,
            통학구역: single.map((z) => index.describe(z)),
            공동통학구역_포함: joint.length > 0,
            공동통학구역: joint.map((z) => index.describe(z, { 함께_묶인_학교: z.schools.filter((x) => x !== s) })),
            ...(single.length ? {} : { 참고: '이 학교 이름으로 된 단독 통학구역이 데이터에 없습니다(공동통학구역에만 나오거나 다른 시·도 학교일 수 있음).' }),
          });
        }
      }
      return reply({ 검색어: school, 찾은_학교: matched, 결과 });
    },
  );

  server.registerTool(
    'zone_geometry',
    {
      title: '통학구역 경계 (지도용)',
      description:
        '학교명이나 구역ID로 통학구역 경계를 GeoJSON(WGS84, [경도, 위도])으로 준다. 지도를 그릴 때 쓴다. ' +
        '응답의 첫 부분은 설명, 두 번째 부분은 GeoJSON FeatureCollection이다. 학교명을 넣으면 그 학교의 공동통학구역도 함께 준다. ' +
        '어느 위치가 구역 안인지는 이 경계로 어림하지 말고 find_school_zone으로 판정한다.',
      inputSchema: {
        school: z.string().min(1).optional().describe('학교명, 예: 정현초 / 정현초등학교'),
        zone_id: z.string().min(1).optional().describe('구역ID, 예: Z000102294 (list_zones·zone_info에서 확인). 있으면 school보다 먼저 쓴다'),
        education_office: z.string().optional().describe('이름이 같은 학교가 여러 곳일 때 교육지원청으로 좁히기, 예: 화성오산'),
        zone_type: z.enum(['전체', '통학구역', '공동통학구역']).default('전체').describe('구역 구분'),
        max_points: z.number().int().min(100).max(5000).default(600).describe('경계점 수 목표 상한. 넘으면 경계를 더 단순화한다. 자세한 경계가 필요하면 늘린다'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ school, zone_id, education_office, zone_type = '전체', max_points = 600 }) => {
      let zones;
      if (zone_id) {
        zones = index.zones.filter((z) => z.p.HAKGUDO_ID === zone_id.trim().toUpperCase());
        if (!zones.length) return fail(`구역ID '${zone_id}'을(를) 찾지 못했습니다.`);
      } else if (school) {
        const r = index.zonesForSchool(school);
        if (!r.matched.length) return fail(`'${school}'이(가) 들어간 통학구역을 찾지 못했습니다. 학교명을 확인하세요(예: 정현초).`);
        if (r.matched.length > 5) return reply({ 설명: `'${school}'에 맞는 학교가 ${r.matched.length}곳입니다. 더 정확히 써 주세요.`, 후보: r.matched.slice(0, 50) });
        zones = r.zones;
      } else {
        return fail('school(학교명)이나 zone_id(구역ID) 중 하나를 넣어 주세요.');
      }
      if (education_office) {
        const offices = new Set(index.matchOffice(education_office));
        if (!offices.size) return fail(`'${education_office}'에 맞는 교육지원청이 없습니다. 가능한 값: ${index.offices.join(', ')}`);
        zones = zones.filter((z) => offices.has(z.p.EDU_NM));
      }
      if (zone_type !== '전체') zones = zones.filter((z) => String(z.p.HAKGUDO_GB) === GB[zone_type]);
      if (!zones.length) return fail('조건에 맞는 구역이 없습니다. education_office나 zone_type을 바꿔 보세요.');

      const g = zonesToGeoJSON(zones, { maxPoints: max_points });
      const offices = [...new Set(zones.map((z) => z.p.EDU_NM))];
      const meta = {
        구역: zones.map((z) => index.describe(z)),
        범위: g.bounds,
        경계점수: g.points,
        ...(g.toleranceM
          ? { 추가_단순화: `원래 ${g.originalPoints}점을 약 ${g.toleranceM}m 오차로 줄였습니다. 이웃 구역과 경계가 조금 어긋나 보일 수 있습니다. 더 자세히 보려면 max_points를 늘리세요.` }
          : {}),
        ...(g.points > max_points ? { 참고: 'max_points까지 줄이지 못해 가장 단순한 경계를 줍니다.' } : {}),
        ...(offices.length > 1 ? { 주의: `교육지원청 ${offices.length}곳의 구역이 섞여 있습니다. 이름만 같은 다른 학교일 수 있으니 education_office로 좁히세요.` } : {}),
        경계주의: '원본 경계를 2m 단위로 단순화한 참고용 경계입니다. 지도에도 기준일과 출처(한국교육시설안전원, 공공데이터포털)를 적으세요.',
      };
      return reply(meta, { extra: [JSON.stringify(g.geojson)] });
    },
  );
}
