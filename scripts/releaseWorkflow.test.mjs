import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { parse } from 'yaml'

test('release workflow builds and attaches aurora.mcpb + checksum only on v* tags and supports a read-only branch dry run (#59)', async () => {
  const workflowText = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const workflow = parse(workflowText)

  assert.deepEqual(workflow.on.push, { tags: ['v*'] })
  assert.equal(workflow.on.pull_request, undefined)
  assert.ok(Object.hasOwn(workflow.on, 'workflow_dispatch'), 'release.yml must allow manual dry-run dispatch on a branch')
  assert.deepEqual(workflow.permissions, { contents: 'read' })

  const dryRun = workflow.jobs['dry-run']
  assert.ok(dryRun, 'release.yml must define a dry-run job')
  assert.equal(dryRun.if, "github.event_name == 'workflow_dispatch'")
  assert.deepEqual(dryRun.permissions, { contents: 'read' })
  const dryRunScript = dryRun.steps.map((step) => step.run ?? '').join('\n')
  assert.match(dryRunScript, /pnpm check/)
  assert.match(dryRunScript, /pnpm pack:mcpb/)
  assert.match(dryRunScript, /sha256sum -c aurora\.mcpb\.sha256/)
  assert.doesNotMatch(dryRunScript, /npm publish|gh release create/)
  const uploadStep = dryRun.steps.find((step) => step.uses === 'actions/upload-artifact@v7')
  assert.ok(uploadStep, 'dry-run job must upload the bundle and checksum artifacts')
  assert.match(String(uploadStep.with?.path ?? ''), /aurora\.mcpb/)
  assert.match(String(uploadStep.with?.path ?? ''), /aurora\.mcpb\.sha256/)

  const release = workflow.jobs['release']
  assert.ok(release, 'release.yml must define a release job')
  assert.equal(release.if, "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')")
  assert.deepEqual(release.permissions, { contents: 'write', 'id-token': 'write' })
  const releaseSteps = release.steps
  const releaseScript = releaseSteps.map((step) => step.run ?? '').join('\n')
  assert.match(releaseScript, /pnpm check/)
  assert.match(releaseScript, /pnpm pack:mcpb/)
  assert.match(releaseScript, /sha256sum -c aurora\.mcpb\.sha256/)

  const publishStep = releaseSteps.find((step) => /npm publish/.test(step.run ?? ''))
  assert.ok(publishStep)
  assert.equal(publishStep.if, "steps.registry.outputs.published != 'true'")
  assert.equal(publishStep.run, 'npm publish --provenance --access public')

  const ghReleaseStep = releaseSteps.find((step) => /gh release create/.test(step.run ?? ''))
  assert.ok(ghReleaseStep)
  assert.equal(
    ghReleaseStep.run,
    'gh release create "$GITHUB_REF_NAME" --verify-tag --generate-notes --title "$GITHUB_REF_NAME" aurora.mcpb aurora.mcpb.sha256',
  )
})
