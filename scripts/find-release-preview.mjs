import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

export function matchesSource(source, tree, head) {
  return source?.tree === tree && source?.head === head;
}

export function findPreview(repository, commit) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^[a-f0-9]{40}$/.test(commit)) {
    throw new Error('Invalid repository or commit');
  }
  const gh = args => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const api = path => JSON.parse(gh(['api', `repos/${repository}${path}`]));
  const tree = execFileSync('git', ['rev-parse', `${commit}^{tree}`], { encoding: 'utf8' }).trim();
  // GitHub records the resulting merge/squash commit on the merged PR.
  const prs = api(`/commits/${commit}/pulls?per_page=100`);
  for (const pr of prs) {
    if (!pr.merged_at || pr.merge_commit_sha !== commit || pr.base.ref !== 'main' ||
        pr.head.repo?.full_name !== repository) continue;
    const runs = api(`/actions/workflows/release.yml/runs?event=pull_request&status=success&head_sha=${pr.head.sha}&per_page=100`).workflow_runs;
    for (const run of runs) {
      if (!run.pull_requests?.some(item => item.number === pr.number) ||
          run.head_repository?.full_name !== repository) continue;
      const artifacts = api(`/actions/runs/${run.id}/artifacts?per_page=100`).artifacts;
      if (!['release-source', 'windows-release', 'szhimatar-mac-build'].every(
        name => artifacts.some(a => a.name === name && !a.expired))) continue;
      const dir = mkdtempSync(join(tmpdir(), 'szhimatar-source-'));
      try {
        const download = spawnSync('gh', ['run', 'download', String(run.id), '--repo', repository,
          '--name', 'release-source', '--dir', dir], { encoding: 'utf8' });
        if (download.status !== 0) continue;
        const source = JSON.parse(readFileSync(join(dir, 'source.json'), 'utf8'));
        if (matchesSource(source, tree, pr.head.sha)) return String(run.id);
      } catch {
        // Missing or invalid provenance must never authorize reuse.
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }
  return '';
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(findPreview(process.env.GITHUB_REPOSITORY, process.argv[2]));
  } catch (error) {
    console.error(`Preview lookup unavailable; rebuilding: ${error.message}`);
    console.log('');
  }
}
