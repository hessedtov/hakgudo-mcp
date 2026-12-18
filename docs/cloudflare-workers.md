# Cloudflare Workers 배포 기록

- 배포: 2026-12-18, `https://hakgudo-mcp.hessedtov.workers.dev`
- 진입점: `src/worker.mjs` (Streamable HTTP, 무상태, JSON 응답)
- 판정 로직·도구 정의는 로컬 서버와 같은 파일(`zones.mjs`, `tools.mjs`)을 씀

## 수치

| 항목 | 값 |
|---|---|
| 업로드 크기 | 7.0 MB, gzip 1.77 MB (무료 한도 3 MB 안) |
| Worker 시작 시간 | 169 ms (GeoJSON 파싱·색인 포함) |
| 위치 판정 1회 | 약 0.1 ms |

## 경로와 비밀값

| 경로 | 기능 |
|---|---|
| `/` | 안내 문구(기준일·다음 갱신일·주의사항) |
| `/mcp` | 좌표 판정·목록·학교별 정보 (공개) |
| `/mcp/<ADDRESS_TOKEN>` | 위 기능 + 주소 검색. 틀린 토큰은 404 |

비밀값: `KAKAO_REST_KEY`, `ADDRESS_TOKEN` (`wrangler secret put`). 토큰 원문은 저장소 밖 `secrets.local.txt`(gitignore)에만 둠.
로그 수집(`observability`)은 꺼 두어 주소·좌표가 남지 않게 함.

## ⚠️ 확인된 문제: 브이월드가 Cloudflare에서 오는 요청을 받지 않음 (2026-12-18)

같은 키로 PC(국내 IP)에서는 정상인데, Workers에서 부르면 다음과 같이 실패함.

| 요청 | 결과 |
|---|---|
| `https://api.vworld.kr/req/address` | HTTP 520 |
| `http://api.vworld.kr/req/address` | HTTP 502 |

요청이 나간 데이터센터는 LAX(미국)였음. 브이월드가 해외·클라우드 IP를 막는 것으로 보이며, Workers는 나가는 IP나 지역을 국내로 고정할 수 없어 코드로는 해결되지 않음.

결정(2026-12-18): 여러 사람이 같이 쓰므로 Workers의 주소 검색은 **카카오 로컬 API**(`KAKAO_REST_KEY`)로 바꿈. 로컬 서버는 브이월드를 계속 쓸 수 있음.
검토했던 다른 안: Workers는 좌표만(주소 검색은 각자 로컬 설치 — 같이 쓰기에 불편), 국내 중계 서버(별도 서버 필요).
