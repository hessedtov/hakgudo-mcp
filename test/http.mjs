// Workers(HTTP) 동작 확인: node test/http.mjs <기본주소> [비밀토큰]
//   예: node test/http.mjs http://127.0.0.1:8787 abc123
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const [base, token] = process.argv.slice(2);
if (!base) { console.error('사용: node test/http.mjs <기본주소> [비밀토큰]'); process.exit(1); }

async function connect(path) {
  const c = new Client({ name: 'http-test', version: '0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(path, base)));
  return c;
}
const body = (r) => JSON.parse(r.content[0].text);
const tail = (r) => r.content.at(-1).text;

const info = await fetch(base).then((r) => r.text());
assert.match(info, /2027-03-31/);
const addLink = new URL(info.match(/href="(https:\/\/claude\.ai[^"]+)"/)[1].replace(/&amp;/g, '&'));
assert.equal(addLink.searchParams.get('connectorName'), '경기도통학구역');
assert.equal(addLink.searchParams.get('connectorUrl'), new URL('/mcp', base).href);
console.log('✔ 안내 페이지 + 커넥터 추가 링크');

const pub = await connect('/mcp');
const pubTools = (await pub.listTools()).tools;
assert.ok(!('address' in pubTools.find((t) => t.name === 'find_school_zone').inputSchema.properties));
console.log('✔ /mcp: 도구', pubTools.length, '개, 주소 입력 없음');
const r1 = await pub.callTool({ name: 'zone_info', arguments: { school: '정현초' } });
assert.equal(body(r1).결과[0].학교, '정현초');
assert.match(tail(r1), /기준일 2026-09-20/);
assert.match(tail(r1), /2027-03-31/);
console.log('✔ /mcp zone_info + 주의 문구\n' + tail(r1));
await pub.close();

const bad = await fetch(new URL('/mcp/wrong-token', base), { method: 'POST' });
assert.equal(bad.status, 404);
console.log('✔ 틀린 토큰 → 404');

if (token) {
  const priv = await connect(`/mcp/${token}`);
  for (const address of ['경기도 화성시 진안동 870-1', '경기도 화성시 병점중앙로 100-1', '경기도 수원시 영통구 도청로 30', '병점역']) {
    const o = body(await priv.callTool({ name: 'find_school_zone', arguments: { address } }));
    assert.ok(o.위치?.위도, JSON.stringify(o));
    const zones = [...o.통학구역, ...o.공동통학구역].map((z) => z.구역명).join(', ') || `(구역 밖, 가까운 구역: ${(o.가까운구역 ?? []).map((z) => z.구역명).join(', ')})`;
    console.log(`✔ 비밀 주소: ${address} → ${o.위치.좌표출처}: ${o.위치.정제주소} → ${zones}`);
  }
  await priv.close();
}
console.log('\n모두 통과');
