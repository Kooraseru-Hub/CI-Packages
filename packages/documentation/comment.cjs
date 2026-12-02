'use strict';
// An idempotent, authenticated bot comment on the PR Conversation tab.
// Never post a preview link until Cloudflare returns successful deployment.
// Never edit comments by other authors, even if they copy the marker.
const { api } = require('./github.cjs');
const { previewHost, target } = require('./config.cjs');

const marker = '<!-- template-ci:documentation-preview:v1 -->';
const botId = 41898282; // github-actions[bot]
const shaPattern = /^[0-9a-f]{40}$/;
const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function bodyFor(config, candidate, closed) {
  if (candidate.type !== 'pr' ||
      !Number.isSafeInteger(candidate.number) || candidate.number < 1 ||
      candidate.alias !== target('pr:' + candidate.number, config).alias ||
      !repoPattern.test(config.repo || '') ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(config.cloudflare_project || '') ||
      !/^\/(?:[a-zA-Z0-9._~-]+\/)*$/.test(config.base || '')) {
    throw new Error('Invalid PR preview comment identity');
  }
  const headline = '### Documentation preview';
  if (closed) {
    return [
      marker,
      headline,
      '**Status:** Closed – the preview alias has been retired.',
      '',
      'The temporary preview is no longer available. This comment is managed by CI.',
    ].join('\n');
  }
  if (!shaPattern.test(candidate.sha || ''))
    throw new Error('Cannot announce a preview without its published revision');
  const address = 'https://' + candidate.alias + '.' +
    previewHost(config) + config.base;
  return [
    marker,
    headline,
    '**Website:** [Open preview](' + address + ')',
    '',
    '**Revision:** [' + candidate.sha.slice(0, 12) + '](https://github.com/' +
      config.repo + '/commit/' + candidate.sha + ')',
    '',
    'Hosted on Cloudflare Pages. CI updates this comment after each successful preview deployment and retires it when the PR closes.',
  ].join('\n');
}

function owned(comment, slug = "") {
  if (!comment || !Number.isSafeInteger(comment.id) ||
      typeof comment.body !== "string" || !comment.body.includes(marker)) return false;
  if (!slug) return comment.user?.id === botId;
  return /^[a-z0-9][a-z0-9-]*$/i.test(slug) &&
    comment.user?.login?.toLowerCase() === (slug + "[bot]").toLowerCase() &&
    comment.user?.type === "Bot";
}

async function findComments(config, candidate, env, request) {
  const slug = env.PREVIEW_APP_SLUG || "";
  if (slug && !/^[a-z0-9][a-z0-9-]*$/i.test(slug)) throw new Error("Invalid preview App identity");
  const url = '/repos/' + config.repo + '/issues/' + candidate.number + '/comments';
  let current = null, legacy = null;
  for (let page = 1; page <= 20; page++) {
    const result = await request('GET', url + '?per_page=100&page=' + page,
      env.GH_TOKEN, undefined, env);
    if (!Array.isArray(result)) throw new Error('Invalid PR comments API response');
    current ||= result.find(comment => owned(comment, slug)) || null;
    if (slug) legacy ||= result.find(comment => owned(comment)) || null;
    if (result.length < 100 || (current && (!slug || legacy))) return { current, legacy };
  }
  throw new Error('PR has too many comments to safely find the existing preview note');
}

async function findOwned(config, candidate, env, request) {
  const { current, legacy } = await findComments(config, candidate, env, request);
  return current || legacy;
}

async function syncComment(config, candidate, env = process.env, closed = false, request = api) {
  if (candidate.type !== 'pr') return null;
  if (!env.GH_TOKEN) throw new Error('Missing GitHub PR comment token');
  const slug = env.PREVIEW_APP_SLUG || "";
  const body = bodyFor(config, candidate, closed);
  const { current, legacy } = await findComments(config, candidate, env, request);
  if (legacy && !env.GH_LEGACY_TOKEN) throw new Error("Missing legacy bot token for preview comment migration");
  let result;
  if (current) {
    const changed = current.body !== body;
    if (changed) await request('PATCH', '/repos/' + config.repo + '/issues/comments/' + current.id,
      env.GH_TOKEN, { body }, env);
    result = { id: current.id, action: changed ? 'updated' : 'unchanged' };
  } else {
    if (closed && !legacy) return null;
    const created = await request('POST', '/repos/' + config.repo + '/issues/' + candidate.number + '/comments',
      env.GH_TOKEN, { body }, env);
    if (!Number.isSafeInteger(created?.id) || (slug && !owned(created, slug)))
      throw new Error('GitHub did not confirm the expected preview comment author');
    result = { id: created.id, action: 'created' };
  }
  // GitHub comments cannot change authors. Remove only the verified legacy
  // automation note, after the replacement has successfully been written.
  if (legacy) await request('DELETE', '/repos/' + config.repo + '/issues/comments/' + legacy.id,
    env.GH_LEGACY_TOKEN, undefined, env);
  return result;
}

module.exports = { marker, bodyFor, owned, findOwned, syncComment };
