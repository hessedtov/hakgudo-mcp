#!/usr/bin/env node
// 경기도 초등학교 통학구역 MCP 서버 (stdio, Claude 데스크톱용)
//   환경변수: VWORLD_API_KEY(선택), VWORLD_DOMAIN(선택), HAKGUDO_DATA(선택, GeoJSON 경로)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ZoneIndex, NOTICE } from './zones.mjs';
import { registerTools, SERVER_INFO, SERVER_INSTRUCTIONS } from './tools.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataPath = process.env.HAKGUDO_DATA || path.join(here, '..', 'data', 'gyeonggi_hakgudo.geojson');

let index;
try {
  index = new ZoneIndex(JSON.parse(fs.readFileSync(dataPath, 'utf8')));
} catch (e) {
  console.error(`통학구역 데이터를 읽지 못했습니다: ${dataPath}\n먼저 npm run prepare-data -- <원본.zip> 을 실행하세요.\n${e.message}`);
  process.exit(1);
}

const base = index.metadata.base_date;
if (base && !NOTICE.includes(String(base))) {
  console.error(`경고: 데이터 기준일(${base})과 안내 문구의 기준일이 다릅니다. src/zones.mjs의 NOTICE를 고치세요.`);
}

const vworldKey =process.env.VWORLD_API_KEY?.trim() || undefined;
const server = new McpServer(SERVER_INFO, { instructions: SERVER_INSTRUCTIONS });
registerTools(server, {
  index,
  vworldKey,
  vworldDomain: process.env.VWORLD_DOMAIN?.trim() || undefined,
  kakaoKey: process.env.KAKAO_REST_KEY?.trim() || undefined, // 있으면 카카오를 우선 사용
});

await server.connect(new StdioServerTransport());
console.error(`gyeonggi-hakgudo: 구역 ${index.zones.length}개 로드, 주소 검색 ${vworldKey ? '켜짐' : '꺼짐(VWORLD_API_KEY 없음)'}`);
