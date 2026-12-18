#!/usr/bin/env node
// 통학구역 데이터 준비:
//   공공데이터포털 zip(SHP/DBF/PRJ/CPG, EPSG:5186, EUC-KR)
//   → 경기도교육청 구역만 추출 → 2m 단위 단순화(이웃 구역과 경계를 공유하도록 위상 보존)
//   → WGS84 변환 → GeoJSON
//
// 사용:
//   node scripts/prepare-data.mjs <원본.zip | 압축본.json.gz> [--out data/gyeonggi_hakgudo.geojson]
//        [--tolerance 2] [--encoding euc-kr] [--office 경기도교육청]
//
// .json.gz 입력은 이 폴더에 있던 압축본 형식(EPSG:5186 정수 좌표, 링마다 델타 부호화)을 읽는다.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import AdmZip from 'adm-zip';
import proj4 from 'proj4';
import * as shapefile from 'shapefile';
import { topology } from 'topojson-server';
import { feature as topoFeature } from 'topojson-client';

const EPSG5186 =
  '+proj=tmerc +lat_0=38 +lon_0=127 +k=1 +x_0=200000 +y_0=600000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';
const toWgs84 = proj4(EPSG5186, 'EPSG:4326');

// ---------- 인자 ----------
function parseArgs(argv) {
  const opts = { out: 'data/gyeonggi_hakgudo.geojson', tolerance: 2, encoding: null, office: '경기도교육청' };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') opts.out = argv[++i];
    else if (a === '--tolerance') opts.tolerance = Number(argv[++i]);
    else if (a === '--encoding') opts.encoding = argv[++i];
    else if (a === '--office') opts.office = argv[++i];
    else rest.push(a);
  }
  if (rest.length !== 1) {
    console.error('사용: node scripts/prepare-data.mjs <원본.zip | 압축본.json.gz> [--out 파일] [--tolerance 2]');
    process.exit(1);
  }
  opts.input = rest[0];
  return opts;
}

// ---------- 기하 유틸 (EPSG:5186, 미터) ----------
function signedArea(ring) {
  let s = 0;
  for (let i = 0; i < ring.length - 1; i++) s += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return s / 2;
}

function pointInRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// shapefile 규칙: 시계 방향 링 = 외곽, 반시계 방향 링 = 구멍
function ringsToMultiPolygon(rings) {
  const outers = [], holes = [];
  for (const r of rings) (signedArea(r) < 0 ? outers : holes).push(r);
  const polys = outers.map((o) => [o]);
  for (const h of holes) {
    const owner = polys.find((p) => pointInRing(h[0], p[0]));
    if (owner) owner.push(h);
    else polys.push([h.slice().reverse()]); // 짝 없는 구멍은 외곽으로 취급
  }
  return polys;
}

function sqSegDist(p, a, b) {
  let [x, y] = a, dx = b[0] - x, dy = b[1] - y;
  if (dx || dy) {
    const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) [x, y] = b;
    else if (t > 0) { x += dx * t; y += dy * t; }
  }
  dx = p[0] - x; dy = p[1] - y;
  return dx * dx + dy * dy;
}

// Douglas–Peucker, 양 끝점 유지
function simplifyLine(pts, tol) {
  if (pts.length <= 2) return pts;
  const sq = tol * tol, keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = sqSegDist(pts[i], pts[a], pts[b]);
      if (d > max) { max = d; idx = i; }
    }
    if (max > sq) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// 닫힌 호(시작=끝)는 시작점에서 가장 먼 점에서 나눠 단순화해야 링이 무너지지 않는다
function simplifyArc(arc, tol) {
  const closed = arc.length > 3 && arc[0][0] === arc.at(-1)[0] && arc[0][1] === arc.at(-1)[1];
  if (!closed) return simplifyLine(arc, tol);
  let far = 1, max = -1;
  for (let i = 1; i < arc.length - 1; i++) {
    const d = (arc[i][0] - arc[0][0]) ** 2 + (arc[i][1] - arc[0][1]) ** 2;
    if (d > max) { max = d; far = i; }
  }
  const a = simplifyLine(arc.slice(0, far + 1), tol);
  const b = simplifyLine(arc.slice(far), tol);
  return a.concat(b.slice(1));
}

// ---------- 입력 읽기 ----------
async function readZip(file, opts) {
  const zip = new AdmZip(file);
  const entries = zip.getEntries().filter((e) => !e.isDirectory);
  const pick = (ext) => {
    const found = entries.filter((e) => e.entryName.toLowerCase().endsWith(ext));
    if (found.length > 1) console.warn(`경고: ${ext} 파일이 ${found.length}개 — 첫 번째(${found[0].entryName}) 사용`);
    return found[0];
  };
  const shp = pick('.shp'), dbf = pick('.dbf'), prj = pick('.prj'), cpg = pick('.cpg');
  if (!shp || !dbf) throw new Error('zip 안에 .shp/.dbf가 없습니다.');

  if (prj) {
    const wkt = prj.getData().toString('latin1');
    const ok = /\b127(\.0+)?\b/.test(wkt) && /\b600000(\.0+)?\b/.test(wkt);
    if (!ok) console.warn('경고: PRJ가 EPSG:5186(중부원점 127°, N 600000)과 달라 보입니다. 좌표가 어긋나면 PRJ를 확인하세요.\n' + wkt.slice(0, 300));
  }
  let encoding = opts.encoding;
  if (!encoding && cpg) encoding = cpg.getData().toString('latin1').trim().toLowerCase();
  if (!encoding || ['cp949', '949', 'ks_c_5601-1987', 'uhc'].includes(encoding)) encoding = 'euc-kr';
  console.log(`DBF 인코딩: ${encoding}`);

  const buf = (e) => { const b = e.getData(); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
  const src = await shapefile.open(buf(shp), buf(dbf), { encoding });

  const out = [];
  let total = 0, missingOfficeField = false;
  for (let r = await src.read(); !r.done; r = await src.read()) {
    total++;
    const { properties: p, geometry: g } = r.value;
    if (!g) continue;
    if (!('EDU_UP_NM' in p)) missingOfficeField = true;
    const isTarget = 'EDU_UP_NM' in p ? String(p.EDU_UP_NM).trim() === opts.office : String(p.SD_CD).trim() === '41';
    if (!isTarget) continue;
    // shapefile 라이브러리가 이미 외곽/구멍을 GeoJSON으로 묶어 준다
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    out.push({ props: pickProps(p), polys });
  }
  if (missingOfficeField) console.warn('경고: EDU_UP_NM 필드가 없어 SD_CD=41(경기)로 걸렀습니다.');
  console.log(`전체 ${total}개 중 ${opts.office} ${out.length}개`);
  return out;
}

function readCompactGz(file) {
  const arr = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
  const list = Array.isArray(arr) ? arr : Object.values(arr);
  console.log(`압축본에서 ${list.length}개 구역`);
  return list.map((f) => {
    const rings = f.r.map((r) => {
      let x = r[0], y = r[1];
      const pts = [[x, y]];
      for (let i = 2; i < r.length; i += 2) { x += r[i]; y += r[i + 1]; pts.push([x, y]); }
      return pts;
    });
    return {
      props: pickProps({
        HAKGUDO_ID: f.id, HAKGUDO_NM: f.nm, HAKGUDO_GB: f.gb, SD_CD: f.sd, SGG_CD: f.sgg,
        EDU_CD: f.ecd, EDU_NM: f.edu, CRE_DT: f.cre, UPD_DT: f.upd, BASE_DT: f.base,
      }),
      polys: ringsToMultiPolygon(rings),
    };
  });
}

const FIELDS = ['HAKGUDO_ID', 'HAKGUDO_NM', 'HAKGUDO_GB', 'SD_CD', 'SGG_CD', 'EDU_CD', 'EDU_NM', 'CRE_DT', 'UPD_DT', 'BASE_DT'];
function pickProps(p) {
  const o = {};
  for (const k of FIELDS) {
    let v = p[k];
    if (v instanceof Date) v = v.toISOString().slice(0, 10);
    if (typeof v === 'string') v = v.trim();
    if (typeof v === 'string' && /^\d{8}$/.test(v)) v = `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}`;
    o[k] = v === undefined || v === '' ? null : String(v);
  }
  return o;
}

// ---------- 메인 ----------
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const items = opts.input.toLowerCase().endsWith('.zip') ? await readZip(opts.input, opts) : readCompactGz(opts.input);
  if (!items.length) throw new Error('추출된 구역이 없습니다. --office 값이나 원본을 확인하세요.');

  // 소수점 0.1m로 맞춰 이웃 구역의 같은 꼭짓점이 정확히 일치하게 한다
  const r1 = (v) => Math.round(v * 10) / 10;
  const fc = {
    type: 'FeatureCollection',
    features: items.map((it, i) => ({
      type: 'Feature', id: i, properties: it.props,
      geometry: { type: 'MultiPolygon', coordinates: it.polys.map((p) => p.map((r) => r.map(([x, y]) => [r1(x), r1(y)]))) },
    })),
  };

  // 위상 구조로 바꿔 공유 경계(호)를 한 번만 단순화 → 이웃 구역 사이에 틈·겹침이 생기지 않는다
  const before = fc.features.reduce((n, f) => n + f.geometry.coordinates.flat(2).length, 0);
  const topo = topology({ z: fc });
  topo.arcs = topo.arcs.map((a) => simplifyArc(a, opts.tolerance));
  const simplified = topoFeature(topo, topo.objects.z);

  let after = 0, droppedRings = 0;
  const r6 = (v) => Math.round(v * 1e6) / 1e6;
  const features = [];
  for (const f of simplified.features) {
    const g = f.geometry;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    const outPolys = [];
    for (const poly of polys) {
      const rings = poly.filter((r) => r.length >= 4 && Math.abs(signedArea(r)) >= 1);
      droppedRings += poly.length - rings.length;
      if (!rings.length || rings[0] !== poly[0]) continue; // 외곽이 무너지면 그 조각을 버린다
      outPolys.push(
        rings.map((r, k) => {
          let w = r.map((c) => { const [lon, lat] = toWgs84.forward(c); return [r6(lon), r6(lat)]; });
          // RFC 7946: 외곽 반시계, 구멍 시계
          if ((signedArea(w) > 0) !== (k === 0)) w = w.reverse();
          after += w.length;
          return w;
        }),
      );
    }
    if (!outPolys.length) { console.warn(`경고: ${f.properties.HAKGUDO_NM} 형상이 단순화 후 사라져 제외`); continue; }
    features.push({ type: 'Feature', properties: f.properties, geometry: { type: 'MultiPolygon', coordinates: outPolys } });
  }

  const baseDates = [...new Set(features.map((f) => f.properties.BASE_DT).filter(Boolean))];
  const out = {
    type: 'FeatureCollection',
    metadata: {
      source: '공공데이터포털 한국교육시설안전원_초등학교통학구역 (https://www.data.go.kr/data/15159265/fileData.do)',
      office: opts.office,
      base_date: baseDates.length === 1 ? baseDates[0] : baseDates,
      source_crs: 'EPSG:5186', crs: 'EPSG:4326 (WGS84, RFC 7946)',
      simplify_tolerance_m: opts.tolerance,
      count: features.length,
      generated_at: new Date().toISOString(),
    },
    features,
  };
  fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
  fs.writeFileSync(opts.out, JSON.stringify(out));
  const counts = features.reduce((o, f) => ((o[f.properties.HAKGUDO_GB] = (o[f.properties.HAKGUDO_GB] || 0) + 1), o), {});
  console.log(`꼭짓점 ${before} → ${after} (허용오차 ${opts.tolerance}m), 버린 작은 링 ${droppedRings}개`);
  console.log(`구역 ${features.length}개 (통학구역 ${counts['0'] || 0}, 공동통학구역 ${counts['1'] || 0}), 기준일 ${baseDates.join(', ')}`);
  console.log(`저장: ${opts.out} (${(fs.statSync(opts.out).size / 1e6).toFixed(1)} MB)`);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
