#!/usr/bin/env node
// Safe Multi-Site Release Orchestrator for ZZChat (staging & chat1 – chat6)
// Validates 100% resource isolation (Worker, D1 UUID, R2 Bucket, Custom Domains)
// across all configured environments BEFORE running migrations or deploying.
//
// Usage:
//   node scripts/deploy-sites.mjs --target staging [--dry-run] [--config wrangler.local.jsonc]
//   node scripts/deploy-sites.mjs --target prod    [--dry-run] [--config wrangler.local.jsonc]
//   node scripts/deploy-sites.mjs --sites chat1,chat2 [--dry-run]

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLACEHOLDER_UUID = '00000000-0000-0000-0000-000000000000';

function parseArgs(argv) {
  const opts = {
    config: 'wrangler.local.jsonc',
    target: '',
    sites: [],
    dryRun: false,
    skipBuild: false,
    skipMigrations: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--skip-build') opts.skipBuild = true;
    else if (arg === '--skip-migrations') opts.skipMigrations = true;
    else if (arg === '--config' && argv[i + 1]) opts.config = argv[++i];
    else if (arg === '--target' && argv[i + 1]) opts.target = argv[++i];
    else if (arg === '--sites' && argv[i + 1]) {
      opts.sites = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return opts;
}

// Strip JSONC // and /* */ comments while preserving string literals
function stripJsoncComments(raw) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  // Remove trailing commas before } or ] outside string literals
  let cleaned = '';
  inString = false;
  escaped = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (inString) {
      cleaned += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === '}' || out[j] === ']') {
        continue;
      }
    }
    cleaned += ch;
  }
  return cleaned;
}

function loadEnvLocal(rootDir) {
  const envFile = path.join(rootDir, '.env.local');
  const merged = { ...process.env };
  if (!fs.existsSync(envFile)) return merged;
  const lines = fs.readFileSync(envFile, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const m = /^\s*([^#\s][^=]*?)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    const key = m[1].trim();
    const val = m[2].trim().replace(/^['"]|['"]$/g, '');
    if (key && !merged[key]) {
      merged[key] = val;
    }
  }
  return merged;
}

function runCmd(cmd, args, env, cwd) {
  const isWin = process.platform === 'win32';
  const result = spawnSync(cmd, args, {
    cwd,
    env,
    stdio: 'inherit',
    shell: isWin,
  });
  if (result.status !== 0) {
    throw new Error(`Command failed (exit ${result.status ?? 'unknown'}): ${cmd} ${args.join(' ')}`);
  }
}

function validateIsolation(config, targetSites) {
  const errors = [];
  const allEnvEntries = Object.entries(config.env || {});
  if (allEnvEntries.length === 0) {
    errors.push('Config file has no "env" definitions.');
    return errors;
  }

  const seenWorkers = new Map();
  const seenDbNames = new Map();
  const seenDbIds = new Map();
  const seenBuckets = new Map();
  const seenRoutes = new Map();
  const seenPublicOrigins = new Map();
  const seenMediaOrigins = new Map();
  const seenDemoHosts = new Map();
  const seenQueueProducers = new Map();
  const seenQueueConsumers = new Map();
  const seenTurnstileHostnames = new Map();
  const seenTurnstileSiteKeys = new Map();

  // Cross-check ALL envs in config so no two environments can ever share a resource
  for (const [envName, envCfg] of allEnvEntries) {
    const isTarget = targetSites.includes(envName);
    const prefix = `[env.${envName}]`;

    const workerName = typeof envCfg?.name === 'string' ? envCfg.name.trim() : '';
    if (!workerName) {
      if (isTarget) errors.push(`${prefix} Missing Worker "name".`);
    } else if (seenWorkers.has(workerName)) {
      errors.push(`${prefix} Duplicate Worker name "${workerName}" (conflicts with env.${seenWorkers.get(workerName)}).`);
    } else {
      seenWorkers.set(workerName, envName);
    }

    if (isTarget && envCfg?.workers_dev !== false) {
      errors.push(`${prefix} "workers_dev" MUST be explicitly set to false.`);
    }
    if (isTarget && envCfg?.preview_urls !== false) {
      errors.push(`${prefix} "preview_urls" MUST be explicitly set to false.`);
    }

    const db = Array.isArray(envCfg?.d1_databases) ? envCfg.d1_databases.find((d) => d?.binding === 'DB') : null;
    if (!db) {
      if (isTarget) errors.push(`${prefix} Missing D1 binding "DB".`);
    } else {
      const dbName = String(db.database_name || '').trim();
      const dbId = String(db.database_id || '').trim();
      if (!dbName && isTarget) errors.push(`${prefix} Missing D1 "database_name".`);
      if (dbName) {
        if (seenDbNames.has(dbName)) {
          errors.push(`${prefix} Duplicate D1 database_name "${dbName}" (conflicts with env.${seenDbNames.get(dbName)}).`);
        } else {
          seenDbNames.set(dbName, envName);
        }
      }
      if (isTarget && (!UUID_REGEX.test(dbId) || dbId === PLACEHOLDER_UUID)) {
        errors.push(`${prefix} Invalid or placeholder D1 database_id "${dbId}". Replace with real UUID.`);
      }
      if (UUID_REGEX.test(dbId) && dbId !== PLACEHOLDER_UUID) {
        if (seenDbIds.has(dbId)) {
          errors.push(`${prefix} CRITICAL: Duplicate D1 database_id across envs (conflicts with env.${seenDbIds.get(dbId)}).`);
        } else {
          seenDbIds.set(dbId, envName);
        }
      }
    }

    const bucket = Array.isArray(envCfg?.r2_buckets) ? envCfg.r2_buckets.find((b) => b?.binding === 'UPLOADS') : null;
    if (!bucket) {
      if (isTarget) errors.push(`${prefix} Missing R2 binding "UPLOADS".`);
    } else {
      const bucketName = String(bucket.bucket_name || '').trim();
      if (!bucketName && isTarget) errors.push(`${prefix} Missing R2 "bucket_name".`);
      if (bucketName) {
        if (seenBuckets.has(bucketName)) {
          errors.push(`${prefix} CRITICAL: Duplicate R2 bucket_name "${bucketName}" (conflicts with env.${seenBuckets.get(bucketName)}).`);
        } else {
          seenBuckets.set(bucketName, envName);
        }
      }
    }

    const hub = Array.isArray(envCfg?.durable_objects?.bindings)
      ? envCfg.durable_objects.bindings.find((d) => d?.name === 'CHAT_HUB' && d?.class_name === 'ChatHub')
      : null;
    if (!hub && isTarget) {
      errors.push(`${prefix} Missing Durable Object binding CHAT_HUB -> ChatHub.`);
    }

    const routes = Array.isArray(envCfg?.routes) ? envCfg.routes : [];
    const routePatterns = new Set();
    if (isTarget && routes.length === 0) {
      errors.push(`${prefix} Missing Custom Domain "routes".`);
    }
    for (const r of routes) {
      const pattern = typeof r === 'string' ? r.trim().toLowerCase() : String(r?.pattern || '').trim().toLowerCase();
      if (!pattern) continue;
      routePatterns.add(pattern);
      if (seenRoutes.has(pattern)) {
        errors.push(`${prefix} CRITICAL: Duplicate route "${pattern}" (conflicts with env.${seenRoutes.get(pattern)}).`);
      } else {
        seenRoutes.set(pattern, envName);
      }
    }

    const publicOrigin = String(envCfg?.vars?.PUBLIC_CHAT_ORIGIN || '').trim().toLowerCase().replace(/\/+$/, '');
    if (publicOrigin) {
      if (!publicOrigin.startsWith('https://')) {
        errors.push(`${prefix} vars.PUBLIC_CHAT_ORIGIN must start with "https://" (got "${publicOrigin}").`);
      } else if (seenPublicOrigins.has(publicOrigin)) {
        errors.push(
          `${prefix} CRITICAL: Duplicate vars.PUBLIC_CHAT_ORIGIN "${publicOrigin}" (conflicts with env.${seenPublicOrigins.get(publicOrigin)}).`
        );
      } else {
        seenPublicOrigins.set(publicOrigin, envName);
      }
    }

    const demoHost = String(envCfg?.vars?.DEMO_HOST || '').trim().toLowerCase();
    if (demoHost) {
      if (seenDemoHosts.has(demoHost)) {
        errors.push(
          `${prefix} CRITICAL: Duplicate vars.DEMO_HOST "${demoHost}" (conflicts with env.${seenDemoHosts.get(demoHost)}).`
        );
      } else {
        seenDemoHosts.set(demoHost, envName);
      }
      if (isTarget) {
        if (!routePatterns.has(demoHost)) {
          errors.push(`${prefix} vars.DEMO_HOST "${demoHost}" must also be listed in "routes".`);
        }
        if (!publicOrigin) {
          errors.push(`${prefix} vars.PUBLIC_CHAT_ORIGIN is required when vars.DEMO_HOST is set.`);
        }
        const effectiveAssets = envCfg?.assets || config?.assets;
        const rwf = Array.isArray(effectiveAssets?.run_worker_first) ? effectiveAssets.run_worker_first : [];
        if (!rwf.includes('/')) {
          errors.push(
            `${prefix} CRITICAL: assets.run_worker_first must include "/" when vars.DEMO_HOST is set (prevents demo host from serving Admin SPA).`
          );
        }
      }
    }

    const mediaOrigin = String(envCfg?.vars?.PUBLIC_MEDIA_ORIGIN || '').trim().toLowerCase().replace(/\/+$/, '');
    if (mediaOrigin) {
      if (!mediaOrigin.startsWith('https://')) {
        errors.push(`${prefix} vars.PUBLIC_MEDIA_ORIGIN must start with "https://" (got "${mediaOrigin}").`);
      } else if (seenMediaOrigins.has(mediaOrigin)) {
        errors.push(
          `${prefix} CRITICAL: Duplicate vars.PUBLIC_MEDIA_ORIGIN "${mediaOrigin}" (conflicts with env.${seenMediaOrigins.get(mediaOrigin)}).`
        );
      } else {
        seenMediaOrigins.set(mediaOrigin, envName);
      }
    }

    const turnstileSiteKey = String(envCfg?.vars?.TURNSTILE_SITE_KEY || '').trim();
    if (turnstileSiteKey) {
      if (seenTurnstileSiteKeys.has(turnstileSiteKey)) {
        errors.push(
          `${prefix} CRITICAL: Duplicate vars.TURNSTILE_SITE_KEY "${turnstileSiteKey}" (conflicts with env.${seenTurnstileSiteKeys.get(turnstileSiteKey)}). Each site must use its own Turnstile widget.`
        );
      } else {
        seenTurnstileSiteKeys.set(turnstileSiteKey, envName);
      }
    }

    const turnstileHosts = String(envCfg?.vars?.TURNSTILE_HOSTNAMES || '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    for (const th of turnstileHosts) {
      if (seenTurnstileHostnames.has(th)) {
        errors.push(
          `${prefix} CRITICAL: Duplicate TURNSTILE_HOSTNAMES entry "${th}" (conflicts with env.${seenTurnstileHostnames.get(th)}).`
        );
      } else {
        seenTurnstileHostnames.set(th, envName);
      }
    }

    const producers = Array.isArray(envCfg?.queues?.producers) ? envCfg.queues.producers : [];
    const envProducerQueues = new Set();
    for (const p of producers) {
      const qName = String(p?.queue || '').trim().toLowerCase();
      if (!qName) continue;
      envProducerQueues.add(qName);
      if (seenQueueProducers.has(qName)) {
        errors.push(
          `${prefix} CRITICAL: Duplicate queue producer "${qName}" (conflicts with env.${seenQueueProducers.get(qName)}).`
        );
      } else {
        seenQueueProducers.set(qName, envName);
      }
    }

    const consumers = Array.isArray(envCfg?.queues?.consumers) ? envCfg.queues.consumers : [];
    const envConsumerQueues = new Set();
    for (const c of consumers) {
      const qName = String(c?.queue || '').trim().toLowerCase();
      if (!qName) continue;
      envConsumerQueues.add(qName);
      if (seenQueueConsumers.has(qName)) {
        errors.push(
          `${prefix} CRITICAL: Duplicate queue consumer "${qName}" (conflicts with env.${seenQueueConsumers.get(qName)}).`
        );
      } else {
        seenQueueConsumers.set(qName, envName);
      }
    }

    if (isTarget && (envProducerQueues.size > 0 || envConsumerQueues.size > 0)) {
      const samePair =
        envProducerQueues.size === envConsumerQueues.size &&
        [...envProducerQueues].every((q) => envConsumerQueues.has(q));
      if (!samePair) {
        errors.push(
          `${prefix} Queue producer/consumer mismatch: producers=[${[...envProducerQueues].join(', ')}] vs consumers=[${[...envConsumerQueues].join(', ')}].`
        );
      }
    }

    if (isTarget) {
      const crons = envCfg?.triggers?.crons;
      if (!Array.isArray(crons) || crons.length === 0) {
        errors.push(`${prefix} Missing "triggers.crons" (Wrangler does not inherit triggers into env blocks).`);
      }
    }
  }

  for (const site of targetSites) {
    if (!config.env?.[site]) {
      errors.push(`Target environment "${site}" does not exist in config.`);
    }
  }

  return errors;
}

function main() {
  const rootDir = process.cwd();
  const opts = parseArgs(process.argv.slice(2));
  const configPath = path.resolve(rootDir, opts.config);

  if (!fs.existsSync(configPath)) {
    console.error(`[ERROR] Config file not found: ${configPath}`);
    console.error('Copy wrangler.example.jsonc -> wrangler.local.jsonc and fill in your real D1 UUIDs & custom domains.');
    process.exit(1);
  }

  const rawText = fs.readFileSync(configPath, 'utf8');
  const config = JSON.parse(stripJsoncComments(rawText));

  let targetSites = [];
  if (opts.sites.length > 0) {
    targetSites = opts.sites;
  } else if (opts.target === 'staging') {
    targetSites = ['staging'];
  } else if (opts.target === 'prod') {
    targetSites = Object.keys(config.env || {})
      .filter((name) => /^chat\d+$/.test(name))
      .sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)));
  } else {
    console.error('Usage: node scripts/deploy-sites.mjs --target staging|prod [--dry-run] [--config <path>]');
    console.error('   or: node scripts/deploy-sites.mjs --sites chat1,chat2 [--dry-run] [--config <path>]');
    process.exit(1);
  }

  if (targetSites.length === 0) {
    console.error('[ERROR] No matching target environments found in config.');
    process.exit(1);
  }

  console.log(`\n=== ZZChat Multi-Site Release Pre-flight (${opts.dryRun ? 'DRY-RUN' : 'LIVE'}) ===`);
  console.log(`Config: ${path.basename(configPath)}`);
  console.log(`Targets (${targetSites.length}): ${targetSites.join(', ')}\n`);

  const errors = validateIsolation(config, targetSites);
  if (errors.length > 0) {
    console.error('[ABORTED] Resource isolation validation failed:\n');
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    console.error('\nNo Cloudflare changes were made.');
    process.exit(1);
  }

  console.log('[OK] 100% resource isolation verified across all environments:');
  for (const site of targetSites) {
    const envCfg = config.env[site];
    const db = envCfg.d1_databases.find((d) => d.binding === 'DB');
    const r2 = envCfg.r2_buckets.find((b) => b.binding === 'UPLOADS');
    const queue = envCfg.queues?.producers?.[0]?.queue || 'none';
    const media = envCfg.vars?.PUBLIC_MEDIA_ORIGIN || 'worker';
    const domains = envCfg.routes.map((r) => (typeof r === 'string' ? r : r.pattern)).join(', ');
    console.log(
      `  - ${site}: worker=${envCfg.name} | d1=${db.database_name} | r2=${r2.bucket_name} | queue=${queue} | media=${media} | domains=[${domains}]`
    );
  }

  if (opts.dryRun) {
    console.log('\n[DRY-RUN] Commands that would execute in live mode:');
    if (!opts.skipBuild) {
      console.log('  1) npm run lint');
      console.log('  2) npm run build');
    }
    for (const site of targetSites) {
      if (!opts.skipMigrations) {
        console.log(`  - npx wrangler d1 migrations apply DB --remote --env ${site} -c ${opts.config}`);
      }
      console.log(`  - npx wrangler deploy --env ${site} -c ${opts.config}`);
    }
    console.log('\n[DRY-RUN] Complete. No remote changes were made.');
    return;
  }

  const procEnv = loadEnvLocal(rootDir);
  if (!opts.skipBuild) {
    console.log('\n[1/2] Running typecheck & frontend build once for all targets...');
    runCmd('npm', ['run', 'lint'], procEnv, rootDir);
    runCmd('npm', ['run', 'build'], procEnv, rootDir);
  }

  console.log('\n[2/2] Applying safe D1 migrations & deploying targets sequentially (fail-fast)...');
  for (const site of targetSites) {
    console.log(`\n--- Releasing [${site}] ---`);
    if (!opts.skipMigrations) {
      runCmd(
        'npx',
        ['wrangler', 'd1', 'migrations', 'apply', 'DB', '--remote', '--env', site, '-c', opts.config, '-y'],
        procEnv,
        rootDir
      );
    }
    runCmd('npx', ['wrangler', 'deploy', '--env', site, '-c', opts.config], procEnv, rootDir);
    console.log(`[OK] Released [${site}] successfully.`);
  }

  console.log(`\n=== All ${targetSites.length} target(s) released cleanly! ===`);
}

main();
