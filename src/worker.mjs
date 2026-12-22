// Cloudflare Workers 진입점 (Streamable HTTP, 무상태)
//   /mcp           좌표 판정·목록·학교 정보 (공개, 주소 검색 없음)
//   /mcp/<토큰>    위 기능 + 주소 검색 (토큰은 비밀값 ADDRESS_TOKEN)
// 비밀값: KAKAO_REST_KEY, ADDRESS_TOKEN  (wrangler secret put …)
// 요청 내용(주소·좌표)은 기록하지 않는다.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import geoText from '../data/gyeonggi_hakgudo.geojson';
import { ZoneIndex, NOTICE, cautions, DATA_INFO } from './zones.mjs';
import { registerTools, SERVER_INFO, SERVER_INSTRUCTIONS } from './tools.mjs';

// 격리 환경(isolate)마다 한 번만 읽는다
const index = new ZoneIndex(JSON.parse(geoText));

function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !b) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const CONNECTOR_NAME = '경기도통학구역';
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function infoPage(url) {
  const mcpUrl = `${url.origin}/mcp`;
  // 이름과 주소가 미리 채워진 Claude 커넥터 추가 링크
  const addLink = `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent(CONNECTOR_NAME)}&connectorUrl=${encodeURIComponent(mcpUrl)}`;
  const body = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>경기도 초등학교 통학구역 MCP 서버</title>
<link rel="icon" href="https://askers.kr/favicon.ico" sizes="32x32">
<link rel="icon" href="https://askers.kr/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="https://askers.kr/apple-touch-icon.png">
<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;line-height:1.7;word-break:keep-all;overflow-wrap:anywhere}</style></head>
<body><h1>경기도 초등학교 통학구역 MCP 서버</h1>
<p><a href="${esc(addLink)}"><strong>Claude에 ${CONNECTOR_NAME} 추가하기</strong></a><br>누르면 이름과 주소가 채워진 추가 창이 열립니다.</p>
<p>직접 추가하려면 커스텀 커넥터(원격 MCP 서버)에 아래처럼 적으세요.</p>
<ul><li>이름: ${CONNECTOR_NAME}</li><li>주소: <code>${esc(mcpUrl)}</code></li></ul>
<p>할 수 있는 것: 좌표로 통학구역 판정, 구역 목록, 학교별 구역 정보, 지도용 구역 경계. 주소 검색은 관리자가 따로 알려 준 주소로만 쓸 수 있습니다.</p>
<p>자료: 공공데이터포털 한국교육시설안전원_초등학교통학구역, 경기도교육청 관할 ${index.zones.length}개 구역<br>기준일 ${DATA_INFO.baseDate}, 다음 갱신 예정 ${DATA_INFO.nextUpdate}</p>
<ul>${[NOTICE, ...cautions()].map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
</body></html>
`;
  return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const parts = url.pathname.replace(/\/+$/, '').split('/').filter(Boolean);

    if (parts.length === 0 && request.method === 'GET') return infoPage(url);
    if (parts[0] !== 'mcp' || parts.length > 2) return new Response('Not found', { status: 404 });

    let withAddress = false;
    if (parts.length === 2) {
      if (!sameToken(parts[1], env.ADDRESS_TOKEN)) return new Response('Not found', { status: 404 });
      withAddress = true;
    }

    const server = new McpServer(SERVER_INFO, { instructions: SERVER_INSTRUCTIONS });
    // 브이월드는 Cloudflare(해외 IP)에서 오는 요청을 받지 않아 Workers에서는 카카오만 쓴다
    registerTools(server, { index, kakaoKey: withAddress ? env.KAKAO_REST_KEY : undefined });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(request);
  },
};
