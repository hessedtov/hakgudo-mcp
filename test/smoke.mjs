// 동작 확인: node test/smoke.mjs
// 1) 실제 stdio 서버를 띄워 네 도구를 부른다(키 없음 → 좌표만)
// 2) 메모리 안에서 가짜 브이월드 응답으로 주소 경로를 확인한다
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ZoneIndex, NOTICE, zonesToGeoJSON } from '../src/zones.mjs';
import { registerTools } from '../src/tools.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const geo = JSON.parse(fs.readFileSync(path.join(root, 'data', 'gyeonggi_hakgudo.geojson'), 'utf8'));
const index = new ZoneIndex(geo);

// 공동통학구역 안쪽 점 하나를 찾는다(경계에서 50m 이상 떨어진 점)
function interiorPoint(zone) {
  const [a, b, c, d] = zone.bbox;
  for (let i = 0; i < 20000; i++) {
    const lon = a + Math.random() * (c - a), lat = b + Math.random() * (d - b);
    const r = index.findAt(lon, lat);
    if (r.zones.some((z) => z.구역ID === zone.p.HAKGUDO_ID) && !r.boundaryRisk) return { lon, lat };
  }
  throw new Error('안쪽 점을 찾지 못함');
}
const joint = index.zones.find((z) => z.p.HAKGUDO_NM === '병점초새봄초공동통학구역');
const pt = interiorPoint(joint);

const text = (res) => res.content.map((c) => c.text).join('\n');
const json = (res) => JSON.parse(res.content[0].text);
function check(name, res, fn) {
  assert.ok(text(res).includes(NOTICE), `${name}: 안내 문구 없음`);
  fn(json(res), res);
  console.log(`✔ ${name}`);
}

// ---------- 1) stdio ----------
const env = { ...process.env };
delete env.VWORLD_API_KEY;
delete env.KAKAO_REST_KEY;
const client = new Client({ name: 'smoke', version: '0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'src', 'server.mjs')], env }));

const { tools } = await client.listTools();
assert.deepEqual(tools.map((t) => t.name).sort(), ['find_school_zone', 'list_zones', 'zone_geometry', 'zone_info']);
assert.ok(!('address' in tools.find((t) => t.name === 'find_school_zone').inputSchema.properties), '키가 없으면 address 입력이 없어야 함');
console.log('✔ 도구 4개, 키 없을 때 address 입력 숨김');

check('find_school_zone 좌표 → 통학구역+공동통학구역', await client.callTool({ name: 'find_school_zone', arguments: { latitude: pt.lat, longitude: pt.lon } }), (o) => {
  assert.ok(o.공동통학구역.some((z) => z.구역명 === '병점초새봄초공동통학구역'));
  assert.deepEqual(o.공동통학구역[0].학교, ['병점초', '새봄초']);
  console.log(`   (${pt.lat.toFixed(5)}, ${pt.lon.toFixed(5)}) → ${o.판정}: ${o.공동통학구역.map((z) => z.구역명).join(', ')}`);
});
const single = index.zones.find((z) => z.p.HAKGUDO_NM === '정현초통학구역');
const pt2 = interiorPoint(single);
check('find_school_zone 좌표 → 단독 통학구역', await client.callTool({ name: 'find_school_zone', arguments: { latitude: pt2.lat, longitude: pt2.lon } }), (o) => {
  assert.deepEqual(o.통학구역.map((z) => z.구역명), ['정현초통학구역']);
  assert.equal(o.공동통학구역.length, 0);
});
check('find_school_zone 주소만(키 없음) → 오류', await client.callTool({ name: 'find_school_zone', arguments: { address: '경기도 화성시 병점동' } }), (o, r) => {
  assert.ok(r.isError); assert.ok(o.오류);
});
check('find_school_zone 경기도 밖', await client.callTool({ name: 'find_school_zone', arguments: { latitude: 35.1796, longitude: 129.0756 } }), (o) => {
  assert.equal(o.판정, '경기도 범위 밖');
});
check('list_zones 인자 없음 → 교육지원청 25곳', await client.callTool({ name: 'list_zones', arguments: {} }), (o) => {
  assert.equal(o.교육지원청별.length, 25); assert.equal(o.전체_구역수, 1752);
});
check('list_zones 화성오산 공동통학구역', await client.callTool({ name: 'list_zones', arguments: { education_office: '화성오산', zone_type: '공동통학구역' } }), (o) => {
  assert.ok(o.개수 > 0); assert.ok(o.구역.every((z) => z.구분 === '공동통학구역' && z.교육지원청 === '경기도화성오산교육지원청'));
});
check('list_zones 학교명', await client.callTool({ name: 'list_zones', arguments: { school: '병점초등학교' } }), (o) => {
  assert.ok(o.구역.some((z) => z.구역명 === '병점초새봄초공동통학구역'));
});
check('zone_info 정현초등학교', await client.callTool({ name: 'zone_info', arguments: { school: '정현초등학교' } }), (o) => {
  const r = o.결과[0];
  assert.equal(r.학교, '정현초'); assert.ok(r.통학구역[0].구역ID); assert.ok(r.통학구역[0].갱신일);
});
check('zone_info 상원초(두 교육지원청)', await client.callTool({ name: 'zone_info', arguments: { school: '상원초' } }), (o) => {
  assert.equal(new Set(o.결과.map((r) => r.교육지원청)).size, 2);
  assert.ok(o.결과.some((r) => r.공동통학구역_포함));
});
check('zone_info 조건 붙은 공동구역', await client.callTool({ name: 'zone_info', arguments: { school: '화성청계초' } }), (o) => {
  assert.ok(o.결과[0].공동통학구역.some((z) => z.적용조건?.includes('2025학년도')));
});
check('zone_info 없는 학교', await client.callTool({ name: 'zone_info', arguments: { school: '없는이름초' } }), (o, r) => {
  assert.ok(r.isError);
});
const geoOf = (res) => JSON.parse(res.content[1].text);
check('zone_geometry 원래 경계 그대로', await client.callTool({ name: 'zone_geometry', arguments: { zone_id: single.p.HAKGUDO_ID, max_points: 5000 } }), (o, r) => {
  const fc = geoOf(r);
  assert.equal(fc.type, 'FeatureCollection');
  assert.deepEqual(fc.features[0].geometry.coordinates, single.polys);
  assert.ok(!o.추가_단순화);
});
check('zone_geometry 학교명 → 공동통학구역 포함', await client.callTool({ name: 'zone_geometry', arguments: { school: '병점초등학교' } }), (o, r) => {
  assert.ok(geoOf(r).features.some((f) => f.properties.구역명 === '병점초새봄초공동통학구역'));
});
check('zone_geometry 교육지원청·구분으로 좁히기', await client.callTool({ name: 'zone_geometry', arguments: { school: '병점초', education_office: '화성오산', zone_type: '공동통학구역' } }), (o, r) => {
  assert.ok(geoOf(r).features.every((f) => f.properties.구분 === '공동통학구역'));
});
check('zone_geometry 같은 이름 학교 → 주의', await client.callTool({ name: 'zone_geometry', arguments: { school: '상원초' } }), (o) => {
  assert.match(o.주의, /교육지원청 2곳/);
});
check('zone_geometry 인자 없음 → 오류', await client.callTool({ name: 'zone_geometry', arguments: {} }), (o, r) => assert.ok(r.isError));
check('zone_geometry 없는 구역ID → 오류', await client.callTool({ name: 'zone_geometry', arguments: { zone_id: 'Z0' } }), (o, r) => assert.ok(r.isError));
await client.close();

// 모든 구역: 줄인 경계도 닫힌 고리이고, 면적이 거의 같아야 한다
const ringArea = (r) => r.slice(1).reduce((s, [x, y], i) => s + r[i][0] * y - x * r[i][1], 0) / 2;
const areaOf = (polys) => Math.abs(polys.flat().reduce((s, r) => s + ringArea(r), 0));
let worst = 0, over = 0;
for (const z of index.zones) {
  const g = zonesToGeoJSON([z], { maxPoints: 600 });
  const polys = g.geojson.features[0].geometry.coordinates;
  if (g.points > 600) over++;
  for (const r of polys.flat()) { assert.ok(r.length >= 4); assert.deepEqual(r[0], r.at(-1)); }
  worst = Math.max(worst, Math.abs(areaOf(polys) / areaOf(z.polys) - 1));
}
assert.equal(over, 0);
assert.ok(worst < 0.01, `면적 차이 ${worst}`);
console.log(`✔ 경계 단순화: 전체 구역 600점 이하, 면적 차이 최대 ${(worst * 100).toFixed(2)}%`);

// ---------- 2) 주소 경로(가짜 브이월드) ----------
const calls = [];
const fakeFetch = async (url) => {
  const u = new URL(url);
  calls.push(u.searchParams.get('type'));
  const body = u.searchParams.get('type') === 'road'
    ? { response: { status: 'NOT_FOUND' } }
    : { response: { status: 'OK', refined: { text: '경기도 화성시 병점동 1', structure: { level1: '경기도' } }, result: { point: { x: String(pt.lon), y: String(pt.lat) } } } };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
};
const mem = new McpServer({ name: 't', version: '0' });
registerTools(mem, { index, vworldKey: 'test-key', fetchImpl: fakeFetch });
const [ct, st] = InMemoryTransport.createLinkedPair();
await mem.connect(st);
const c2 = new Client({ name: 'smoke2', version: '0' });
await c2.connect(ct);
check('find_school_zone 주소 → 도로명 실패 후 지번', await c2.callTool({ name: 'find_school_zone', arguments: { address: '경기도 화성시 병점중앙로 1' } }), (o) => {
  assert.deepEqual(calls, ['road', 'parcel']);
  assert.match(o.위치.좌표출처, /지번/);
  assert.ok(o.공동통학구역.some((z) => z.구역명 === '병점초새봄초공동통학구역'));
});
await c2.close();

// ---------- 3) 주소 경로(가짜 카카오) ----------
let auth = null;
const fakeKakao = async (url, init) => {
  auth = init?.headers?.Authorization;
  const q = new URL(url).searchParams.get('query');
  const docs = q.includes('없는')
    ? []
    : [{ address_name: '경기 화성시 병점구 진안동 870-1', address_type: 'REGION_ADDR', x: String(pt.lon), y: String(pt.lat),
        address: { address_name: '경기 화성시 병점구 진안동 870-1', region_1depth_name: '경기' }, road_address: null }];
  return new Response(JSON.stringify({ documents: docs, meta: { total_count: docs.length } }), { status: 200 });
};
const mem3 = new McpServer({ name: 't3', version: '0' });
registerTools(mem3, { index, kakaoKey: 'kakao-test', fetchImpl: fakeKakao });
const [ct3, st3] = InMemoryTransport.createLinkedPair();
await mem3.connect(st3);
const c3 = new Client({ name: 'smoke3', version: '0' });
await c3.connect(ct3);
check('find_school_zone 주소 → 카카오', await c3.callTool({ name: 'find_school_zone', arguments: { address: '경기도 화성시 진안동 870' } }), (o) => {
  assert.equal(auth, 'KakaoAK kakao-test');
  assert.match(o.위치.좌표출처, /카카오 지번/);
  assert.ok(o.공동통학구역.some((z) => z.구역명 === '병점초새봄초공동통학구역'));
});
check('카카오 결과 없음 → 오류', await c3.callTool({ name: 'find_school_zone', arguments: { address: '없는 주소 1' } }), (o, r) => {
  assert.ok(r.isError); assert.match(o.오류, /찾지 못했습니다/);
});
await c3.close();
console.log('\n모두 통과');
