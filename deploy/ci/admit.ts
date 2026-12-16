// Installed runner input, executed before any repository step. Workflow authors
// cannot opt a branch or pull request into the laptop's trusted main runner.
const organization = process.argv[2]
const repository = process.env.GITHUB_REPOSITORY, event = process.env.GITHUB_EVENT_NAME
if (!organization || repository !== organization + '/berry'
  || process.env.GITEA_ACTIONS !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main'
  || !['push', 'workflow_dispatch', 'schedule'].includes(event ?? '')
  || !/^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA ?? ''))
  throw new Error('The laptop runner admits only trusted main workflows of Berry')
console.log(JSON.stringify({event: 'ci.job.admitted', repository, source: process.env.GITHUB_SHA, trigger: event}))
