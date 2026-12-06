// Merge-when-green: the decision and the orchestration behind .github/workflows/merge-when-green.yml.
// Runs from the default branch only and never checks out or executes pull-request code. REVIEW.md explains the
// process for people.
//
// A pull request is queued by default when its author is trusted (Ion, the cc worker's app, or anyone with write
// access); others join with `/merge-when-green`. It is put in GitHub's merge queue once it is green, nobody requests
// changes, and either a maintainer approved its head or Ion approved its head and it is not high risk.

const LABEL = 'merge-when-green'
const HOLD = 'hold'
const COMMAND = '/merge-when-green'
const CANCEL_COMMAND = '/merge-cancel'
const STATUS_MARKER = '<!-- merge-when-green-status -->'
const REVIEW_MARKER = '<!-- ion-review -->'
const REVIEWER = 'ion-lion'
const WRITE_ROLES = new Set(['admin', 'maintain', 'write'])
const PASSING = new Set(['success', 'skipped', 'neutral'])
// Agents may author and (Ion) review; their GitHub approvals never count as a maintainer's.
const AGENT_ACCOUNTS = new Set(['ion-lion', 'ericvicenti-agent[bot]'])
const TRUSTED_AGENTS = AGENT_ACCOUNTS
const isAgent = (user) => user.type === 'Bot' || AGENT_ACCOUNTS.has(String(user.login).toLowerCase())
const MAX_LINES = 20000
// The factory is autonomous (Eric, 2026-12-06): only changes that could weaken this gate, break signing and shipping,
// leak keys, or bring in new third-party code wait for a maintainer (REVIEW.md, "High-risk paths").
const HIGH_RISK = [
  /^\.github\//,
  /^REVIEW\.md$/,
  /^tools\/(clipper-deploy\.py|install-clipper-ci\.sh|testflight)/,
  /^(package\.json|bun\.lock)$/,
  /^src\/crypto\//,
]
const RISK_ORDER = {low: 0, medium: 1, high: 2}

/** Why a set of changed files is high risk by path or size; empty when it is not. */
function pathRisk(files) {
  const reasons = []
  const risky = files.filter((f) => HIGH_RISK.some((re) => re.test(f.filename) || (f.previous_filename && re.test(f.previous_filename))))
  if (risky.length) reasons.push(`touches ${risky.slice(0, 5).map((f) => `\`${f.filename}\``).join(', ')}${risky.length > 5 ? ` and ${risky.length - 5} more` : ''}`)
  const lines = files.reduce((n, f) => n + (f.additions || 0) + (f.deletions || 0), 0)
  if (lines > MAX_LINES) reasons.push(`changes ${lines} lines (more than ${MAX_LINES})`)
  return reasons
}

/** The newest verdict comment from Ion: {verdict, head, risk, url} or null. */
function ionReview(comments) {
  const mine = comments
    .filter((c) => c.user && c.user.login.toLowerCase() === REVIEWER && (c.body || '').includes(REVIEW_MARKER))
    .sort((a, b) => a.id - b.id)
  const last = mine[mine.length - 1]
  if (!last) return null
  const body = last.body
  const verdict = /\*\*Ion review:\s*(approve|changes)\*\*/i.exec(body)
  const head = /^Head:\s*`?([0-9a-f]{40})`?/im.exec(body)
  const risk = /^Risk:\s*(low|medium|high)\b/im.exec(body)
  return {
    verdict: verdict ? verdict[1].toLowerCase() : 'unreadable',
    head: head ? head[1] : '',
    risk: risk ? risk[1].toLowerCase() : 'high',
    url: last.html_url,
  }
}

/**
 * Decides whether a pull request may enter the merge queue now. Pure: every input is passed in.
 * Returns `{ok: true, approvers, via}` or `{ok: false, reasons, needsMaintainer}`.
 */
function decide({pr, reviews, permissionByLogin, checkRuns, workflowRuns, files, comments, authorTrusted}) {
  const reasons = []
  const head = pr.head.sha
  if (pr.state !== 'open') reasons.push('the pull request is not open')
  if (pr.draft) reasons.push('the pull request is a draft')
  if (pr.mergeable === false) reasons.push('the pull request has merge conflicts')
  if (pr.mergeable == null) reasons.push('GitHub has not finished computing mergeability')

  // The latest decisive review per person; plain comments do not change a decision.
  const latest = new Map()
  for (const review of [...reviews].sort((a, b) => a.id - b.id)) {
    if (!review.user || review.state === 'COMMENTED' || review.state === 'PENDING') continue
    latest.set(review.user.login, review)
  }
  const maintainers = []
  for (const [login, review] of latest) {
    if (!WRITE_ROLES.has(permissionByLogin[login]) || isAgent(review.user)) continue
    if (review.state === 'CHANGES_REQUESTED') reasons.push(`@${login} requested changes`)
    if (review.state === 'APPROVED' && review.commit_id === head && login !== pr.user.login) maintainers.push(login)
  }

  let via = 'maintainer'
  let needsMaintainer = false
  if (!maintainers.length) {
    via = 'ion'
    const risk = pathRisk(files)
    const ion = ionReview(comments)
    if (!authorTrusted) {
      reasons.push(`a maintainer must approve the current head (@${pr.user.login} is not a trusted author)`)
      needsMaintainer = true
    } else if (!ion || ion.head !== head) {
      reasons.push(`Ion has not reviewed the current head ${head.slice(0, 7)} yet${ion ? ` (its last review was of ${ion.head.slice(0, 7) || 'an unreadable head'})` : ''}`)
    } else if (ion.verdict !== 'approve') {
      reasons.push(`Ion requested changes: ${ion.url}`)
    } else if (risk.length || ion.risk === 'high') {
      const why = ion.risk === 'high' ? ['Ion rated it high risk', ...risk] : risk
      reasons.push(`high risk (${why.join('; ')}): a maintainer must approve the current head`)
      needsMaintainer = true
    }
  }

  // The newest check run per name, so a re-run replaces the attempt it retried.
  const newest = new Map()
  for (const run of [...checkRuns].sort((a, b) => a.id - b.id)) newest.set(run.name, run)
  const runs = [...newest.values()]
  const pending = runs.filter((run) => run.status !== 'completed')
  const failed = runs.filter((run) => run.status === 'completed' && !PASSING.has(run.conclusion))
  if (!runs.some((run) => run.conclusion === 'success')) reasons.push('no check has passed yet')
  if (pending.length) reasons.push(`still running: ${pending.map((run) => run.name).join(', ')}`)
  if (failed.length) reasons.push(`failed: ${failed.map((run) => `${run.name} (${run.conclusion})`).join(', ')}`)
  const unfinishedWorkflows = workflowRuns.filter((run) => run.status !== 'completed')
  if (unfinishedWorkflows.length && !pending.length) {
    reasons.push(`workflows still starting: ${unfinishedWorkflows.map((run) => run.name).join(', ')}`)
  }

  if (reasons.length) return {ok: false, reasons, needsMaintainer}
  return {ok: true, approvers: via === 'ion' ? [REVIEWER] : maintainers, via}
}

/** Entry point called by actions/github-script. */
async function run({github, context, core, mergeToken}) {
  const {owner, repo} = context.repo

  async function asMerger(query, variables) {
    const response = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: {authorization: `Bearer ${mergeToken}`, 'content-type': 'application/json'},
      body: JSON.stringify({query, variables}),
    })
    const json = await response.json()
    if (!response.ok || json.errors) throw new Error(`GraphQL: ${JSON.stringify(json.errors || json).slice(0, 300)}`)
    return json.data
  }
  /** Adds the pull request to GitHub's merge queue; merges directly where the branch has no queue. */
  async function enqueue(pr) {
    if (!mergeToken) throw new Error('MERGE_QUEUE_TOKEN is not set')
    try {
      await asMerger(
        'mutation($id: ID!, $head: GitObjectID!) { enqueuePullRequest(input: {pullRequestId: $id, expectedHeadOid: $head}) { mergeQueueEntry { position } } }',
        {id: pr.node_id, head: pr.head.sha},
      )
      return 'queue'
    } catch (error) {
      if (/already/i.test(error.message)) return 'queue'
      if (!/merge queue/i.test(error.message)) throw error
      const response = await fetch(`https://api.github.com/repos/${owner}/${repo}/pulls/${pr.number}/merge`, {
        method: 'PUT',
        headers: {authorization: `Bearer ${mergeToken}`, accept: 'application/vnd.github+json', 'content-type': 'application/json'},
        body: JSON.stringify({merge_method: 'squash', sha: pr.head.sha, commit_title: `${pr.title} (#${pr.number})`}),
      })
      if (!response.ok) throw new Error(`merge failed: ${response.status} ${(await response.text()).slice(0, 200)}`)
      return 'merged'
    }
  }
  const permissionCache = {}
  async function permissionOf(login) {
    if (!(login in permissionCache)) {
      try {
        const {data} = await github.rest.repos.getCollaboratorPermissionLevel({owner, repo, username: login})
        permissionCache[login] = data.role_name || data.permission
      } catch {
        permissionCache[login] = 'none'
      }
    }
    return permissionCache[login]
  }
  async function trusted(login) {
    return TRUSTED_AGENTS.has(login.toLowerCase()) || WRITE_ROLES.has(await permissionOf(login))
  }
  async function comment(number, body) {
    await github.rest.issues.createComment({owner, repo, issue_number: number, body})
  }
  /** One status comment per pull request, edited in place, so waiting does not spam the thread. */
  async function status(number, comments, body) {
    const mine = comments.find((c) => (c.body || '').includes(STATUS_MARKER) && c.user && c.user.type === 'Bot')
    const text = `${STATUS_MARKER}\n${body}`
    if (mine && mine.body === text) return
    if (mine) await github.rest.issues.updateComment({owner, repo, comment_id: mine.id, body: text})
    else await github.rest.issues.createComment({owner, repo, issue_number: number, body: text})
  }
  async function setLabel(number, name, on) {
    try {
      if (on) await github.rest.issues.addLabels({owner, repo, issue_number: number, labels: [name]})
      else await github.rest.issues.removeLabel({owner, repo, issue_number: number, name})
    } catch {
      // Already in that state.
    }
  }

  async function evaluate(number) {
    const {data: pr} = await github.rest.pulls.get({owner, repo, pull_number: number})
    if (pr.state !== 'open') return
    // Stacked pull requests wait until they target the default branch (their base merged and they were retargeted).
    if (pr.base.ref !== context.payload.repository?.default_branch && pr.base.ref !== 'main') return
    const labels = pr.labels.map((l) => l.name)
    const authorTrusted = await trusted(pr.user.login)
    if (labels.includes(HOLD) || (!authorTrusted && !labels.includes(LABEL))) return
    if (pr.auto_merge || pr.merged) return
    const [reviews, comments, files, checkRuns, workflowRuns] = await Promise.all([
      github.paginate(github.rest.pulls.listReviews, {owner, repo, pull_number: number, per_page: 100}),
      github.paginate(github.rest.issues.listComments, {owner, repo, issue_number: number, per_page: 100}),
      github.paginate(github.rest.pulls.listFiles, {owner, repo, pull_number: number, per_page: 100}),
      github.paginate(github.rest.checks.listForRef, {owner, repo, ref: pr.head.sha, per_page: 100}),
      github.paginate(github.rest.actions.listWorkflowRunsForRepo, {owner, repo, head_sha: pr.head.sha, per_page: 100}),
    ])
    const permissionByLogin = {}
    for (const review of reviews) {
      if (review.user) permissionByLogin[review.user.login] = await permissionOf(review.user.login)
    }
    const decision = decide({pr, reviews, permissionByLogin, checkRuns, workflowRuns, files, comments, authorTrusted})
    await setLabel(number, 'needs-maintainer', !decision.ok && decision.needsMaintainer)
    if (!decision.ok) {
      core.info(`#${number} is not ready: ${decision.reasons.join('; ')}`)
      await status(
        number,
        comments,
        `**Merge queue:** waiting at \`${pr.head.sha.slice(0, 7)}\` on:\n${decision.reasons.map((r) => `- ${r}`).join('\n')}\n\n` +
          `This pull request enters the merge queue by itself once these clear (see REVIEW.md). Add the \`${HOLD}\` label or comment \`${CANCEL_COMMAND}\` to keep it out.`,
      )
      return
    }
    const how = await enqueue(pr)
    const who = decision.via === 'ion' ? `Ion's review (${ionReview(comments).url})` : decision.approvers.map((l) => `@${l}`).join(', ')
    await status(
      number,
      comments,
      how === 'queue'
        ? `**Merge queue:** added at \`${pr.head.sha.slice(0, 7)}\`, approved by ${who}. GitHub tests it with the latest \`main\` and squash-merges it.`
        : `**Merged** at \`${pr.head.sha.slice(0, 7)}\`, approved by ${who}.`,
    )
    core.notice(`#${number}: ${how}`)
  }

  if (context.eventName === 'issue_comment') {
    const issue = context.payload.issue
    if (!issue.pull_request) return
    const body = (context.payload.comment.body || '').trim()
    const actor = context.payload.comment.user.login
    const command = body.split(/\s+/)[0]
    if (command === COMMAND || command === CANCEL_COMMAND) {
      const allowed = actor === issue.user.login || WRITE_ROLES.has(await permissionOf(actor))
      if (!allowed) {
        await comment(issue.number, `@${actor}, only the pull request's author or a maintainer can use \`${command}\`.`)
        return
      }
      if (command === CANCEL_COMMAND) {
        await setLabel(issue.number, HOLD, true)
        await setLabel(issue.number, LABEL, false)
        await comment(issue.number, `Held out of the merge queue. Comment \`${COMMAND}\` to queue it again.`)
        return
      }
      await setLabel(issue.number, HOLD, false)
      await setLabel(issue.number, LABEL, true)
    } else if (!(actor.toLowerCase() === REVIEWER && body.includes(REVIEW_MARKER))) {
      return
    }
    await evaluate(issue.number)
    return
  }
  if (context.eventName === 'pull_request_review') {
    await evaluate(context.payload.pull_request.number)
    return
  }

  // Scheduled sweeps and finished Test runs: every open pull request.
  const open = await github.paginate(github.rest.pulls.list, {owner, repo, state: 'open', per_page: 100})
  for (const pr of open) {
    if (pr.draft) continue
    try {
      await evaluate(pr.number)
    } catch (error) {
      core.warning(`#${pr.number}: ${error.message}`)
    }
  }
}

module.exports = {run, decide, pathRisk, ionReview, LABEL, HOLD, COMMAND, CANCEL_COMMAND, REVIEW_MARKER}
