const ASN_RE = /^AS[1-9][0-9]{0,9}$/;
const IPV4_RE = /(?<![0-9.])(?:\d{1,3}\.){3}\d{1,3}(?![0-9.])/g;
const FORBIDDEN_CHARS_RE = /[\r\n\x00;|&$<>(){}\\`"']/;
const FORBIDDEN_TOKENS = ['--lua-init', '--hostlist', '--ipset', '--pidfile', '--user', '--uid'];
const PAYLOAD_RE = /^--payload=[A-Za-z0-9_,-]+$/;
const OUT_RANGE_RE = /^--out-range=[A-Za-z0-9_,\-+:=<>]+$/;
const IN_RANGE_RE = /^--in-range=[A-Za-z0-9_,\-+:=<>x]+$/;
const DESYNC_RE = /^--lua-desync=[A-Za-z0-9_,.:\-+=#]+$/;

const MAX_BODY_BYTES = 65536;
const MAX_GENOMES = 100;

function jsonResp(obj, status) {
	return new Response(JSON.stringify(obj), {
		status: status || 200,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': 'no-store'
		}
	});
}

function sanitizeProvider(raw) {
	const cleaned = String(raw || '')
		.replace(IPV4_RE, '')
		.replace(/[^A-Za-z0-9_.\-\s(),/]/g, '')
		.replace(/_+/g, '_')
		.replace(/\s+/g, ' ')
		.replace(/^[ _\-/,]+|[ _\-/,]+$/g, '');
	return (cleaned || 'default').slice(0, 120);
}

function isSafeNfqwsArgs(raw) {
	if (typeof raw !== 'string') return false;
	const trimmed = raw.replace(/\s+/g, ' ').trim();
	if (trimmed.length <= 10 || trimmed.length > 1024) return false;
	if (FORBIDDEN_CHARS_RE.test(trimmed)) return false;
	const low = trimmed.toLowerCase();
	for (const forbidden of FORBIDDEN_TOKENS) {
		if (low.includes(forbidden)) return false;
	}
	let hasDesync = false;
	for (const tok of trimmed.split(' ')) {
		if (PAYLOAD_RE.test(tok) || OUT_RANGE_RE.test(tok) || IN_RANGE_RE.test(tok)) continue;
		if (DESYNC_RE.test(tok)) {
			hasDesync = true;
			continue;
		}
		return false;
	}
	return hasDesync;
}

function clampInt(v, lo, hi, fallback) {
	const n = Number(v);
	if (!Number.isFinite(n)) return fallback;
	return Math.max(lo, Math.min(hi, Math.trunc(n)));
}

async function checkRateLimit(request, asn) {
	const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
	const cache = caches.default;
	const keyUrl = new URL(`https://rate.zapret2wizard.local/v1/${encodeURIComponent(ip)}/${encodeURIComponent(asn)}`);
	const hit = await cache.match(keyUrl);
	if (hit) return false;
	await cache.put(
		keyUrl,
		new Response('1', { headers: { 'Cache-Control': 'public, max-age=60' } })
	);
	return true;
}

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (request.method === 'GET' && url.pathname === '/health') {
			return jsonResp({ ok: true, service: 'zapret2wizard-genome-relay' }, 200);
		}
		if (request.method !== 'POST' || (url.pathname !== '/v1/genomes' && url.pathname !== '/')) {
			return jsonResp({ ok: false, error: 'not found' }, 404);
		}

		const contentLen = Number(request.headers.get('Content-Length') || 0);
		if (contentLen > MAX_BODY_BYTES) {
			return jsonResp({ ok: false, error: 'payload too large' }, 413);
		}
		const rawBody = await request.text();
		if (rawBody.length > MAX_BODY_BYTES) {
			return jsonResp({ ok: false, error: 'payload too large' }, 413);
		}

		let data;
		try {
			data = JSON.parse(rawBody);
		} catch (e) {
			return jsonResp({ ok: false, error: 'invalid json' }, 400);
		}

		if (!data || data.schema !== 1) {
			return jsonResp({ ok: false, error: 'invalid schema' }, 400);
		}
		const asn = String(data.asn || '').trim().toUpperCase();
		if (!ASN_RE.test(asn)) {
			return jsonResp({ ok: false, error: 'invalid asn' }, 400);
		}
		if (!Array.isArray(data.genomes) || data.genomes.length === 0 || data.genomes.length > MAX_GENOMES) {
			return jsonResp({ ok: false, error: 'invalid genomes array' }, 400);
		}

		const allowed = await checkRateLimit(request, asn);
		if (!allowed) {
			return jsonResp({ ok: false, error: 'rate limit: повторите через минуту' }, 429);
		}

		const safeGenomes = [];
		for (const g of data.genomes) {
			if (!g || !isSafeNfqwsArgs(g.args)) continue;
			safeGenomes.push({
				args: g.args.replace(/\s+/g, ' ').trim(),
				ok: clampInt(g.ok, 1, 10000, 1),
				fail: clampInt(g.fail, 0, 10000, 0),
				best: clampInt(g.best, 0, 100000000, 0),
				stability: clampInt(g.stability, 0, 100, 0)
			});
		}
		if (safeGenomes.length === 0) {
			return jsonResp({ ok: false, error: 'no valid nfqws2 genomes' }, 422);
		}

		const token = env.GITHUB_TOKEN || '';
		if (!token) {
			return jsonResp({ ok: false, error: 'server misconfigured: missing GITHUB_TOKEN' }, 500);
		}
		const repo = env.GITHUB_REPO || 'prostoy23rus/zapret2wizard';
		const cleanedPayload = {
			schema: 1,
			generator: 'zapret2wizard',
			asn,
			provider: sanitizeProvider(data.provider),
			exported_at: clampInt(data.exported_at, 0, 2147483647, Math.floor(Date.now() / 1000)),
			count: safeGenomes.length,
			genomes: safeGenomes
		};

		const ghResp = await fetch(`https://api.github.com/repos/${repo}/dispatches`, {
			method: 'POST',
			headers: {
				'Authorization': `Bearer ${token}`,
				'Accept': 'application/vnd.github+json',
				'User-Agent': 'zapret2wizard-genome-relay',
				'X-GitHub-Api-Version': '2022-11-28',
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				event_type: 'genome-submit',
				client_payload: { payload: cleanedPayload }
			})
		});

		if (ghResp.status !== 204) {
			const errText = (await ghResp.text()).slice(0, 200);
			return jsonResp({ ok: false, error: `github dispatch failed (${ghResp.status}): ${errText}` }, 502);
		}

		return jsonResp({ ok: true, asn, count: safeGenomes.length, queued: true, repo }, 200);
	}
};
