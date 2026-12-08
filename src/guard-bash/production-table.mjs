// guard-bash source: The built-in table of deploy and publish tools (data, with sources). Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build-guard.mjs.
import path from 'node:path';
import { base } from './normalize.mjs';
import { R, git } from './git.mjs';
import { AWS_READ, AZ_READ, AZ_VF, CARGO_SAFE, COMPOSE_SAFE, DOCKER_SAFE, GCLOUD_READ, GCLOUD_VF, GH_SAFE, KUBE_VF, LOCAL_DOCKER, NPM_SAFE, PNPM_SAFE, READ2, SAFE, VERCEL_LIST, VERCEL_SAFE, VERCEL_VF, YARN_SAFE, hasF, lead, night, posOf, prod, remoteFlag, s3Paths, unv, valF, vercelPath } from './production-helpers.mjs';
import { effectIn } from './production-verdict.mjs';
import { explain } from './main.mjs';

export const PRODUCTION_TABLE = [
  { tool: 'Vercel', progs: ['vercel', 'vc'], src: 'https://vercel.com/docs/cli/deploy (and /promote, /rollback, /redeploy, /alias, /remove, /env, /domains, /dns, /project, /api, /blob, /cache, /certs, /rolling-release; page dates 2026-04-07 to 2026-11-14). `vc`: the deploy page writes "a previous `vc build` execution"; no page lists it as a name', read: READ2,
    // "--target production" is not on the current deploy page (a legacy spelling, kept); which environment redeploy
    // targets was not confirmed (treated as production). A project's first deployment is always production even
    // without --prod: the command cannot show that. A word the CLI does not know as a command is a path to deploy.
    check(a) {
      if (hasF(a, '--dry')) return SAFE;
      const p = posOf(a, VERCEL_VF), sub = p[0], s1 = p[1];
      const envName = valF(a, '--environment') ?? valF(a, '--target');
      const prodFlag = hasF(a, '--prod', '--production') || envName === 'production';
      if (sub === 'promote' || sub === 'rollback') return s1 === 'status' ? SAFE : prod(`vercel ${sub} changes which deployment serves production`);
      if (sub === 'redeploy') return prod('vercel redeploy deploys again to the environment of the original deployment');
      if (sub === 'alias') return ['ls', 'list'].includes(s1) ? SAFE : prod('vercel alias points a domain at a deployment');
      if (sub === 'remove' || sub === 'rm') return prod('vercel remove deletes deployments or a project');
      if (sub === 'env') return ['add', 'rm', 'remove', 'update'].includes(s1) ? prod("vercel env changes the project's environment variables") : ['ls', 'list', 'pull', 'run'].includes(s1) || s1 === undefined ? SAFE : null;
      if (sub === 'domains' || sub === 'domain') return s1 === undefined || ['ls', 'list', 'inspect', 'search', 'price', 'check', 'verify'].includes(s1) ? SAFE : ['add', 'rm', 'remove', 'move', 'transfer-in', 'buy', 'renew', 'auto-renew'].includes(s1) ? prod(`vercel domains ${s1} changes a live domain`) : null;
      if (sub === 'dns') return s1 === undefined || VERCEL_LIST.has(s1) ? SAFE : ['add', 'update', 'rm', 'remove', 'import'].includes(s1) ? prod(`vercel dns ${s1} changes live DNS records`) : null;
      if (sub === 'project' || sub === 'projects') return s1 === undefined || VERCEL_LIST.has(s1) ? SAFE : ['add', 'create', 'rm', 'remove', 'delete', 'rename', 'update', 'pause', 'resume', 'dangerously-delete-immutable-static-asset'].includes(s1) ? prod(`vercel project ${s1} changes a live project`) : null;
      if (sub === 'certs' || sub === 'cert') return s1 === undefined || VERCEL_LIST.has(s1) ? SAFE : ['add', 'issue', 'rm', 'remove', 'delete'].includes(s1) ? prod(`vercel certs ${s1} changes a live certificate`) : null;
      if (sub === 'api') {
        const m = valF(a, '-X', '--method');
        if (m !== undefined) return /^(GET|HEAD|OPTIONS)$/i.test(m) ? SAFE : prod(`vercel api ${m.toUpperCase()} writes through the Vercel API`);
        return hasF(a, '-F', '-f', '--field', '--raw-field', '--input') ? prod('vercel api with fields sends a POST') : SAFE;
      }
      if (sub === 'blob') return ['list', 'ls', 'get', 'get-store', 'list-stores'].includes(s1) || s1 === undefined ? SAFE : ['put', 'put-image', 'del', 'delete', 'rm', 'copy', 'cp', 'create-store', 'delete-store', 'empty-store'].includes(s1) ? prod(`vercel blob ${s1} changes the live blob store`) : null;
      if (sub === 'cache') return ['purge', 'invalidate', 'dangerously-delete'].includes(s1) ? prod(`vercel cache ${s1} clears the live cache`) : null;
      if (sub === 'rolling-release' || sub === 'rr') return ['inspect', 'fetch', 'ls', 'list'].includes(s1) ? SAFE : prod(`vercel rolling-release ${s1 || ''} changes how production traffic moves`.replace('  ', ' '));
      if (sub === undefined || sub === 'deploy') return prodFlag ? prod('a Vercel production deploy') : SAFE;
      if (VERCEL_SAFE.has(sub)) return SAFE;
      if (vercelPath(sub)) return prodFlag ? prod('a Vercel production deploy') : SAFE;
      return null;
    } },
  { tool: 'Netlify', progs: ['netlify', 'ntl'], src: 'https://cli.netlify.com/commands/deploy/ ; https://cli.netlify.com/ (--filter, env:set, sites:delete)', read: READ2,
    // `-p` (short for --prod) was not confirmed on the page
    check(a) {
      const s = posOf(a, ['--dir', '-d', '--site', '-s', '--auth', '--context', '--alias', '--message', '-m', '--functions', '-f', '--filter', '--scope', '--port', '--command', '-c', '--target-port', '--name', '--account-slug'])[0];
      if (s === 'deploy') return hasF(a, '--prod', '-p', '--prod-if-unlocked') ? prod('a Netlify production deploy (netlify deploy without --prod makes a draft)') : SAFE;
      if (['env:set', 'env:unset', 'env:import', 'env:clone', 'sites:delete', 'sites:create', 'blobs:set', 'blobs:delete'].includes(s)) return prod(`netlify ${s} changes the live site`);
      if (s === undefined || ['dev', 'build', 'status', 'status:hooks', 'login', 'logout', 'link', 'unlink', 'open', 'open:site', 'open:admin', 'serve', 'watch', 'logs', 'logs:function', 'logs:deploy', 'functions:list', 'functions:serve', 'functions:invoke', 'functions:create', 'functions:build',
        'env:list', 'env:get', 'sites:list', 'switch', 'help', 'completion', 'recipes', 'recipes:list', 'blobs:get', 'blobs:list', 'lm:info', 'whoami'].includes(s)) return SAFE;
      return null;
    } },
  { tool: 'Cloudflare Wrangler', progs: ['wrangler'], src: 'https://developers.cloudflare.com/workers/wrangler/commands/ (workers/, pages/, d1/; triggers deploy)', read: READ2,
    check(a, env) {
      if (hasF(a, '--dry-run')) return SAFE;
      const p = posOf(a, ['--env', '-e', '--config', '-c', '--name', '--branch', '--commit-hash', '--commit-message', '--project-name', '--database', '--command', '--file', '--message', '--tag', '--outdir', '--compatibility-date', '--binding', '--namespace-id', '--port', '--ip']);
      const [s0, s1] = p;
      if (s0 === 'deploy' || s0 === 'publish') return prod(`wrangler ${s0} publishes the Worker (an --env name cannot be told from production: add a notProduction pattern for a staging one)`);
      if (s0 === 'triggers' && s1 === 'deploy') return prod('wrangler triggers deploy applies routes, domains and cron triggers');
      if (s0 === 'versions') return s1 === 'deploy' ? prod('wrangler versions deploy sends traffic to a version') : ['upload', 'list', 'view'].includes(s1) ? SAFE : null;
      if (s0 === 'deployments') return ['list', 'status', 'view'].includes(s1) ? SAFE : null;
      if (s0 === 'rollback' || s0 === 'delete') return prod(`wrangler ${s0} changes the live Worker`);
      if (s0 === 'secret') return ['put', 'delete', 'bulk'].includes(s1) ? prod('wrangler secret creates a new version and deploys it at once') : s1 === 'list' ? SAFE : null;
      if (s0 === 'd1') { if (s1 === 'execute' || (s1 === 'migrations' && p[2] === 'apply')) return hasF(a, '--remote') ? prod('a D1 command with --remote runs on the live database') : SAFE; return ['list', 'info', 'export'].includes(s1) || (s1 === 'migrations' && p[2] === 'list') ? SAFE : null; }
      if (s0 === 'pages' && (s1 === 'deploy' || s1 === 'publish')) {
        const br = valF(a, '--branch');
        return br && !env.isProdBranch(br) ? SAFE : prod(`wrangler pages ${s1} goes to production unless --branch names a non-production branch`);
      }
      if (s0 === 'pages') return ['dev', 'functions'].includes(s1) || (['project', 'deployment'].includes(s1) && ['list', 'tail'].includes(p[2])) ? SAFE : null;
      if ((s0 === 'kv' || s0 === 'r2') && ['list', 'get'].includes(p[2] || p[1])) return SAFE;
      if (['preview', 'dev', 'tail', 'whoami', 'login', 'logout', 'types', 'init', 'generate', 'docs', 'telemetry', 'check', 'help', 'complete'].includes(s0) || s0 === undefined) return SAFE;
      return null;
    } },
  { tool: 'Fly.io', progs: ['fly', 'flyctl'], src: 'https://fly.io/docs/flyctl/deploy/', read: READ,
    check(a) {
      const p = posOf(a, ['-a', '--app', '-c', '--config', '--image', '-i', '-r', '--region', '-t', '--access-token']);
      if (p[0] === 'deploy') return hasF(a, '--build-only') ? SAFE : prod('fly deploy releases the app named in fly.toml or -a');
      // only the deploy page was read
      if ((p[0] === 'secrets' && ['set', 'unset', 'import'].includes(p[1])) || p[0] === 'scale' && p[1] !== 'show' || (p[0] === 'machine' && ['update', 'run', 'destroy', 'restart'].includes(p[1])) || p[0] === 'postgres') return unv(`fly ${p.slice(0, 2).join(' ')} changes the running app`);
      if (p[0] === undefined || ['status', 'logs', 'version', 'auth', 'doctor', 'platform', 'releases', 'dashboard', 'open', 'help', 'info', 'docs'].includes(p[0])) return SAFE;
      if (['apps', 'regions', 'machine', 'machines', 'ips', 'certs', 'volumes', 'secrets', 'image', 'scale', 'config'].includes(p[0]) && ['list', 'ls', 'status', 'show', 'validate', 'env'].includes(p[1])) return SAFE;
      return null;
    } },
  { tool: 'Firebase', progs: ['firebase'], src: 'https://firebase.google.com/docs/cli ; https://firebase.google.com/docs/hosting/test-preview-deploy', read: READ2,
    check(a) {
      const p = posOf(a, ['--project', '-P', '--only', '--except', '--message', '-m', '--config', '-c', '--token', '--account', '--expires', '-e', '--port', '-p', '--import', '--export-on-exit']);
      if (p[0] === 'deploy') return prod('firebase deploy publishes to the project');
      if (p[0] === 'hosting:channel:deploy') return SAFE;
      if (p[0] === 'hosting:clone') return /:live$/.test(p[2] || '') ? prod('hosting:clone onto the live channel') : SAFE;
      if (p[0] === 'functions:delete' || p[0] === 'hosting:disable') return prod(`firebase ${p[0]} changes the live project`);
      if (p[0] === undefined || /^(emulators:|setup:emulators:|login|logout$|projects:list$|use$|open$|help$|hosting:channel:(list|open)$|apps:list$|functions:(log|shell|config:get)$|serve$|target$|ext:(list|info)$|init$|database:get$|firestore:indexes$)/.test(p[0])) return SAFE;
      return null;
    } },
  { tool: 'Heroku CLI', progs: ['heroku'], src: 'https://devcenter.heroku.com/articles/heroku-cli-commands', read: READ,
    // `git push heroku main` is read by the git rule (a remote on git.heroku.com)
    check(a) {
      const p = posOf(a, ['-a', '--app', '-r', '--remote']);
      if (['container:release', 'pipelines:promote', 'releases:rollback', 'config:set', 'config:unset', 'ps:scale', 'pg:reset', 'pg:push', 'apps:destroy', 'run'].includes(p[0])) return prod(`heroku ${p[0]} changes the live app`);
      if (p[0] === undefined || ['logs', 'config', 'config:get', 'apps', 'apps:info', 'info', 'ps', 'releases', 'releases:info', 'status', 'login', 'logout', 'auth:whoami', 'auth:token', 'addons', 'addons:info', 'domains',
        'buildpacks', 'git:remote', 'git:clone', 'local', 'local:start', 'local:run', 'help', 'version', 'plugins', 'pipelines', 'pipelines:info', 'regions', 'stack', 'features', 'labs', 'access', 'certs', 'webhooks', 'sessions', 'keys', 'open', 'pg:info', 'whoami'].includes(p[0])) return SAFE;
      return null;
    } },
  { tool: 'Render', progs: ['render'], src: 'https://render.com/docs/cli', read: READ,
    check(a) {
      const p = posOf(a, ['-o', '--output']);
      if (p[0] === 'deploys' && p[1] === 'create') return prod('render deploys create deploys the service');
      if (['psql', 'ssh', 'restart'].includes(p[0])) return unv(`render ${p[0]} reaches the live service`);
      if (p[0] === undefined || ['services', 'logs', 'whoami', 'login', 'workspaces', 'jobs', 'blueprints', 'help', 'version'].includes(p[0]) || (p[0] === 'deploys' && ['list', undefined].includes(p[1]))) return SAFE;
      return null;
    } },
  { tool: 'Railway', progs: ['railway'], src: 'https://docs.railway.com/cli', read: READ,
    // the target environment is linked state or -e; how the linked environment is resolved was not read
    check(a) {
      const p = posOf(a, ['-e', '--environment', '-s', '--service', '-p', '--project']);
      if (['up', 'redeploy', 'down'].includes(p[0])) return prod(`railway ${p[0]} changes the linked environment`);
      if (p[0] === 'deploy' && hasF(a, '--template', '-t')) return prod('railway deploy --template creates services');
      if (p[0] === 'environment' && p[1] === 'delete') return prod('railway environment delete');
      if (p[0] === 'domain') return !p[1] || ['list', 'status'].includes(p[1]) ? SAFE : prod('railway domain changes a live domain');
      if (p[0] === 'run') return unv('railway run starts a local command with the linked environment\'s variables');
      if (p[0] === 'variables' || p[0] === 'vars') return hasF(a, '--set') ? null : SAFE;
      if (p[0] === undefined || ['logs', 'status', 'whoami', 'login', 'logout', 'link', 'unlink', 'list', 'open', 'docs', 'help', 'version', 'completion', 'environment', 'service', 'shell'].includes(p[0])) return SAFE;
      return null;
    } },
  { tool: 'AWS CDK', progs: ['cdk'], src: 'https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-deploy.html', read: READ,
    check(a) {
      const p = posOf(a, ['--method', '--profile', '-c', '--context', '--app', '-a', '--require-approval', '--parameters', '--outputs-file']);
      if (p[0] === 'deploy') return valF(a, '--method') === 'prepare-change-set' ? SAFE : prod('cdk deploy changes the stack');
      if (p[0] === 'destroy') return prod('cdk destroy deletes the stack');
      if (p[0] === 'watch') return unv('cdk watch deploys on every change');
      return p[0] === undefined || ['diff', 'synth', 'synthesize', 'ls', 'list', 'doctor', 'bootstrap', 'docs', 'init', 'context', 'acknowledge', 'ack', 'notices', 'metadata', 'migrate', 'drift'].includes(p[0]) ? SAFE : null;
    } },
  { tool: 'AWS SAM', progs: ['sam'], src: 'https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-cli-command-reference-sam-deploy.html', read: READ,
    check(a) {
      const s = posOf(a, ['--stack-name', '--profile', '--region', '-t', '--template', '--config-env', '--config-file'])[0];
      if (s === 'deploy') return hasF(a, '--no-execute-changeset') ? SAFE : prod('sam deploy changes the stack');
      return s === undefined || ['build', 'local', 'validate', 'init', 'logs', 'list', 'traces', 'docs', 'pipeline', 'remote'].includes(s) && s !== 'remote' ? SAFE : null;
    } },
  { tool: 'AWS Amplify', progs: ['ampx', 'amplify'], src: 'https://docs.amplify.aws/react/reference/cli-commands/ ; https://docs.amplify.aws/gen1/react/tools/cli/commands/', read: READ,
    check(a, env) {
      const p = posOf(a, ['--branch', '--app-id', '--profile']);
      if (env.prog === 'ampx') return p[0] === 'pipeline-deploy' ? prod('ampx pipeline-deploy deploys the branch') : p[0] === undefined || ['sandbox', 'generate', 'info', 'configure', 'notices'].includes(p[0]) ? SAFE : null;
      if (['push', 'publish', 'delete'].includes(p[0])) return prod(`amplify ${p[0]} changes the cloud backend`);
      return p[0] === undefined || ['status', 'mock', 'codegen', 'console', 'env', 'configure', 'pull', 'help', 'version', 'diagnose'].includes(p[0]) ? SAFE : null;
    } },
  { tool: 'AWS CLI', progs: ['aws'], src: 'https://docs.aws.amazon.com/cli/latest/reference/s3/sync.html ; https://docs.aws.amazon.com/cli/latest/reference/s3/cp.html ; https://docs.aws.amazon.com/cli/latest/reference/cloudformation/deploy.html', read: READ2,
    // s3 sync/cp/mv: `aws s3 <verb> <source> <destination> [options]`; the destination decides (local -> s3:// is a
    // write, s3:// -> local is a download). Every other verb that is not a read (describe, list, get, tail, scan, …)
    // is treated as a change overnight: a convention, not a documented guarantee.
    check(a) {
      const p = posOf(a, ['--profile', '--region', '--output', '--endpoint-url', '--query', '--cli-input-json', '--color', '--ca-bundle', '--cli-read-timeout', '--cli-connect-timeout', '--cli-binary-format']);
      const [svc, verb] = p;
      if (!svc || ['configure', 'sso', 'help', 'sts'].includes(svc)) return SAFE;
      if (svc === 's3') {
        if (['sync', 'cp', 'mv'].includes(verb)) {
          if (hasF(a, '--dryrun')) return SAFE;
          const paths = s3Paths(a.slice(a.indexOf(verb) + 1));
          if (paths.length !== 2) return null;
          return /^s3:\/\//i.test(paths[1]) ? prod(`aws s3 ${verb} writes to an S3 bucket`) : SAFE;
        }
        if (verb === 'rm') return hasF(a, '--dryrun') ? SAFE : prod('aws s3 rm deletes from a bucket');
        if (verb === 'mb' || verb === 'rb' || verb === 'website') return unv(`aws s3 ${verb} changes buckets`);
        return ['ls', 'presign'].includes(verb) ? SAFE : null;
      }
      if (svc === 'cloudformation' && verb === 'deploy') return hasF(a, '--no-execute-changeset') ? SAFE : prod('aws cloudformation deploy changes the stack');
      if (!verb || AWS_READ.test(verb)) return SAFE;
      return unv(`aws ${svc} ${verb} changes an AWS resource`);
    } },
  { tool: 'Google Cloud gcloud', progs: ['gcloud'], src: 'https://cloud.google.com/sdk/gcloud/reference (GCLOUD WIDE FLAGS) ; /app/deploy ; /run/deploy ; /functions/deploy ; /builds/submit ; /storage/cp ; /storage/rsync', read: READ2,
    check(a) {
      const p = posOf(a, GCLOUD_VF);
      const g = p.join(' ');
      if (/^(beta |alpha )?app deploy\b/.test(g)) return hasF(a, '--no-promote') ? night('gcloud app deploy --no-promote still uploads a version to the project') : prod('gcloud app deploy sends all traffic to the new version');
      if (/^(beta |alpha )?run deploy\b/.test(g)) return hasF(a, '--no-traffic') ? night('gcloud run deploy --no-traffic still deploys a revision to the project') : prod('gcloud run deploy');
      if (/^(beta |alpha )?functions deploy\b/.test(g)) return prod('gcloud functions deploy creates or updates a live function');
      if (/^(beta |alpha )?builds submit\b/.test(g)) return prod('gcloud builds submit runs a Cloud Build, which can deploy');
      if (/^storage (cp|rsync|mv)\b/.test(g)) return /^gs:\/\//.test(p[p.length - 1] || '') ? prod(`gcloud storage ${p[1]} writes to a bucket`) : SAFE;
      if (p[0] === undefined || ['config', 'auth', 'info', 'version', 'help', 'components', 'init', 'topic', 'cheat-sheet', 'feedback'].includes(p[0]) || p.some((w) => GCLOUD_READ.has(w))) return SAFE;
      return null;
    } },
  { tool: 'Azure CLI', progs: ['az'], src: 'https://learn.microsoft.com/en-us/cli/azure/webapp#az-webapp-deploy ; https://learn.microsoft.com/en-us/cli/azure/functionapp#az-functionapp-deploy', read: READ2,
    check(a) {
      const p = posOf(a, AZ_VF);
      const l = p.join(' ');
      if (/^(webapp|functionapp) deploy\b/.test(l)) return valF(a, '--slot', '-s') !== undefined ? night(`az ${p[0]} deploy to a slot (a slot name does not prove it is not live)`) : prod(`az ${p[0]} deploy`);
      if (/^(webapp up|webapp delete|functionapp delete|webapp deployment slot swap|functionapp deployment slot swap|functionapp deployment source config-zip|webapp deployment source config-zip|containerapp up|containerapp update|staticwebapp create|staticwebapp delete)\b/.test(l)) return prod(`az ${p.slice(0, 3).join(' ')}`);
      if (p[0] === undefined || p.some((w) => AZ_READ.has(w))) return SAFE;
      return null;
    } },
  { tool: 'Azure Developer CLI', progs: ['azd'], src: 'https://learn.microsoft.com/en-us/azure/developer/azure-developer-cli/reference', read: READ,
    check(a) {
      const s = posOf(a, ['--cwd', '-C', '-e', '--environment', '--output', '-o'])[0];
      if (['up', 'deploy', 'provision', 'down'].includes(s)) return hasF(a, '--preview') ? SAFE : prod(`azd ${s} changes the Azure environment`);
      return s === undefined || ['init', 'env', 'show', 'config', 'auth', 'version', 'template', 'monitor', 'package', 'restore', 'completion', 'infra', 'help', 'build'].includes(s) ? SAFE : null;
    } },
  { tool: 'Azure Functions Core Tools', progs: ['func'], src: 'https://learn.microsoft.com/en-us/azure/azure-functions/functions-core-tools-reference', read: READ,
    check(a) {
      const p = posOf(a, ['--slot', '--language', '--worker-runtime', '--template', '--name', '-n', '--port', '-p']);
      if (p.slice(0, 3).join(' ') === 'azure functionapp publish') return valF(a, '--slot') !== undefined ? night('func publish to a slot') : prod('func azure functionapp publish');
      if (p[0] === undefined || ['start', 'new', 'init', 'templates', 'extensions', 'pack', 'settings', 'host', 'help', 'kubernetes'].includes(p[0]) && p[0] !== 'kubernetes') return SAFE;
      if (p[0] === 'azure' && p[1] === 'functionapp' && ['logstream', 'list-functions', 'fetch-app-settings', 'fetch'].includes(p[2])) return SAFE;
      return null;
    } },
  { tool: 'Azure Static Web Apps CLI', progs: ['swa'], src: 'https://azure.github.io/static-web-apps-cli/docs/cli/swa-deploy/', read: READ,
    check(a) {
      const s = posOf(a, ['--env', '--app-location', '--output-location', '--api-location', '-d', '--deployment-token', '--app-name', '-n'])[0];
      if (s === 'deploy') return valF(a, '--env') === 'production' ? prod('swa deploy --env production') : SAFE;
      return s === undefined || ['start', 'init', 'login', 'build', 'db', 'help'].includes(s) ? SAFE : null;
    } },
  { tool: 'kubectl', progs: ['kubectl'], src: 'https://kubernetes.io/docs/reference/kubectl/generated/kubectl_apply/ ; https://kubernetes.io/docs/reference/kubectl/kubectl/ (global flags)', read: READ2,
    // only apply was read; the other changing verbs come from general knowledge. The cluster is the current context,
    // not in the command.
    check(a) {
      const dry = valF(a, '--dry-run');
      if (dry !== undefined && dry !== 'none') return SAFE;
      const p = posOf(a, KUBE_VF);
      if (p[0] === 'apply') return prod('kubectl apply changes the cluster of the current context');
      if (['delete', 'patch', 'replace', 'scale', 'create', 'edit', 'drain', 'cordon', 'uncordon', 'set', 'label', 'annotate', 'taint', 'autoscale', 'expose', 'run'].includes(p[0]) || (p[0] === 'rollout' && ['restart', 'undo', 'pause', 'resume'].includes(p[1]))) return unv(`kubectl ${p[0]} changes the cluster`);
      if (p[0] === undefined || ['get', 'describe', 'logs', 'top', 'explain', 'api-resources', 'api-versions', 'cluster-info', 'config', 'version', 'diff', 'port-forward', 'auth', 'wait', 'events', 'proxy', 'kustomize', 'completion', 'plugin', 'help', 'options'].includes(p[0]) || (p[0] === 'rollout' && ['status', 'history'].includes(p[1]))) return SAFE;
      return null;
    } },
  { tool: 'Helm', progs: ['helm'], src: 'https://helm.sh/docs/helm/helm_upgrade/ (and helm_install, helm_rollback) ; https://helm.sh/docs/helm/helm/ (global flags)', read: READ2,
    check(a) {
      const s = posOf(a, ['-f', '--values', '--set', '--set-string', '--set-file', '-n', '--namespace', '--version', '--kube-context', '--kubeconfig', '--timeout', '--repo', '--registry-config', '--repository-config', '--repository-cache', '--kube-apiserver', '--kube-token', '--kube-as-user', '--burst-limit'])[0];
      if (['upgrade', 'install', 'rollback', 'uninstall', 'delete'].includes(s)) {
        const dry = valF(a, '--dry-run');
        if (dry !== undefined && dry !== 'none') return SAFE;
        if (s === 'uninstall' || s === 'delete') return unv(`helm ${s} removes a release`);
        return prod(`helm ${s} changes a release`);
      }
      return s === undefined || ['template', 'lint', 'list', 'ls', 'status', 'history', 'get', 'show', 'inspect', 'search', 'repo', 'dependency', 'dep', 'package', 'pull', 'fetch', 'version', 'env', 'plugin', 'completion', 'create', 'verify', 'registry', 'help'].includes(s) ? SAFE : null;
    } },
  { tool: 'Terraform', progs: ['terraform', 'tofu'], src: 'https://developer.hashicorp.com/terraform/cli/commands/apply (and /destroy)', read: READ,
    // import, state rm|mv|push, taint and workspace were not read
    check(a) {
      const p = posOf(a.filter((x) => !x.startsWith('-chdir')), ['-var', '-var-file', '-target', '-out', '-state', '-parallelism']);
      if (p[0] === 'apply' || p[0] === 'destroy') return prod(`terraform ${p[0]} changes the infrastructure it is pointed at`);
      if (p[0] === 'import' || p[0] === 'taint' || p[0] === 'untaint' || (p[0] === 'state' && ['rm', 'mv', 'push', 'replace-provider'].includes(p[1])) || (p[0] === 'workspace' && p[1] === 'delete')) return unv(`terraform ${p.slice(0, 2).join(' ')} changes state`);
      if (p[0] === undefined || ['plan', 'init', 'validate', 'fmt', 'show', 'output', 'providers', 'version', 'graph', 'console', 'get', 'login', 'logout', 'metadata', 'modules', 'help'].includes(p[0]) || (p[0] === 'state' && ['list', 'show', 'pull'].includes(p[1])) || (p[0] === 'workspace' && ['list', 'show', 'select', 'new'].includes(p[1]))) return SAFE;
      return null;
    } },
  { tool: 'Pulumi', progs: ['pulumi'], src: 'https://www.pulumi.com/docs/iac/cli/commands/pulumi_up/', read: READ,
    check(a) {
      const p = posOf(a, ['-s', '--stack', '-C', '--cwd', '-m', '--message', '-t', '--target']);
      const s = p[0];
      if (s === 'up' || s === 'update') return prod('pulumi up changes the stack');
      if (['destroy', 'refresh', 'import', 'cancel', 'watch'].includes(s)) return unv(`pulumi ${s} changes the stack`);
      if (s === undefined || ['preview', 'pre', 'config', 'login', 'logout', 'whoami', 'version', 'about', 'plugin', 'logs', 'new', 'convert', 'help', 'install', 'gen-completion'].includes(s) || (s === 'stack' && (p[1] === undefined || ['ls', 'output', 'select', 'init', 'history', 'graph', 'export', 'tag'].includes(p[1])))) return SAFE;
      return null;
    } },
  { tool: 'npm', progs: ['npm'], src: 'https://docs.npmjs.com/cli/v11/commands/npm-publish ; https://docs.npmjs.com/cli/v11/using-npm/config (--prefix, --workspace)', read: READ2,
    check(a) {
      const s = posOf(a, ['--workspace', '-w', '--tag', '--access', '--registry', '--otp', '--prefix', '-C', '--userconfig', '--cache', '--loglevel', '--scope', '--include', '--omit'])[0];
      if (s === 'publish') return hasF(a, '--dry-run') ? SAFE : prod('npm publish publishes the package to the registry');
      if (s === 'unpublish' || s === 'deprecate' || s === 'undeprecate') return unv(`npm ${s} changes a published package`);
      return s === undefined || NPM_SAFE.has(s) ? SAFE : null;
    } },
  { tool: 'pnpm', progs: ['pnpm'], src: 'https://pnpm.io/cli/publish ; https://pnpm.io/cli/deploy ("files of the deployed package are copied to the target directory": local)', read: READ2,
    check(a, env) {
      const s = posOf(a, ['--filter', '-F', '-C', '--dir', '--tag', '--access', '--registry', '--otp', '--workspace-dir', '--reporter', '--loglevel'])[0];
      if (s === 'publish') return hasF(a, '--dry-run') ? SAFE : prod('pnpm publish publishes the package to the registry');
      if (s === undefined || PNPM_SAFE.has(s)) return SAFE;
      // `pnpm build` runs the script (read overnight); with no package.json to tell, a word without an effect word passes
      const sc = env.scripts(); return sc ? (Object.hasOwn(sc, s) ? SAFE : null) : posOf(a).slice(0, 3).some(effectIn) ? null : SAFE;
    } },
  { tool: 'Yarn', progs: ['yarn'], src: 'https://yarnpkg.com/cli/npm/publish ; https://classic.yarnpkg.com/en/docs/cli/publish ; https://yarnpkg.com/cli/workspace ; https://yarnpkg.com/cli/workspaces/foreach', read: READ2,
    check(a, env) {
      const p = posOf(a, ['--tag', '--access', '--otp', '--new-version', '--cwd']);
      if (p[0] === 'npm' && p[1] === 'publish') return hasF(a, '-n', '--dry-run') ? SAFE : prod('yarn npm publish publishes the package');
      if (p[0] === 'npm') return ['info', 'whoami', 'login', 'logout', 'audit'].includes(p[1]) ? SAFE : null;
      if (p[0] === 'publish') return prod('yarn publish publishes the package');
      if (p[0] === 'workspaces') return p[1] === 'list' ? SAFE : null; // foreach is unwrapped before the table
      if (p[0] === undefined || YARN_SAFE.has(p[0])) return SAFE;
      const sc = env.scripts(); return sc ? (Object.hasOwn(sc, p[0]) ? SAFE : null) : p.slice(0, 3).some(effectIn) ? null : SAFE;
    } },
  { tool: 'PyPI (twine)', progs: ['twine'], src: 'https://twine.readthedocs.io/en/stable/ ; python -m <module> runs the module as the program: https://docs.python.org/3/using/cmdline.html#cmdoption-m', read: READ2,
    check(a) {
      if (a[0] !== 'upload') return a[0] === 'check' || a[0] === undefined || a[0] === '--version' || a[0] === '--help' ? SAFE : null;
      const testIdx = /testpypi/i.test(valF(a, '-r', '--repository') || '') || /test\.pypi\.org/.test(valF(a, '--repository-url') || '');
      return testIdx ? night('twine upload to the test index is still an upload') : prod('twine upload publishes to PyPI');
    } },
  { tool: 'PyPI (uv)', progs: ['uv'], src: 'https://docs.astral.sh/uv/guides/package/ ; https://docs.astral.sh/uv/reference/cli/', read: READ,
    check(a) {
      const s = posOf(a, ['--python', '-p', '--directory', '--project', '--index', '--publish-url', '--package', '--with', '--group', '--extra'])[0];
      if (s !== 'publish') return s === undefined || ['run', 'sync', 'lock', 'add', 'remove', 'pip', 'venv', 'python', 'tool', 'init', 'build', 'tree', 'export', 'version', 'cache', 'self', 'format', 'help', 'generate-shell-completion'].includes(s) ? SAFE : null;
      if (hasF(a, '--dry-run')) return SAFE;
      return /test/i.test(`${valF(a, '--index') || ''} ${valF(a, '--publish-url') || ''}`) ? night('uv publish to a test index is still an upload') : prod('uv publish publishes to PyPI');
    } },
  { tool: 'Cargo', progs: ['cargo'], src: 'https://doc.rust-lang.org/cargo/commands/cargo-publish.html', read: READ,
    check(a) {
      const s = posOf(a, ['-p', '--package', '--registry', '--token', '--target', '-j', '--jobs', '--manifest-path', '--features', '-F', '--bin', '--example', '--test', '--bench', '-Z', '--config', '--color', '--target-dir', '--profile'])[0];
      if (s === 'publish') return hasF(a, '--dry-run', '-n') ? SAFE : prod('cargo publish publishes the crate');
      if (s === 'yank' || s === 'owner') return unv(`cargo ${s} changes a published crate`);
      return s === undefined || s.startsWith('+') || CARGO_SAFE.has(s) ? SAFE : null;
    } },
  { tool: 'Docker', progs: ['docker', 'podman'], src: 'https://docs.docker.com/reference/cli/docker/image/push/ ; https://docs.docker.com/reference/cli/docker/buildx/build/ ; https://docs.docker.com/reference/cli/docker/stack/deploy/ ; https://docs.docker.com/reference/cli/docker/service/update/ ; https://docs.docker.com/reference/cli/docker/ (-H, --context)', read: READ2,
    // A push to a registry on this machine (localhost:5000/…) is not a publish. Another push is: a registry used only
    // for development needs a notProduction pattern. compose push and manifest push were not read.
    check(a, env) {
      const p = posOf(a, ['-t', '--tag', '-f', '--file', '--platform', '--build-arg', '-o', '--output', '--target', '--cache-from', '--cache-to', '--label', '--secret', '-c', '--context', '-H', '--host', '--config', '-l', '--log-level', '-e', '--env', '-v', '--volume', '-p', '--publish', '--name', '-w', '--workdir', '--network', '--compose-file', '--image', '-u', '--user', '--entrypoint', '--env-file', '--profile', '--project-name']);
      let lead = 0; while (lead < a.length && a[lead].startsWith('-')) { if (['-H', '--host', '-c', '--context', '--config', '-l', '--log-level', '--tlscacert', '--tlscert', '--tlskey'].includes(a[lead])) lead++; lead++; }
      const host = valF(a, '-H', '--host') ?? valF(a.slice(0, lead), '-c', '--context') ?? env.assign('DOCKER_HOST') ?? env.assign('DOCKER_CONTEXT');
      const [s0, s1] = p;
      if (s0 === 'stack' && ['deploy', 'up', 'rm', 'remove', 'down'].includes(s1)) return prod(`docker stack ${s1} changes the swarm's running services`);
      if (s0 === 'service' && ['create', 'update', 'rm', 'remove', 'scale', 'rollback'].includes(s1)) return prod(`docker service ${s1} changes a running swarm service`);
      if (s0 === 'push' || (s0 === 'image' && s1 === 'push')) {
        const ref = s0 === 'push' ? s1 : p[2];
        return ref && /^(localhost|127\.0\.0\.1|\[::1\]|host\.docker\.internal)(:\d+)?\//.test(ref) ? SAFE : prod('docker push publishes an image to a registry');
      }
      if ((s0 === 'buildx' && ['build', 'bake'].includes(s1)) || s0 === 'build') return hasF(a, '--push') || /type=registry/.test(valF(a, '--output', '-o') || '') ? prod(`docker ${s0} --push publishes the image`) : host && !LOCAL_DOCKER.test(host) ? unv(`docker on ${host}, another machine`) : SAFE;
      if ((s0 === 'compose' && p.includes('push')) || (s0 === 'manifest' && s1 === 'push')) return unv(`docker ${s0} push publishes images`);
      if (host && !LOCAL_DOCKER.test(host)) return unv(`docker on ${host}: the command runs on another machine`);
      if (s0 === undefined || DOCKER_SAFE.has(s0) || (s0 === 'compose' && (s1 === undefined || COMPOSE_SAFE.has(s1))) || (s0 === 'buildx' && ['ls', 'create', 'use', 'inspect', 'prune', 'rm', 'stop', 'du', 'version', 'imagetools'].includes(s1))
        || (s0 === 'image' && ['ls', 'inspect', 'rm', 'prune', 'pull', 'build', 'tag', 'history', 'save', 'load', 'import'].includes(s1)) || (s0 === 'context' && ['ls', 'show', 'inspect'].includes(s1)) || (s0 === 'manifest' && s1 === 'inspect')) return SAFE;
      return null;
    } },
  { tool: 'GitHub CLI', progs: ['gh'], src: 'https://cli.github.com/manual/gh_pr_merge (and gh_release_create, gh_workflow_run, gh_api)', read: READ2,
    check(a) {
      const p = posOf(a, ['-R', '--repo', '-X', '--method', '-f', '-F', '--field', '--raw-field', '--input', '-H', '--header', '-t', '--title', '-n', '--notes', '-b', '--body', '-m', '--match-head-commit', '--subject', '--target', '-r', '--ref', '--jq', '-q', '--template', '-B', '--base', '--head', '-L', '--limit', '-s', '--state', '-a', '--assignee', '-l', '--label', '--json', '-w', '--workflow', '--branch', '--author', '--search', '-p', '--project', '--milestone', '--reviewer', '--body-file', '-F', '--notes-file', '--job', '--attempt', '-e', '--exit-status', '-i', '--interval']);
      if (p[0] === 'pr' && p[1] === 'merge') return prod('gh pr merge merges into the base branch');
      if (p[0] === 'release' && p[1] === 'create') return hasF(a, '--draft', '-d') ? SAFE : prod('gh release create publishes a release');
      if (p[0] === 'workflow' && p[1] === 'run') return prod('gh workflow run can start any workflow, a deploy among them');
      if (p[0] === 'api') {
        const m = valF(a, '-X', '--method');
        if (m !== undefined) return m.toUpperCase() === 'GET' ? SAFE : prod(`gh api ${m.toUpperCase()} writes to GitHub`);
        if (p[1] === 'graphql') { // a GraphQL query is sent as a POST but only reads; a mutation writes (verify-g4 N8)
          const q = valF(a, '-f', '--raw-field', '-F', '--field');
          const query = a.map((x, k) => (/^(-f|-F|--field|--raw-field)$/.test(x) ? a[k + 1] : /^(-f|-F)query=/.test(x) ? x.slice(2) : /^--(raw-)?field=query=/.test(x) ? x.replace(/^--(raw-)?field=/, '') : null)).filter((x) => x && /^query=/.test(x)).map((x) => x.slice(6)).join(' ');
          if (query && !/\bmutation\b/.test(query) && !/^@/.test(query)) return SAFE;
          return q === undefined && !hasF(a, '--input') ? SAFE : prod('gh api graphql with a mutation (or a query file) writes to GitHub');
        }
        return hasF(a, '-f', '-F', '--field', '--raw-field', '--input') ? prod('gh api with fields sends a POST') : SAFE;
      }
      if ((p[0] === 'release' && ['edit', 'delete', 'upload', 'delete-asset'].includes(p[1])) || (['secret', 'variable'].includes(p[0]) && ['set', 'delete', 'remove'].includes(p[1])) || (p[0] === 'repo' && ['delete', 'edit', 'rename', 'archive'].includes(p[1]))) return unv(`gh ${p[0]} ${p[1]}`);
      if (p[0] === undefined || (Object.hasOwn(GH_SAFE, p[0]) && (GH_SAFE[p[0]] === null || p[1] === undefined || GH_SAFE[p[0]].has(p[1]))) || (['secret', 'variable'].includes(p[0]) && p[1] === 'list')) return SAFE;
      return null;
    } },
  { tool: 'Supabase CLI', progs: ['supabase'], src: 'https://supabase.com/docs/reference/cli/supabase-db-push', read: READ,
    // The meaning of `db push` changed between versions: v3 pushes to the local database unless --remote; an older CLI
    // pushes to the linked project (assumption). So a bare `db push` counts as production unless --local or --dry-run.
    check(a) {
      const p = posOf(a, ['--db-url', '--project-ref', '-p', '--password', '--workdir', '--schema', '-s', '--file', '-f', '--lang', '--output', '-o']);
      const [s0, s1] = p;
      if (s0 === 'db' && s1 === 'push') return hasF(a, '--dry-run', '--local') ? SAFE : prod('supabase db push reaches the linked project unless --local (older CLIs push there by default)');
      if (s0 === 'db' && s1 === 'reset') return remoteFlag(a) ? prod('supabase db reset on the remote database drops every user schema') : SAFE;
      if (s0 === 'migration' && ['up', 'repair'].includes(s1)) return remoteFlag(a) ? prod(`supabase migration ${s1} on the remote database`) : SAFE;
      if ((s0 === 'functions' && s1 === 'deploy') || (s0 === 'secrets' && ['set', 'unset'].includes(s1)) || (s0 === 'config' && s1 === 'push')) return prod(`supabase ${s0} ${s1} changes the linked project`);
      if (s0 === undefined || ['start', 'stop', 'status', 'gen', 'init', 'login', 'logout', 'link', 'unlink', 'inspect', 'test', 'services', 'help', 'completion', 'bootstrap', 'orgs', 'projects', 'snippets', 'sso', 'encryption'].includes(s0) && !(['projects', 'orgs'].includes(s0) && ['create', 'delete'].includes(s1))) return SAFE;
      if ((s0 === 'db' && ['diff', 'dump', 'lint', 'start', 'pull'].includes(s1)) || (s0 === 'migration' && ['list', 'new', 'squash', 'fetch'].includes(s1)) || (s0 === 'functions' && ['new', 'serve', 'download', 'list'].includes(s1)) || (s0 === 'secrets' && s1 === 'list') || (s0 === 'storage' && s1 === 'ls')) return SAFE;
      return null;
    } },
  { tool: 'Prisma', progs: ['prisma'], src: 'https://www.prisma.io/docs/orm/reference/prisma-cli-reference', read: READ,
    // the database comes from the Prisma config or the environment, not the command
    check(a) {
      const [s0, s1] = posOf(a, ['--schema', '--url', '--file', '--name', '--from-url', '--to-url', '--from-schema-datamodel', '--to-schema-datamodel', '--port', '-p', '--browser']);
      if (s0 === 'migrate' && s1 === 'deploy') return prod('prisma migrate deploy applies migrations to the configured database ("primarily used in non-development environments")');
      if ((s0 === 'db' && (s1 === 'push' || s1 === 'execute')) || (s0 === 'migrate' && s1 === 'reset')) return night(`prisma ${s0} ${s1} changes whatever database it is pointed at`);
      if (s0 === undefined || ['generate', 'studio', 'format', 'validate', 'init', 'version', 'debug', 'help'].includes(s0) || (s0 === 'migrate' && ['dev', 'status', 'diff'].includes(s1)) || (s0 === 'db' && ['pull', 'seed'].includes(s1))) return SAFE;
      return null;
    } },
  { tool: 'WP-CLI', progs: ['wp'], src: 'https://make.wordpress.org/cli/handbook/guides/running-commands-remotely/ ; https://make.wordpress.org/cli/handbook/references/config/', read: READ,
    // Every wp command runs on the local site unless --ssh, --http, an @alias or wp-cli.yml ssh: send it elsewhere
    check(a, env) {
      const ssh = valF(a, '--ssh');
      if (ssh !== undefined) return /^(docker|docker-compose|docker-compose-run|vagrant):/.test(ssh) ? SAFE : prod(`wp --ssh runs on ${ssh || 'a remote site'}`);
      if (hasF(a, '--http')) return prod('wp --http runs on a remote site');
      if (a.some((x) => /^@[\w.-]+$/.test(x))) return prod(`wp ${a.find((x) => /^@/.test(x))} runs on a remote site`);
      if (env.wpConfigSsh()) return prod('wp-cli.yml sets ssh:, so every wp command runs on the remote site');
      return SAFE;
    } },
  { tool: 'Serverless Framework', progs: ['serverless', 'sls'], src: 'https://www.serverless.com/framework/docs/providers/aws/cli-reference/deploy ("The sls deploy command deploys your entire service"; sls is the short name used there) ; /remove ("will remove the deployed service")', read: READ2,
    check(a) {
      const s = posOf(a, ['--stage', '-s', '--region', '-r', '--config', '-c', '--function', '-f', '--aws-profile', '--param', '--org', '--app', '--path', '-p', '--data', '-d', '--timestamp', '-t'])[0];
      if (s === 'deploy') return hasF(a, '--noDeploy', '--no-deploy') ? SAFE : prod('serverless deploy deploys the service');
      if (s === 'remove' || s === 'rollback') return prod(`serverless ${s} changes the deployed service`);
      return s === undefined || ['package', 'print', 'info', 'offline', 'logs', 'metrics', 'login', 'logout', 'plugin', 'create', 'doctor', 'help', 'support', 'usage', 'config'].includes(s) || (s === 'invoke' && posOf(a)[1] === 'local') ? SAFE : null;
    } },
  { tool: 'Changesets', progs: ['changeset', 'changesets'], src: 'https://github.com/changesets/changesets/blob/main/docs/guide/cli.md ("publishes changes to npm and creates git tags")', read: READ2,
    check(a) {
      const s = posOf(a, ['--since', '--tag', '--otp', '--snapshot'])[0];
      if (s === 'publish') return prod('changeset publish publishes every changed package to npm');
      return s === undefined || ['add', 'version', 'status', 'init', 'pre', 'tag'].includes(s) ? SAFE : null;
    } },
  // Overnight only (not confirmed against each tool's docs): tools that publish or sync to another machine whatever
  // their words say (verify-g4 N5). By day they get no question.
  { tool: 'Release and sync tools', progs: ['surge', 'gh-pages', 'semantic-release', 'release-it', 'np', 'rclone', 's3cmd', 'gsutil', 'argocd', 'doctl', 'eas', 'ansible-playbook', 'kamal', 'cap', 'mina'], src: 'unverified (overnight only)', read: READ2,
    check(a, env) {
      const p = posOf(a, ['--config', '-c', '-i', '--inventory', '--branch', '--profile', '-o', '--output', '--context', '-l', '--limit', '-e', '--extra-vars']);
      const help = a.some((x) => ['--help', '-h', '--version', '-v', '-V'].includes(x));
      if (help) return SAFE;
      const pr = env.prog;
      if (['semantic-release', 'release-it', 'np'].includes(pr)) return hasF(a, '--dry-run', '-d', '--preview') ? SAFE : unv(`${pr} publishes a release`);
      if (pr === 'ansible-playbook') return hasF(a, '--check', '-C', '--syntax-check', '--list-tasks', '--list-hosts', '--list-tags') ? SAFE : unv('ansible-playbook changes the hosts in its inventory');
      if (pr === 'surge') return ['login', 'logout', 'whoami', 'list', 'help'].includes(p[0]) ? SAFE : unv('surge publishes a folder to a live domain');
      if (pr === 'gh-pages') return unv('gh-pages pushes a folder to the branch GitHub Pages serves');
      if (pr === 'rclone') return ['sync', 'copy', 'move', 'delete', 'purge', 'deletefile', 'copyto', 'moveto', 'rmdir', 'rmdirs', 'mkdir', 'bisync', 'dedupe', 'touch', 'rcat', 'copyurl', 'link', 'settier'].includes(p[0]) ? unv(`rclone ${p[0]} changes a remote`) : ['ls', 'lsd', 'lsl', 'lsf', 'lsjson', 'config', 'version', 'check', 'size', 'cat', 'tree', 'about', 'listremotes', 'help'].includes(p[0]) ? SAFE : null;
      if (pr === 's3cmd') return ['ls', 'la', 'info', 'get', 'du', '--configure'].includes(p[0]) ? SAFE : unv(`s3cmd ${p[0] || ''} changes a bucket`);
      if (pr === 'gsutil') { const q = p.filter((x) => x !== '-m'); return ['ls', 'cat', 'du', 'stat', 'version', 'help', 'hash'].includes(q[0]) ? SAFE : ['cp', 'rsync', 'mv'].includes(q[0]) && !/^gs:\/\//.test(q[q.length - 1] || '') ? SAFE : unv(`gsutil ${q[0] || ''} changes a bucket`); }
      if (pr === 'argocd') return ['list', 'get', 'diff', 'history', 'manifests', 'resources', 'logs'].includes(p[1]) || ['version', 'login', 'logout', 'context', 'account'].includes(p[0]) ? SAFE : unv(`argocd ${p.slice(0, 2).join(' ')} changes a cluster`);
      if (pr === 'doctl') return p.some((w) => /^(list|get|ls)$/.test(w)) || ['auth', 'version', 'account'].includes(p[0]) ? SAFE : unv(`doctl ${p.slice(0, 3).join(' ')} changes a DigitalOcean resource`);
      if (pr === 'eas') return ['update', 'submit', 'deploy'].includes(p[0].split(':')[0]) ? unv(`eas ${p[0]} publishes to users or stores`) : ['build', 'login', 'logout', 'whoami', 'config', 'diagnostics', 'init', 'project:info', 'build:list', 'build:view'].includes(p[0]) ? SAFE : null;
      return unv(`${pr} deploys to the servers in its configuration`);
    } },
];
export const TABLE_PROGS = new Set(PRODUCTION_TABLE.flatMap((r) => r.progs));
