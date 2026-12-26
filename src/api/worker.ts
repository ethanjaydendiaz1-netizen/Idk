import { z } from 'zod';
import { adminConfigured, checkOrigin, isAdmin, login, requireAdmin, sessionCookie } from './auth.ts';
import { ApiError, json, readBody, SECURITY_HEADERS, type Env } from './http.ts';
import * as co from './coordinator.ts';
import * as reg from './registry.ts';
import * as ds from './datasets.ts';
import * as lib from './library.ts';
import * as bt from './breakthroughs.ts';
import * as pr from './proposals.ts';
import * as rw from './rewards.ts';
import * as fp from './fairplay.ts';
import * as pl from './play.ts';
import * as pay from './pay.ts';
// Replaced at build time with the bundled interface, so deployment is a single file.
import { APP_CSS, APP_HTML, APP_JS } from 'virtual:assets';
import { UPLOAD } from 'virtual:upload';
import type { ExecutionContext } from '@cloudflare/workers-types';
import { connectPage, prepare, siteFile } from './upload.ts';

const SCHEMA_VERSION = 17;
const ID = '([a-z]+_[a-f0-9]+)';
type Handler = (req: Request, env: Env, url: URL, id: string) => Promise<Response>;
const routes: [method: string, path: RegExp, admin: boolean, handler: Handler][] = [
  ['GET', /^\/health$/, false, (_r, env) => health(env)],
  ['GET', /^\/play\/games$/, false, (_r, env) => pl.lobby(env)],
  ['POST', /^\/play\/games$/, false, (r, env) => pl.createGame(r, env)],
  ['POST', /^\/play\/quick$/, false, (r, env) => pl.quickMatch(r, env)],
  ['GET', /^\/play\/ratings$/, false, (r, env, u) => pl.ratings(r, env, u)],
  ['POST', /^\/play\/history$/, false, (r, env) => pl.history(r, env)],
  ['POST', /^\/play\/accuracy$/, false, (r, env) => fp.accuracy(r, env)],
  ['POST', /^\/play\/openings$/, false, (r, env) => pl.openings(r, env)],
  // Fair play: the administrator's review queue, and the owner's analysis run (signed in with the administrator secret).
  ['GET', /^\/admin\/fairplay$/, true, (r, env, u) => fp.queue(r, env, u)],
  ['GET', /^\/admin\/fairplay\/pending$/, true, (r, env, u) => fp.pending(r, env, u)],
  ['POST', /^\/admin\/fairplay\/reports$/, true, (r, env) => fp.submitReports(r, env)],
  ['GET', new RegExp(`^/admin/fairplay/accounts/${ID}$`), true, (r, env, _u, id) => fp.detail(r, env, id)],
  ['GET', new RegExp(`^/admin/fairplay/games/${ID}$`), true, (r, env, _u, id) => fp.gameDetail(r, env, id)],
  ['POST', new RegExp(`^/admin/fairplay/accounts/${ID}/decision$`), true, (r, env, _u, id) => fp.decide(r, env, id)],
  ['GET', new RegExp(`^/play/games/${ID}$`), false, (r, env, _u, id) => pl.getGame(r, env, id)],
  ['POST', new RegExp(`^/play/games/${ID}/join$`), false, (r, env, _u, id) => pl.joinGame(r, env, id)],
  ['POST', new RegExp(`^/play/games/${ID}/move$`), false, (r, env, _u, id) => pl.move(r, env, id)],
  ['POST', new RegExp(`^/play/games/${ID}/resign$`), false, (r, env, _u, id) => pl.resign(r, env, id)],
  ['POST', new RegExp(`^/play/games/${ID}/draw$`), false, (r, env, _u, id) => pl.draw(r, env, id)],
  ['POST', new RegExp(`^/play/games/${ID}/report$`), false, (r, env, _u, id) => pl.report(r, env, id)],
  ['GET', /^\/overview$/, false, (_r, env) => reg.overview(env)],
  ['GET', /^\/engines$/, false, (_r, env, url) => reg.listEngines(env, url)],
  ['POST', /^\/engines$/, true, (r, env) => reg.createEngine(r, env)],
  ['GET', new RegExp(`^/engines/${ID}$`), false, (_r, env, _u, id) => reg.getEngine(env, id)],
  ['GET', new RegExp(`^/engines/${ID}/versions$`), false, (_r, env, _u, id) => reg.getVersions(env, id)],
  ['GET', new RegExp(`^/engines/${ID}/matches$`), false, (_r, env, _u, id) => reg.engineMatches(env, id)],
  ['POST', new RegExp(`^/engines/${ID}/versions$`), true, (r, env, _u, id) => reg.createVersion(r, env, id)],
  ['GET', /^\/builds$/, false, (_r, env) => reg.listBuilds(env)],
  ['GET', /^\/release\/engines$/, false, async () => reg.releasePackages()],
  ['POST', new RegExp(`^/builds/${ID}/approve$`), true, (r, env, _u, id) => reg.approveBuild(r, env, id)],
  ['POST', new RegExp(`^/builds/${ID}/revoke$`), true, (_r, env, _u, id) => reg.revokeBuild(env, id)],
  ['GET', /^\/experiments$/, false, (_r, env, url) => reg.listExperiments(env, url)],
  ['POST', /^\/experiments$/, true, (r, env) => reg.createExperiment(r, env)],
  ['GET', new RegExp(`^/experiments/${ID}$`), false, (_r, env, _u, id) => reg.getExperiment(env, id)],
  ['POST', new RegExp(`^/experiments/${ID}/start$`), true, (_r, env, _u, id) => co.startExperiment(env, id)],
  ['POST', new RegExp(`^/experiments/${ID}/cancel$`), true, (_r, env, _u, id) => co.cancelExperiment(env, id)],
  ['GET', new RegExp(`^/experiments/${ID}/results$`), false, (r, env, url, id) => co.experimentResults(r, env, url, id)],
  ['GET', new RegExp(`^/experiments/${ID}/games$`), false, (_r, env, _u, id) => co.experimentGames(env, id)],
  ['GET', new RegExp(`^/experiments/${ID}/disagreements$`), false, (_r, env, _u, id) => co.experimentDisagreements(env, id)],
  ['POST', new RegExp(`^/experiments/${ID}/dataset$`), true, (r, env, _u, id) => ds.datasetFromExperiment(r, env, id)],
  ['GET', /^\/datasets$/, false, (_r, env) => ds.listDatasets(env)],
  ['POST', /^\/datasets$/, true, (r, env) => ds.createDataset(r, env)],
  ['GET', new RegExp(`^/datasets/${ID}$`), false, (_r, env, url, id) => ds.getDataset(env, url, id)],
  ['POST', new RegExp(`^/datasets/${ID}/positions$`), true, (r, env, _u, id) => ds.importPositions(r, env, id)],
  ['POST', new RegExp(`^/datasets/${ID}/freeze$`), true, (_r, env, _u, id) => ds.freezeDataset(env, id)],
  ['GET', new RegExp(`^/datasets/${ID}/export$`), false, (r, env, url, id) => ds.exportDataset(r, env, url, id)],
  ['GET', /^\/resources$/, false, (_r, env, url) => lib.listResources(env, url)],
  ['POST', /^\/resources$/, true, (r, env) => lib.createResource(r, env)],
  ['GET', new RegExp(`^/resources/${ID}$`), false, (_r, env, _u, id) => lib.getResource(env, id)],
  ['POST', new RegExp(`^/resources/${ID}/versions$`), true, (r, env, _u, id) => lib.createVersion(r, env, id)],
  ['POST', new RegExp(`^/resources/${ID}/versions/([a-z]+_[a-f0-9]+)/withdraw$`), true, (_r, env, u) => lib.withdrawVersion(env, u.pathname.split('/')[3]!, u.pathname.split('/')[5]!)],
  ['GET', new RegExp(`^/resources/${ID}/versions/([a-z]+_[a-f0-9]+)/download$`), false, (r, env, u) => lib.download(r, env, u.pathname.split('/')[3]!, u.pathname.split('/')[5]!)],
  ['GET', /^\/breakthroughs$/, false, (_r, env) => bt.listBreakthroughs(env)],
  ['GET', /^\/contributors$/, false, (_r, env) => bt.leaderboard(env)],
  ['GET', /^\/mainline$/, false, (_r, env) => pr.listMainline(env)],
  ['POST', /^\/mainline$/, true, (r, env) => pr.setMainline(r, env)],
  ['GET', /^\/proposals$/, false, (_r, env) => pr.listProposals(env)],
  // Public writes: they check Origin and an address rate limit themselves, and store text only.
  ['POST', /^\/proposals$/, false, (r, env) => pr.submitProposal(r, env, co.startExperiment)],
  ['POST', new RegExp(`^/proposals/${ID}/upstream$`), false, (r, env, _u, id) => pr.linkUpstream(r, env, id)],
  // Reviewer routes: a reviewer's bearer token, or the administrator's session, checked inside.
  ['POST', new RegExp(`^/proposals/${ID}/approve$`), false, (r, env, _u, id) => pr.approveProposal(r, env, id, co.startExperiment)],
  ['POST', new RegExp(`^/proposals/${ID}/reject$`), false, (r, env, _u, id) => pr.rejectProposal(r, env, id)],
  ['POST', new RegExp(`^/proposals/${ID}/accept$`), false, (r, env, _u, id) => pr.acceptProposal(r, env, id)],
  ['GET', /^\/trusted-owners$/, false, (_r, env) => pr.listTrusted(env)],
  ['POST', /^\/trusted-owners\/revoke$/, false, (r, env) => pr.revokeOwner(r, env)],
  ['POST', /^\/reviewers\/me$/, false, (r, env) => pr.reviewerMe(r, env)],
  ['GET', /^\/reviewers$/, true, (_r, env) => pr.listReviewers(env)],
  ['POST', /^\/reviewers$/, true, (r, env) => pr.createReviewer(r, env)],
  ['POST', new RegExp(`^/reviewers/${ID}/revoke$`), true, (_r, env, _u, id) => pr.revokeReviewer(env, id)],
  // Rewards: the reward key is a bearer token, checked inside.
  ['GET', /^\/rewards\/catalog$/, false, async () => rw.catalog()],
  ['POST', /^\/rewards\/me$/, false, (r, env) => rw.me(r, env)],
  ['POST', /^\/rewards\/buy$/, false, (r, env) => rw.buy(r, env)],
  ['POST', /^\/rewards\/equip$/, false, (r, env) => rw.equip(r, env)],
  // Buying perks with money (off unless the owner sets the Stripe secrets). The webhook is called by Stripe and checks its signature.
  ['GET', /^\/pay\/config$/, false, async (_r, env) => pay.config(env)],
  ['POST', /^\/pay\/checkout$/, false, (r, env) => pay.checkout(r, env)],
  ['POST', /^\/pay\/mine$/, false, (r, env) => pay.mine(r, env)],
  ['POST', /^\/pay\/webhook$/, false, (r, env) => pay.webhook(r, env)],
  ['GET', new RegExp(`^/jobs/${ID}(?:/status)?$`), false, (_r, env, _u, id) => co.getJob(env, id)],
  ['POST', new RegExp(`^/jobs/${ID}/cancel$`), true, (_r, env, _u, id) => co.cancelJob(env, id)],
  // Worker routes authenticate with bearer tokens inside the handlers (no cookies, so no CSRF surface).
  ['POST', /^\/workers\/register$/, false, (r, env) => co.registerWorker(r, env)],
  ['POST', /^\/workers\/renew$/, false, (r, env) => co.renewWorker(r, env)],
  ['POST', /^\/workers\/heartbeat$/, false, (r, env) => co.heartbeat(r, env)],
  ['POST', /^\/workers\/claim$/, false, (r, env) => co.claim(r, env)],
  ['POST', /^\/workers\/credit$/, false, (r, env) => co.myCredit(r, env)],
  ['POST', new RegExp(`^/workers/${ID}/progress$`), false, (r, env, _u, id) => co.progress(r, env, id)],
  ['POST', new RegExp(`^/workers/${ID}/submit$`), false, (r, env, _u, id) => co.submit(r, env, id)],
  ['POST', new RegExp(`^/workers/${ID}/release$`), false, (r, env, _u, id) => co.release(r, env, id)],
  ['GET', /^\/admin\/session$/, false, async (r, env) => json({ configured: adminConfigured(env), admin: await isAdmin(r, env) })],
  ['POST', /^\/admin\/session$/, false, async (r, env) => {
    checkOrigin(r);
    const { secret } = await readBody(r, z.strictObject({ secret: z.string().min(1).max(500) }));
    return json({ admin: true }, 200, { 'set-cookie': await login(r, env, secret) });
  }],
  ['DELETE', /^\/admin\/session$/, false, async r => { checkOrigin(r); return json({ admin: false }, 200, { 'set-cookie': sessionCookie(r, '', 0) }); }],
];

async function health(env: Env): Promise<Response> {
  let schema: number | null = null;
  try { schema = (await env.DB.prepare('SELECT version FROM schema_meta').first<{ version: number }>())?.version ?? null; }
  catch (e) { console.error(JSON.stringify({ event: 'storage.error', where: 'health', error: String(e) })); }
  const ok = schema === SCHEMA_VERSION;
  return json({ status: ok ? 'ok' : 'degraded', db: schema === null ? 'unavailable or not migrated' : 'ok', schemaVersion: schema, release: env.RELEASE ?? UPLOAD?.release ?? 'unknown',
    source: webAddress(env.SOURCE_URL), contact: webAddress(env.CONTACT) ?? (/^[^\s@:/?#]+@[^\s@:/?#]+\.[a-z]{2,}$/i.test(env.CONTACT ?? '') ? env.CONTACT : null) }, ok ? 200 : 503);
}
/** An owner's setting shown to visitors as a link: only a real https address is. */
function webAddress(text: string | undefined): string | null {
  try { const u = new URL(text ?? ''); return u.protocol === 'https:' ? u.href : null; } catch { return null; }
}

const asset = (body: string, type: string) => new Response(body, { headers: { ...SECURITY_HEADERS, 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-cache' } });

/** The minute's work: overdue jobs, tests without a decision, and games nobody plays on. */
async function minute(env: Env): Promise<void> {
  const failed = (event: string) => (e: unknown) => console.error(JSON.stringify({ event, error: String(e) }));
  await co.scheduled(env).catch(failed('jobs.sweep_failed'));
  await pr.sweep(env).catch(failed('proposals.sweep_failed'));
  await pl.sweep(env).catch(failed('play.sweep_failed'));
}

export default {
  scheduled: (_event: unknown, env: Env) => minute(env),
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const requestId = crypto.randomUUID();
    if (!url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: SECURITY_HEADERS });
      if (url.pathname === '/app.js') return asset(APP_JS, 'text/javascript');
      if (url.pathname === '/app.css') return asset(APP_CSS, 'text/css');
      if (url.pathname === '/') return connectPage(env) ?? asset(APP_HTML.replaceAll('__ORIGIN__', url.origin), 'text/html');
      return await siteFile(req, env, url) ?? new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
    }
    try {
      await prepare(env, ctx, minute);
      const path = url.pathname.slice(4);
      const matches = routes.filter(r => r[1].test(path));
      if (!matches.length) throw new ApiError(404, 'not_found', 'No such endpoint.');
      const route = matches.find(r => r[0] === req.method);
      if (!route) throw new ApiError(405, 'method_not_allowed', 'That method is not supported here.', { allow: matches.map(r => r[0]).join(', ') });
      // Reads need the administrator's cookie (SameSite=Strict, so no other site sends it); browsers send no Origin on a
      // same-origin GET, so the Origin check guards only requests that change something.
      if (route[2] && req.method === 'GET') { if (!(await isAdmin(req, env))) throw new ApiError(401, 'unauthorized', 'Sign in as administrator to do this.'); }
      else if (route[2]) await requireAdmin(req, env);
      return await route[3](req, env, url, path.match(route[1])![1] ?? '');
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.status >= 500) console.error(JSON.stringify({ event: 'api.error', requestId, code: e.code }));
        return json({ error: { code: e.code, message: e.message, requestId } }, e.status, e.headers);
      }
      const storage = String(e).includes('D1_');
      console.error(JSON.stringify({ event: storage ? 'storage.error' : 'api.error', requestId, method: req.method, path: url.pathname, error: String(e) }));
      return json({ error: { code: storage ? 'storage_unavailable' : 'internal', message: storage ? 'The database could not complete the request. Try again.' : 'Something failed on the server.', requestId } }, storage ? 503 : 500);
    }
  },
};
